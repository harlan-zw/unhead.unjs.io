/// <reference types="@cloudflare/workers-types" />
import { setCloudflareBindings } from '@harlan-zw/nuxt-cloudflare/bindings'
import { afterEach, describe, expect, it, vi } from 'vitest'
import cloudflareD1Connector, { createRetryingCloudflareD1Connector } from '../server/utils/cloudflare-d1-content-connector'
import { wrapD1WithRetry } from '../server/utils/d1-retry'

const workerEnv: Record<string, unknown> = {}

vi.mock('cloudflare:workers', () => ({
  get env() {
    return workerEnv
  },
}))

const INTERNAL_ERROR = 'D1_ERROR: internal error; reference = e_fPYqxG_8526670ca3d144c6b18c9d63c5bd1f6b'
const NETWORK_LOST = 'D1_ERROR: Network connection lost.'

function createFlakyD1Binding(failuresBeforeSuccess = 1, writeError = NETWORK_LOST) {
  let allCalls = 0
  let firstCalls = 0
  let runCalls = 0
  let execCalls = 0

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = []
      const statement = {
        bind(...values: unknown[]) {
          bound = values
          return statement
        },
        async all() {
          if (++allCalls <= failuresBeforeSuccess)
            throw new Error(INTERNAL_ERROR)
          return {
            results: [
              { sql, bound },
            ],
            success: true,
          }
        },
        async first() {
          if (++firstCalls <= failuresBeforeSuccess)
            throw new Error(INTERNAL_ERROR)
          return { sql, bound }
        },
        async run() {
          if (++runCalls <= failuresBeforeSuccess)
            throw new Error(writeError)
          return {
            success: true,
            meta: { changes: 1 },
          }
        },
        async raw() {
          return []
        },
      }
      return statement
    },
    async exec(sql: string) {
      if (++execCalls <= failuresBeforeSuccess)
        throw new Error(writeError)
      return { count: 1, duration: 1, sql }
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
    counts: () => ({
      allCalls,
      firstCalls,
      runCalls,
      execCalls,
    }),
  }
}

afterEach(() => {
  setCloudflareBindings(undefined)
  delete workerEnv.DB
})

describe('retrying cloudflare D1 content connector', () => {
  it('retries transient D1 internal errors on read queries through cloudflare:workers env binding', async () => {
    const fixture = createFlakyD1Binding(1)
    workerEnv.DB = fixture.db
    const sleep = vi.fn(async () => {})
    const connector = createRetryingCloudflareD1Connector({
      bindingName: 'DB',
      retry: { sleep },
    })

    const rows = await connector.prepare('SELECT path FROM _content_docs WHERE path = ?').bind('/docs/head').all()
    const row = await connector.prepare('SELECT path FROM _content_docs WHERE path = ?').bind('/docs/head').get()

    expect(rows).toEqual([
      {
        sql: 'SELECT path FROM _content_docs WHERE path = ?',
        bound: ['/docs/head'],
      },
    ])
    expect(row).toEqual({
      sql: 'SELECT path FROM _content_docs WHERE path = ?',
      bound: ['/docs/head'],
    })
    expect(fixture.counts()).toEqual({
      allCalls: 2,
      firstCalls: 2,
      runCalls: 0,
      execCalls: 0,
    })
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('does not automatically retry writes even when the scoped Worker binding is retry-wrapped', async () => {
    const fixture = createFlakyD1Binding(1)
    const workerSleep = vi.fn(async () => {})
    const connectorSleep = vi.fn(async () => {})
    setCloudflareBindings({
      DB: wrapD1WithRetry(fixture.db, { sleep: workerSleep }),
    })
    const connector = createRetryingCloudflareD1Connector({
      bindingName: 'DB',
      retry: { sleep: connectorSleep },
    })

    await expect(connector.prepare('DROP TABLE IF EXISTS _content_docs').run()).rejects.toThrow(NETWORK_LOST)
    await expect(connector.exec('DROP TABLE IF EXISTS _content_docs')).rejects.toThrow(NETWORK_LOST)

    expect(fixture.counts()).toEqual({
      allCalls: 0,
      firstCalls: 0,
      runCalls: 1,
      execCalls: 1,
    })
    expect(workerSleep).not.toHaveBeenCalled()
    expect(connectorSleep).not.toHaveBeenCalled()
  })

  it('prefers the worker request-scoped bindings when populated', async () => {
    const workerFixture = createFlakyD1Binding(1)
    const scopedFixture = createFlakyD1Binding(1)
    workerEnv.DB = workerFixture.db
    setCloudflareBindings({ DB: scopedFixture.db })
    const sleep = vi.fn(async () => {})
    const connector = createRetryingCloudflareD1Connector({
      bindingName: 'DB',
      retry: { sleep },
    })

    const rows = await connector.prepare('SELECT 1').all()

    expect(rows).toEqual([
      { sql: 'SELECT 1', bound: [] },
    ])
    expect(scopedFixture.counts().allCalls).toBe(2)
    expect(workerFixture.counts().allCalls).toBe(0)
  })

  it('throws the db0 missing binding error when the binding is absent', async () => {
    const connector = cloudflareD1Connector({ bindingName: 'DB' })

    await expect(connector.prepare('SELECT 1').all()).rejects.toThrow('[db0] [d1] binding `DB` not found')
  })
})
