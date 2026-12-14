/// <reference types="@cloudflare/workers-types" />

import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'
import { setCloudflareBindings } from '@harlan-zw/nuxt-cloudflare/bindings'
import { H3, mockEvent } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fetchHeadHandler from '../layers/tools/server/api/tools/fetch-head.get'
import trackHandler from '../layers/tools/server/api/tools/track.post'
import thumbsHandler from '../server/api/feedback-thumbs.post'
import feedbackHandler from '../server/api/feedback.post'
import worker from '../server/cloudflare-pages-worker'
import { feedback } from '../server/database/schema'
import queryHandler from '../server/handlers/content-query-cache'
import { trackToolUsage } from '../server/utils/analytics'
import { getDB } from '../server/utils/db'
import { checkFreeToolRateLimit } from '../server/utils/rate-limit'

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('#nitro/virtual/polyfills', () => ({}))
vi.mock('#nitro/virtual/public-assets', () => ({
  isPublicAssetURL: () => false,
}))
vi.mock('#nitro/runtime/app', () => ({
  resolveWebsocketHooks: () => ({}),
}))
vi.mock('#nitro/runtime/task', () => ({
  runCronTasks: vi.fn(),
}))
vi.mock('nitro/app', () => ({
  useNitroApp: () => ({
    fetch: (request: Request) => {
      // Require request-scoped bindings, rather than the Worker's global fallback.
      setCloudflareBindings(undefined)
      return app.fetch(request)
    },
  }),
}))
let runtimeConfig: Record<string, unknown> = { checkinDeployment: 'runtime-regression' }

vi.mock('#content/manifest', () => ({
  checksums: {
    docsUnhead: 'current-checksum',
    docsUnheadV2: 'v2-checksum',
  },
}))
vi.mock('#unhead-content-query-original', () => ({
  default: async () => [
    { path: '/docs/head' },
  ],
}))
vi.mock('nuxt/server', () => ({
  useRuntimeConfig: () => runtimeConfig,
}))

const app = new H3()
app.post('/api/feedback', feedbackHandler)
app.post('/api/feedback-thumbs', thumbsHandler)
app.post('/api/tools/track', trackHandler)
app.get('/api/tools/fetch-head', fetchHeadHandler)
app.post('/__nuxt_content/docsUnhead/query', queryHandler)
app.post('/__nuxt_content/docsUnheadV2/query', queryHandler)

function executionContext() {
  const pending: Promise<unknown>[] = []
  return {
    context: {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as unknown as ExecutionContext,
    settle: () => Promise.all(pending),
  }
}

function feedbackDatabase() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`CREATE TABLE feedback (
    id TEXT PRIMARY KEY, path TEXT NOT NULL, thumb TEXT, comment TEXT,
    metadata TEXT, user_id TEXT, session_id TEXT, created_at INTEGER
  )`)
  sqlite.exec(`CREATE TABLE tool_lookups (
    id TEXT PRIMARY KEY, user_id TEXT, session_id TEXT, tool TEXT NOT NULL,
    action TEXT NOT NULL, label TEXT, created_at INTEGER
  )`)
  let attempts = 0
  const binding = {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql)
      return {
        bind(...values: SQLInputValue[]) {
          return {
            async run() {
              if (++attempts === 1)
                throw new Error('D1_ERROR: database is overloaded')
              statement.run(...values)
              return { success: true, results: [] }
            },
            async raw() {
              statement.setReturnArrays(true)
              return statement.all(...values)
            },
          }
        },
      }
    },
  } as unknown as D1Database
  return {
    sqlite,
    binding,
    attempts: () => attempts,
  }
}

afterEach(() => {
  runtimeConfig = { checkinDeployment: 'runtime-regression' }
  vi.unstubAllGlobals()
})

