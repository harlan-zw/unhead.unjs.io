/// <reference types="@cloudflare/workers-types" />
import Database from 'better-sqlite3'
import { mockEvent } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import { createContentCollectionReadinessCheck } from '../server/utils/content-d1-readiness'

function createSqliteD1Fixture() {
  const sqlite = new Database(':memory:')
  let firstCalls = 0
  let transientFailures = 0
  let nextError: Error | undefined

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = []
      const statement = {
        bind(...values: unknown[]) {
          bound = values
          return statement
        },
        async first() {
          firstCalls++
          if (nextError) {
            const error = nextError
            nextError = undefined
            throw error
          }
          if (transientFailures > 0) {
            transientFailures--
            throw new Error('D1_ERROR: internal error; reference = test-retry')
          }
          const row = sqlite.prepare(sql).get(...bound)
          return row ?? null
        },
        async all() {
          return { results: [], success: true }
        },
        async run() {
          return {
            success: true,
            meta: { changes: 0 },
          }
        },
        async raw() {
          return []
        },
      }
      return statement
    },
    async exec(sql: string) {
      sqlite.exec(sql)
      return { count: 1, duration: 0 }
    },
    async batch() {
      return []
    },
    async dump() {
      return new ArrayBuffer(0)
    },
    withSession() {
      return db
    },
  } as unknown as D1Database

  return {
    db,
    sqlite,
    firstCalls: () => firstCalls,
    failTransiently(count: number) {
      transientFailures = count
    },
    failOnceWith(error: Error) {
      nextError = error
    },
  }
}

function createEvent() {
  return mockEvent(new URL('http://unhead.unjs.io/__nuxt_content/docsUnhead/query'), { method: 'POST' })
}

describe('content D1 readiness check', () => {
  it('returns false until _content_info exists with the deployed checksum and ready=true, then memoizes readiness', async () => {
    const fixture = createSqliteD1Fixture()
    const isReady = createContentCollectionReadinessCheck({
      resolveDatabase: () => fixture.db,
    })
    const event = createEvent()

    // Fresh database without _content_info table.
    expect(await isReady(event, 'docsUnhead', 'v3.5.0--new')).toBe(false)

    // Table exists with previous deployment's checksum.
    fixture.sqlite.exec(`
      CREATE TABLE _content_info (
        id TEXT PRIMARY KEY,
        ready BOOLEAN,
        structureVersion TEXT,
        version TEXT,
        checksum TEXT
      );
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', 1, 'struct-1', 'v3.5.0--old', 'old');
    `)
    expect(await isReady(event, 'docsUnhead', 'v3.5.0--new')).toBe(false)

    // Sync in progress: new checksum written, ready still false.
    fixture.sqlite.exec(`
      DELETE FROM _content_info WHERE id = 'checksum_docsUnhead';
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', 0, 'struct-1', 'v3.5.0--new', 'new');
    `)
    expect(await isReady(event, 'docsUnhead', 'v3.5.0--new')).toBe(false)

    // Sync complete: ready flipped to true.
    fixture.sqlite.exec(`
      UPDATE _content_info SET ready = 1 WHERE id = 'checksum_docsUnhead';
    `)
    expect(await isReady(event, 'docsUnhead', 'v3.5.0--new')).toBe(true)
    const callsWhenReady = fixture.firstCalls()

    // Subsequent checks for the verified (collection, checksum) stay in memory.
    expect(await isReady(event, 'docsUnhead', 'v3.5.0--new')).toBe(true)
    expect(fixture.firstCalls()).toBe(callsWhenReady)
  })

  it('retries transient D1 read errors and fails closed on non-missing-table errors', async () => {
    const fixture = createSqliteD1Fixture()
    fixture.sqlite.exec(`
      CREATE TABLE _content_info (
        id TEXT PRIMARY KEY,
        ready BOOLEAN,
        structureVersion TEXT,
        version TEXT
      );
      INSERT INTO _content_info VALUES ('checksum_docsUnhead', 1, 'struct-1', 'v3.5.0--new');
    `)
    const sleep = vi.fn(async () => {})
    const isReady = createContentCollectionReadinessCheck({
      resolveDatabase: () => fixture.db,
      retry: { sleep },
    })

    fixture.failTransiently(1)
    expect(await isReady(createEvent(), 'docsUnhead', 'v3.5.0--new')).toBe(true)
    expect(sleep).toHaveBeenCalledOnce()

    // Non-transient error on another collection must propagate rather than mark ready.
    const fatal = new Error('D1_ERROR: database is locked')
    fixture.failOnceWith(fatal)
    await expect(isReady(createEvent(), 'docsUnheadV2', 'v3.5.0--v2')).rejects.toBe(fatal)
  })

  it('returns false when no D1 database binding is available', async () => {
    const isReady = createContentCollectionReadinessCheck({
      resolveDatabase: () => undefined,
    })

    expect(await isReady(createEvent(), 'docsUnhead', 'v3.5.0--new')).toBe(false)
  })
})
