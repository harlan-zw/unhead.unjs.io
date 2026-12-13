import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { mockEvent } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  adapter: null as null | (() => {
    prepare: (sql: string) => {
      get: (...args: unknown[]) => Promise<unknown>
      all: (...args: unknown[]) => Promise<unknown[]>
      run: (...args: unknown[]) => Promise<unknown>
    }
  }),
  dumpImpl: vi.fn(async () => ''),
}))

vi.mock('#content/manifest', () => ({
  default: {
    info: {
      fields: { ready: 'boolean' },
    },
    docsUnhead: { fields: {} },
  },
  tables: { info: '_content_info', docsUnhead: '_content_docsUnhead' },
  checksums: { docsUnhead: 'v3.5.0--abc' },
  checksumsStructure: { docsUnhead: 'struct-new' },
}))

vi.mock('#content/adapter', () => ({
  default: () => state.adapter!(),
}))

vi.mock('#content/local-adapter', () => ({
  default: () => state.adapter!(),
}))

vi.mock('#content/server-fetch', () => ({
  serverFetchContent: (...args: unknown[]) => state.dumpImpl(...args),
}))

const databases: DatabaseSync[] = []

afterEach(() => {
  vi.restoreAllMocks()
  state.dumpImpl.mockReset()
  databases.splice(0).forEach(db => db.close())
})

function createSqliteAdapter(sqlite: DatabaseSync) {
  return () => ({
    prepare(sql: string) {
      return {
        async get(...params: unknown[]) {
          return sqlite.prepare(sql).get(...(params as SQLInputValue[]))
        },
        async all(...params: unknown[]) {
          return sqlite.prepare(sql).all(...(params as SQLInputValue[]))
        },
        async run(...params: unknown[]) {
          return sqlite.prepare(sql).run(...(params as SQLInputValue[]))
        },
      }
    },
  })
}

function encodedDump() {
  const lines = [
    'CREATE TABLE IF NOT EXISTS _content_info (id TEXT PRIMARY KEY, "ready" BOOLEAN, "structureVersion" VARCHAR, "version" VARCHAR, "__hash__" TEXT UNIQUE); -- structure',
    'INSERT INTO _content_info VALUES (\'checksum_docsUnhead\', false, \'struct-new\', \'v3.5.0--abc\', \'meta-docsUnhead\'); -- meta',
    'DROP TABLE IF EXISTS _content_docsUnhead; -- structure',
    'CREATE TABLE IF NOT EXISTS _content_docsUnhead (id TEXT PRIMARY KEY, "path" VARCHAR, "__hash__" TEXT UNIQUE); -- structure',
    'INSERT INTO _content_docsUnhead VALUES (\'a\', \'/docs/head\', \'hash-a\'); -- hash-a',
    'UPDATE _content_info SET ready = true WHERE id = \'checksum_docsUnhead\'; -- meta',
  ]
  return gzipSync(JSON.stringify(lines)).toString('base64')
}

describe('nuxt content database integrity check', () => {
  it('coalesces concurrent stale-checksum rebuilds so only one import runs', async () => {
    vi.resetModules()
    const sqlite = new DatabaseSync(':memory:')
    databases.push(sqlite)
    sqlite.exec(`
      CREATE TABLE _content_info (id TEXT PRIMARY KEY, "ready" BOOLEAN, "structureVersion" VARCHAR, "version" VARCHAR, "__hash__" TEXT UNIQUE);
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', true, 'struct-old', 'v3.5.0--old', 'meta-old');
      CREATE TABLE _content_docsUnhead (id TEXT PRIMARY KEY, "path" VARCHAR, "__hash__" TEXT UNIQUE);
    `)
    state.adapter = createSqliteAdapter(sqlite)

    const dumpPayload = encodedDump()
    state.dumpImpl.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 15))
      return dumpPayload
    })

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    await Promise.all([
      checkAndImportDatabaseIntegrity(mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never, 'docsUnhead', config),
      checkAndImportDatabaseIntegrity(mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never, 'docsUnhead', config),
    ])

    expect(state.dumpImpl).toHaveBeenCalledTimes(1)
    expect(sqlite.prepare('SELECT path FROM _content_docsUnhead').all()).toEqual([
      { path: '/docs/head' },
    ])
    expect(sqlite.prepare('SELECT ready, version FROM _content_info WHERE id = ?').get('checksum_docsUnhead')).toEqual({
      ready: 1,
      version: 'v3.5.0--abc',
    })
  })

  it('clears the cached promise after an unsuccessful check so the next request can retry', async () => {
    vi.resetModules()
    const sqlite = new DatabaseSync(':memory:')
    databases.push(sqlite)
    sqlite.exec(`
      CREATE TABLE _content_info (id TEXT PRIMARY KEY, "ready" BOOLEAN, "structureVersion" VARCHAR, "version" VARCHAR, "__hash__" TEXT UNIQUE);
    `)
    state.adapter = createSqliteAdapter(sqlite)
    state.dumpImpl
      .mockResolvedValueOnce(gzipSync(JSON.stringify([])).toString('base64'))
      .mockResolvedValueOnce(encodedDump())

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    const event = mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never
    await checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)
    await checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)

    expect(state.dumpImpl).toHaveBeenCalledTimes(2)
    expect(sqlite.prepare('SELECT path FROM _content_docsUnhead').all()).toEqual([
      { path: '/docs/head' },
    ])
  })

  it('recovers waiting requests with one shared replacement when an in-flight promise rejects across requests', async () => {
    vi.resetModules()
    let rejectFirst!: (error: Error) => void
    const firstPending = new Promise<unknown>((_resolve, reject) => {
      rejectFirst = reject
    })
    let resolveReplacement!: (value: unknown) => void
    const replacementPending = new Promise<unknown>((resolve) => {
      resolveReplacement = resolve
    })
    const firstImpl = vi.fn()
      .mockReturnValueOnce(firstPending)
      .mockReturnValueOnce(replacementPending)
    state.adapter = () => ({
      prepare: () => ({
        get: (...args: unknown[]) => firstImpl(...args),
        all: async () => [],
        run: async () => ({}),
      }),
    })

    const endedError = new Error('This promise was created by a request that has since ended, so it can never settle.')
    vi.spyOn(console, 'error').mockImplementationOnce(() => {
      throw endedError
    })

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    const event = mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never
    const first = checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)
    await vi.waitFor(() => expect(firstImpl).toHaveBeenCalledTimes(1))
    const second = checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)
    const third = checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)

    const firstRejection = expect(first).rejects.toBe(endedError)
    // Reject the initial DB call so the error handler surfaces the cross-request rejection.
    rejectFirst(new Error('D1_ERROR: request ended'))
    await firstRejection

    await vi.waitFor(() => expect(firstImpl).toHaveBeenCalledTimes(2))
    resolveReplacement({
      id: 'checksum_docsUnhead',
      version: 'v3.5.0--abc',
      structureVersion: 'struct-new',
      ready: 1,
    })

    await Promise.all([second, third])
    // A fourth request reuses the verified isolate state without another DB query.
    await checkAndImportDatabaseIntegrity(event, 'docsUnhead', config)
    expect(firstImpl).toHaveBeenCalledTimes(2)
  })
})