describe('pages request runtime', () => {
  it.each([
    [
      '/api/feedback',
      { comment: 'Useful documentation' },
    ],
    [
      '/api/feedback-thumbs',
      { thumbs: 'up' },
    ],
    [
      '/api/tools/track',
      { tool: 'capo-analyzer', action: 'use' },
    ],
    ['/api/tools/fetch-head?url=https://example.com', undefined],
  ])('rejects rate-limited Pages requests before downstream work: %s', async (path, body) => {
    const fixture = feedbackDatabase()
    const limit = vi.fn(async () => ({ success: false }))
    const writeDataPoint = vi.fn()
    const fetcher = vi.fn(async () => new Response('<head><title>Fixture</title></head>', {
      headers: { 'content-type': 'text/html' },
    }))
    vi.stubGlobal('fetch', fetcher)
    const context = executionContext()
    try {
      const response = await worker.fetch(new Request(`https://unhead.unjs.io${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1' },
        body: body
          ? JSON.stringify(body)
          : undefined,
      }), {
        DB: fixture.binding,
        RL_FREE_TOOLS: { limit },
        TOOL_ANALYTICS: { writeDataPoint },
      } as unknown as Cloudflare.Env, context.context)

      expect(response.status).toBe(429)
      expect(limit).toHaveBeenCalledWith({ key: 'ip:192.0.2.1' })
      await context.settle()
      expect(fixture.attempts()).toBe(0)
      expect(writeDataPoint).not.toHaveBeenCalled()
      expect(fetcher).not.toHaveBeenCalled()
    }
    finally {
      await context.settle()
      fixture.sqlite.close()
    }
  })

  it('keeps legacy context rate limits and analytics writes', async () => {
    const event = mockEvent('https://unhead.unjs.io/api/tools/track')
    const limit = vi.fn(async () => ({ success: false }))
    const writeDataPoint = vi.fn()
    event.context.cloudflare = {
      env: {
        RL_FREE_TOOLS: { limit },
        TOOL_ANALYTICS: { writeDataPoint },
      },
    }

    await expect(checkFreeToolRateLimit(event)).rejects.toMatchObject({ status: 429 })
    trackToolUsage(event, 'capo-analyzer', 'copy', { error: true }, 'legacy-session')
    expect(writeDataPoint).toHaveBeenCalledExactlyOnceWith({
      blobs: [
        'tool',
        'capo-analyzer',
        'copy',
        'legacy-session',
        'error',
        '',
      ],
      doubles: [
        expect.any(Number),
        0,
      ],
      indexes: ['legacy-s'],
    })
  })

  it.each(['success', 'error'])('writes tool action and %s outcome through the Pages Worker', async (outcome) => {
    const fixture = feedbackDatabase()
    const context = executionContext()
    const writeDataPoint = vi.fn()
    try {
      const response = await worker.fetch(new Request('https://unhead.unjs.io/api/tools/track', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cookie': 'analytics-session=fixture-session' },
        body: JSON.stringify({
          tool: 'capo-analyzer',
          action: 'use',
          outcome,
          label: 'fixture',
        }),
      }), {
        DB: fixture.binding,
        TOOL_ANALYTICS: { writeDataPoint },
      } as unknown as Cloudflare.Env, context.context)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(writeDataPoint).toHaveBeenCalledExactlyOnceWith({
        blobs: [
          'tool',
          'capo-analyzer',
          'use',
          'fixture-session',
          outcome,
          'fixture',
        ],
        doubles: [
          expect.any(Number),
          0,
        ],
        indexes: ['fixture-'],
      })
      await context.settle()
      expect(fixture.sqlite.prepare('SELECT tool, action, label FROM tool_lookups').all()).toEqual([
        { tool: 'capo-analyzer', action: 'use', label: 'fixture' },
      ])
    }
    finally {
      await context.settle()
      fixture.sqlite.close()
    }
  })

  it('retries a transient D1 failure and persists valid feedback through the Pages Worker', async () => {
    const fixture = feedbackDatabase()
    const context = executionContext()
    try {
      const response = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'referer': 'https://unhead.unjs.io/docs/head' },
        body: JSON.stringify({ comment: 'Useful documentation' }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      await context.settle()
      expect(fixture.attempts()).toBe(2)
      expect(fixture.sqlite.prepare('SELECT path, comment FROM feedback').all()).toEqual([
        { path: '/docs/head', comment: 'Useful documentation' },
      ])

      const event = mockEvent(Object.assign(new Request('https://unhead.unjs.io/admin'), {
        runtime: {
          name: 'cloudflare',
          cloudflare: {
            env: { DB: fixture.binding },
            context: context.context,
          },
        },
      }))
      const rows = await getDB(event).select({ comment: feedback.comment }).from(feedback).all()
      expect(rows).toEqual([
        { comment: 'Useful documentation' },
      ])
    }
    finally {
      fixture.sqlite.close()
    }
  })

  it('uses explicit body path when Referer is stripped and forwards quality feedback alerts', async () => {
    runtimeConfig = {
      checkinDeployment: 'runtime-regression',
      feedbackForwardUrl: 'https://nuxtseo.com/api/feedback',
    }
    const fixture = feedbackDatabase()
    const context = executionContext()
    const fetcher = vi.fn(async () => new Response('OK', { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const thumbsRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback-thumbs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ thumbs: 'up', path: '/docs/vue/head/guides/core-concepts/titles' }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)

      expect(thumbsRes.status).toBe(200)
      const thumbsBody = await thumbsRes.json()
      expect(thumbsBody).toEqual({
        feedbackId: expect.any(String),
        thumbs: 'up',
        stats: { up: 1, down: 0 },
      })

      const commentRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          comment: 'Please include a reactive computed title example for Vue.',
          path: '/docs/vue/head/guides/core-concepts/titles',
          reason: 'missing-example',
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)

      expect(commentRes.status).toBe(200)
      expect(await commentRes.json()).toEqual({ ok: true })
      await context.settle()

      expect(fixture.sqlite.prepare('SELECT path, thumb, comment, metadata FROM feedback ORDER BY rowid').all()).toEqual([
        {
          path: '/docs/vue/head/guides/core-concepts/titles',
          thumb: 'up',
          comment: null,
          metadata: null,
        },
        {
          path: '/docs/vue/head/guides/core-concepts/titles',
          thumb: null,
          comment: 'Please include a reactive computed title example for Vue.',
          metadata: JSON.stringify({ reason: 'missing-example' }),
        },
      ])
      expect(fetcher).toHaveBeenCalledTimes(1)
      const [forwardUrl, forwardInit] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
      expect(forwardUrl).toBe('https://nuxtseo.com/api/feedback')
      expect(forwardInit.headers).toEqual({
        'content-type': 'application/json',
        'referer': 'https://unhead.unjs.io/docs/vue/head/guides/core-concepts/titles',
      })
      expect(JSON.parse(String(forwardInit.body))).toEqual({
        comment: 'Please include a reactive computed title example for Vue.',
        context: {
          site: 'unhead.unjs.io',
          path: '/docs/vue/head/guides/core-concepts/titles',
          reason: 'missing-example',
        },
      })
    }
    finally {
      await context.settle()
      fixture.sqlite.close()
    }
  })

  it('updates an existing recent thumbs-down row with a reason without duplicating the vote and includes legacy slashless stats', async () => {
    const fixture = feedbackDatabase()
    const context = executionContext()
    try {
      // Seed a legacy slashless row to verify stats include historical rows.
      fixture.sqlite.prepare(
        `INSERT INTO feedback (id, path, thumb, created_at) VALUES (?, ?, ?, ?)`,
      ).run('legacy-1', 'docs/head', 'up', Math.floor(Date.now() / 1000))

      const downRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback-thumbs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          thumbs: 'down',
          path: '/docs/head/',
          context: { framework: 'vue' },
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)

      expect(downRes.status).toBe(200)
      const downBody = await downRes.json() as { feedbackId: string, thumbs: string, stats: { up: number, down: number } }
      expect(downBody).toEqual({
        feedbackId: expect.any(String),
        thumbs: 'down',
        stats: { up: 1, down: 1 },
      })

      const reasonRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback-thumbs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          thumbs: 'down',
          path: '/docs/head',
          feedbackId: downBody.feedbackId,
          reason: 'outdated',
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)

      expect(reasonRes.status).toBe(200)
      expect(await reasonRes.json()).toEqual({
        feedbackId: downBody.feedbackId,
        thumbs: 'down',
        stats: { up: 1, down: 1 },
      })

      // Mismatched path must not overwrite the existing row or create a duplicate vote.
      const wrongPathRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback-thumbs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          thumbs: 'down',
          path: '/docs/other',
          feedbackId: downBody.feedbackId,
          reason: 'unclear',
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)
      expect(wrongPathRes.status).toBe(200)

      const rows = fixture.sqlite.prepare('SELECT id, path, thumb, metadata FROM feedback WHERE id = ?').all(downBody.feedbackId)
      expect(rows).toEqual([
        {
          id: downBody.feedbackId,
          path: '/docs/head',
          thumb: 'down',
          metadata: JSON.stringify({ framework: 'vue', reason: 'outdated' }),
        },
      ])

      // When fresh context is supplied on update, replace previous context keys instead of accumulating unboundedly.
      const replaceContextRes = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback-thumbs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          thumbs: 'down',
          path: '/docs/head',
          feedbackId: downBody.feedbackId,
          reason: 'unclear',
          context: { outputMode: 'jsonld' },
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)
      expect(replaceContextRes.status).toBe(200)
      expect(fixture.sqlite.prepare('SELECT metadata FROM feedback WHERE id = ?').get(downBody.feedbackId)).toEqual({
        metadata: JSON.stringify({ outputMode: 'jsonld', reason: 'unclear' }),
      })

      expect(fixture.sqlite.prepare('SELECT count(*) as total FROM feedback').get()).toEqual({ total: 2 })
    }
    finally {
      await context.settle()
      fixture.sqlite.close()
    }
  })

  it('persists feedback and succeeds even when forwarding fails or comment is low quality', async () => {
    runtimeConfig = {
      checkinDeployment: 'runtime-regression',
      feedbackForwardUrl: 'https://nuxtseo.com/api/feedback',
    }
    const fixture = feedbackDatabase()
    const context = executionContext()
    const fetcher = vi.fn(async () => new Response('Unavailable', { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    try {
      const lowQuality = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ comment: 'sssss', path: '/docs/head' }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)
      expect(lowQuality.status).toBe(200)
      await context.settle()
      expect(fetcher).not.toHaveBeenCalled()

      const highQuality = await worker.fetch(new Request('https://unhead.unjs.io/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          comment: 'The schema generator should explain required JSON-LD fields.',
          path: '/tools/schema-generator',
          toolId: 'schema-generator',
        }),
      }), { DB: fixture.binding } as unknown as Cloudflare.Env, context.context)
      expect(highQuality.status).toBe(200)
      expect(await highQuality.json()).toEqual({ ok: true })
      await context.settle()
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
    finally {
      await context.settle()
      fixture.sqlite.close()
    }
  })

  it('keeps the legacy event context D1 fallback', async () => {
    const fixture = feedbackDatabase()
    try {
      const event = mockEvent('https://unhead.unjs.io/admin')
      event.context.cloudflare = {
        env: { DB: fixture.binding },
      }
      expect(await getDB(event).select().from(feedback).all()).toEqual([])
    }
    finally {
      fixture.sqlite.close()
    }
  })

  it('returns a 200 MISS then a HIT after the registered cache write settles', async () => {
    const entries = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (key: Request) => entries.get(key.url)?.clone(),
        put: async (key: Request, response: Response) => { entries.set(key.url, response.clone()) },
      }),
    })
    const context = executionContext()
    const dispatch = () => worker.fetch(new Request('https://unhead.unjs.io/__nuxt_content/docsUnhead/query?v=current-checksum', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT * FROM docsUnhead' }),
    }), {} as Cloudflare.Env, context.context)

    const miss = await dispatch()
    expect(miss.status).toBe(200)
    expect(miss.headers.get('x-unhead-cache')).toBe('MISS')
    expect(await miss.json()).toEqual([
      { path: '/docs/head' },
    ])
    await context.settle()
    const hit = await dispatch()
    expect(hit.status).toBe(200)
    expect(hit.headers.get('x-unhead-cache')).toBe('HIT')
    expect(await hit.json()).toEqual([
      { path: '/docs/head' },
    ])

    for (const response of entries.values())
      response.headers.set('x-unhead-cache-created-at', String(Date.now() - 25 * 60 * 60 * 1000))
    const stale = await dispatch()
    expect(stale.status).toBe(200)
    expect(stale.headers.get('x-unhead-cache')).toBe('STALE')
    expect(await stale.json()).toEqual([
      { path: '/docs/head' },
    ])
    await context.settle()
    expect((await dispatch()).headers.get('x-unhead-cache')).toBe('HIT')
  })

  it('gates docs queries and cache fills with 503 until D1 syncs the deployed checksum', async () => {
    runtimeConfig = {
      checkinDeployment: 'runtime-regression',
      content: {
        integrityCheck: false,
        database: { bindingName: 'DB' },
      },
    }
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec(`
      CREATE TABLE _content_info (
        id TEXT PRIMARY KEY,
        ready BOOLEAN,
        structureVersion TEXT,
        version TEXT
      );
      INSERT INTO _content_info VALUES ('checksum_docsUnheadV2', 1, 'struct-1', 'old-checksum');
    `)
    const db = {
      prepare(sql: string) {
        const statement = sqlite.prepare(sql)
        return {
          bind(...values: SQLInputValue[]) {
            return {
              async first() {
                return statement.get(...values) ?? null
              },
            }
          },
        }
      },
    } as unknown as D1Database
    const entries = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (key: Request) => entries.get(key.url)?.clone(),
        put: async (key: Request, response: Response) => { entries.set(key.url, response.clone()) },
      }),
    })
    const context = executionContext()
    const dispatch = () => worker.fetch(new Request('https://unhead.unjs.io/__nuxt_content/docsUnheadV2/query?v=v2-checksum', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT * FROM _content_docsUnheadV2' }),
    }), { DB: db } as unknown as Cloudflare.Env, context.context)

    try {
      const beforeSync = await dispatch()
      expect(beforeSync.status).toBe(503)
      await context.settle()
      expect(entries.size).toBe(0)

      sqlite.exec(`
        DELETE FROM _content_info WHERE id = 'checksum_docsUnheadV2';
        INSERT INTO _content_info VALUES ('checksum_docsUnheadV2', 0, 'struct-1', 'v2-checksum');
      `)
      const midSync = await dispatch()
      expect(midSync.status).toBe(503)
      await context.settle()
      expect(entries.size).toBe(0)

      sqlite.exec(`UPDATE _content_info SET ready = 1 WHERE id = 'checksum_docsUnheadV2';`)
      const miss = await dispatch()
      expect(miss.status).toBe(200)
      expect(miss.headers.get('x-unhead-cache')).toBe('MISS')
      await context.settle()
      expect(entries.size).toBe(1)

      const hit = await dispatch()
      expect(hit.status).toBe(200)
      expect(hit.headers.get('x-unhead-cache')).toBe('HIT')
    }
    finally {
      await context.settle()
      sqlite.close()
    }
  })
})
