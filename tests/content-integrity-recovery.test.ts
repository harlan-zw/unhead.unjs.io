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
  vi.useRealTimers()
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
  it('does not block or poison later requests when an earlier request never settles', async () => {
    vi.resetModules()
    const firstImpl = vi.fn()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce({
        id: 'checksum_docsUnhead',
        version: 'v3.5.0--abc',
        structureVersion: 'struct-new',
        ready: 1,
      })
    state.adapter = () => ({
      prepare: () => ({
        get: (...args: unknown[]) => firstImpl(...args),
        all: async () => [],
        run: async () => ({}),
      }),
    })

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    // Fire Request A without awaiting (simulates an ended request whose I/O promise never settles).
    void checkAndImportDatabaseIntegrity({} as never, 'docsUnhead', config)
    await Promise.resolve()

    // Request B must complete in its own request context instead of awaiting Request A's dead promise.
    const outcome = await Promise.race([
      checkAndImportDatabaseIntegrity({} as never, 'docsUnhead', config).then(() => 'completed'),
      new Promise(resolve => setTimeout(resolve, 50, 'hung')),
    ])
    expect(outcome).toBe('completed')
    expect(firstImpl).toHaveBeenCalledTimes(2)

    // Request C reuses the verified isolate state without another D1 integrity query.
    await checkAndImportDatabaseIntegrity(mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never, 'docsUnhead', config)
    expect(firstImpl).toHaveBeenCalledTimes(2)
  })

  it('serializes concurrent stale-checksum rebuilds with a database lock so the table is not dropped mid-import', async () => {
    vi.resetModules()
    const sqlite = new DatabaseSync(':memory:')
    databases.push(sqlite)
    sqlite.exec(`
      CREATE TABLE _content_info (id TEXT PRIMARY KEY, "ready" BOOLEAN, "structureVersion" VARCHAR, "version" VARCHAR, "__hash__" TEXT UNIQUE);
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', true, 'struct-old', 'v3.5.0--old', 'meta-old');
      CREATE TABLE _content_docsUnhead (id TEXT PRIMARY KEY, "path" VARCHAR, "__hash__" TEXT UNIQUE);
    `)
    state.adapter = createSqliteAdapter(sqlite)

    let dumpCall = 0
    const dumpPayload = encodedDump()
    state.dumpImpl.mockImplementation(async () => {
      const delay = ++dumpCall === 1
        ? 15
        : 40
      await new Promise(resolve => setTimeout(resolve, delay))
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

  it('takes over an expired import lock and releases it after rebuilding', async () => {
    vi.resetModules()
    const sqlite = new DatabaseSync(':memory:')
    databases.push(sqlite)
    sqlite.exec(`
      CREATE TABLE _content_info (id TEXT PRIMARY KEY, "ready" BOOLEAN, "structureVersion" VARCHAR, "version" VARCHAR, "__hash__" TEXT UNIQUE);
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', false, 'struct-old', 'v3.5.0--old', 'meta-old');
      CREATE TABLE _content_import_locks (collection TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
      INSERT INTO _content_import_locks VALUES ('docsUnhead', 'crashed-owner', 1);
    `)
    state.adapter = createSqliteAdapter(sqlite)
    state.dumpImpl.mockResolvedValue(encodedDump())

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    await checkAndImportDatabaseIntegrity(mockEvent('http://unhead.unjs.io/__nuxt_content/docsUnhead/query') as never, 'docsUnhead', config)

    expect(state.dumpImpl).toHaveBeenCalledTimes(1)
    expect(sqlite.prepare('SELECT path FROM _content_docsUnhead').all()).toEqual([
      { path: '/docs/head' },
    ])
    expect(sqlite.prepare('SELECT owner FROM _content_import_locks WHERE collection = ?').get('docsUnhead')).toBeUndefined()
  })
})
