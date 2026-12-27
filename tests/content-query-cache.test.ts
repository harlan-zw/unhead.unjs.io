import type { H3Event } from 'h3'
import type { ContentQueryCacheAdapter, ContentQueryCacheHandlerOptions } from '../server/utils/content-query-cache'
import { mockEvent } from 'h3'
import { resolve } from 'pathe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCachedContentQueryHandler } from '../server/utils/content-query-cache'

const ORIGINAL_QUERY_HANDLER = '/abs/node_modules/@nuxt/content/dist/runtime/api/query.post.js'
const COLLECTION = 'docsUnhead'
const CHECKSUM = 'checksum-a'
const DEPLOYMENT = 'deploy-1'
const QUERY_ROUTE = `/__nuxt_content/${COLLECTION}/query`
const SQL = 'SELECT * FROM docsUnhead'
// The fresh window pins cached queries for a full deployment day.
const DAY_MS = 24 * 60 * 60 * 1000

function createQueryEvent(options: {
  method?: string
  path?: string
  body?: string
  headers?: Record<string, string>
} = {}): H3Event {
  const {
    method = 'POST',
    path = `${QUERY_ROUTE}?v=${CHECKSUM}`,
    body = JSON.stringify({ sql: SQL }),
    headers = {},
  } = options

  const requestHeaders = new Headers({
    'host': 'unhead.unjs.io',
    'content-type': 'application/json',
    ...headers,
  })
  const requestBody = method === 'GET' || method === 'HEAD'
    ? undefined
    : body
  if (requestBody !== undefined)
    requestHeaders.set('content-length', String(Buffer.byteLength(requestBody)))

  return mockEvent(new URL(path, 'http://unhead.unjs.io'), { method, headers: requestHeaders, body: requestBody })
}

function createStreamingQueryEvent(options: {
  path?: string
  chunkSize: number
  chunkCount: number
  headers?: Record<string, string>
}) {
  const {
    path = `${QUERY_ROUTE}?v=${CHECKSUM}`,
    chunkSize,
    chunkCount,
    headers = {},
  } = options

  let pulls = 0
  let cancelled = false
  const chunk = new Uint8Array(chunkSize).fill(0x20)
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulls >= chunkCount) {
        controller.close()
        return
      }
      pulls += 1
      controller.enqueue(chunk)
    },
    cancel() {
      cancelled = true
    },
  })

  const requestHeaders = new Headers({
    'host': 'unhead.unjs.io',
    'content-type': 'application/json',
    ...headers,
  })
  const request = new Request(new URL(path, 'http://unhead.unjs.io'), {
    method: 'POST',
    headers: requestHeaders,
    body: stream,
    duplex: 'half',
  } as RequestInit)

  return {
    event: mockEvent(request),
    get pulls() {
      return pulls
    },
    get cancelled() {
      return cancelled
    },
  }
}

function mockCache(): { entries: Map<string, Response>, cache: ContentQueryCacheAdapter & { match: ReturnType<typeof vi.fn>, put: ReturnType<typeof vi.fn> } } {
  const entries = new Map<string, Response>()
  const keyFor = (request: RequestInfo | URL) => request instanceof Request
    ? request.url
    : String(request)
  const cache = {
    match: vi.fn(async (request: RequestInfo | URL) => entries.get(keyFor(request))?.clone()),
    put: vi.fn(async (request: RequestInfo | URL, response: Response) => {
      entries.set(keyFor(request), response.clone())
    }),
  }
  return { entries, cache }
}

function createHarness(overrides: Partial<ContentQueryCacheHandlerOptions> = {}) {
  const { cache } = mockCache()
  const waitUntilPromises: Promise<unknown>[] = []
  const clock = { now: 1_000 }
  const options: ContentQueryCacheHandlerOptions = {
    cacheCollections: ['docsUnhead', 'docsUnheadV2'],
    original: vi.fn(async () => [
      { path: '/docs/head' },
    ]),
    resolveChecksum: () => CHECKSUM,
    resolveDeployment: () => DEPLOYMENT,
    openCache: async () => cache,
    waitUntil: (_event, promise) => waitUntilPromises.push(promise),
    now: () => clock.now,
    ...overrides,
  }
  return {
    cache,
    handler: createCachedContentQueryHandler(options),
    options,
    async settle() {
      await Promise.all(waitUntilPromises)
    },
    travelTo(elapsedMs: number) {
      clock.now = 1_000 + elapsedMs
    },
  }
}

afterEach(() => vi.restoreAllMocks())

describe('content query cache', () => {
  it('preserves the body for the Nuxt Content handler after checking cache eligibility', async () => {
    const { handler } = createHarness({
      original: async event => [await event.req.json()],
    })

    const response = await handler(createQueryEvent())

    expect(await response.json()).toEqual([
      { sql: SQL },
    ])
  })

  it('stores a cold miss and serves fresh hits without querying again', async () => {
    const { cache, handler, options } = createHarness()

    const miss = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(miss.headers.get('x-unhead-cache')).toBe('MISS')
    expect(miss.headers.get('content-type')).toBe('application/json')
    expect(await miss.text()).toBe('[{"path":"/docs/head"}]')
    expect(cache.put).toHaveBeenCalledOnce()

    const stored = cache.put.mock.calls[0]![0] as Request
    expect(stored.method).toBe('GET')
    expect(stored.url).toContain(`/${COLLECTION}/`)
    expect(stored.url).toContain(CHECKSUM)
    expect(stored.url).toContain(DEPLOYMENT)
    expect(new URL(stored.url).searchParams.get('origin')).toBe('http://unhead.unjs.io')

    const hit = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(hit.headers.get('x-unhead-cache')).toBe('HIT')
    expect(hit.headers.get('x-unhead-cache-created-at')).toBeNull()
    expect(hit.headers.get('cache-control')).toBeNull()
    expect(await hit.text()).toBe('[{"path":"/docs/head"}]')
  })

  it('serves two renders a day apart from one cached listing', async () => {
    // Cache keys bind the deployment id and content checksum, so results
    // cannot change within one deployment: both renders must reuse the
    // first query instead of touching the database again.
    const harness = createHarness()
    const { handler, options } = harness

    const first = await handler(createQueryEvent())
    expect(await first.text()).toBe('[{"path":"/docs/head"}]')

    harness.travelTo(DAY_MS - 1_000)
    const second = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(second.headers.get('x-unhead-cache')).toBe('HIT')
    expect(await second.text()).toBe('[{"path":"/docs/head"}]')
  })

  it('serves stale content while refreshing through waitUntil', async () => {
    let version = 0
    const harness = createHarness({
      original: vi.fn(async () => [
        { path: '/docs/head', version: version++ },
      ]),
    })
    const { cache, handler, options } = harness

    await handler(createQueryEvent())
    harness.travelTo(DAY_MS + 1_000)

    const stale = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledTimes(2)
    expect(stale.headers.get('x-unhead-cache')).toBe('STALE')
    expect(await stale.text()).toBe('[{"path":"/docs/head","version":0}]')

    await harness.settle()
    expect(cache.put).toHaveBeenCalledTimes(2)

    harness.travelTo(DAY_MS + 2_000)
    const refreshed = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledTimes(2)
    expect(refreshed.headers.get('x-unhead-cache')).toBe('HIT')
    expect(await refreshed.text()).toBe('[{"path":"/docs/head","version":1}]')
  })

  it('caches valid empty array results', async () => {
    const harness = createHarness({
      original: async () => [],
    })
    const { handler } = harness

    await handler(createQueryEvent())
    await harness.settle()

    const hit = await handler(createQueryEvent())
    expect(hit.headers.get('x-unhead-cache')).toBe('HIT')
    expect(await hit.text()).toBe('[]')
  })

  it.each([
    { name: 'a cacheable request', request: {} },
    {
      name: 'an uncached request',
      request: { path: QUERY_ROUTE },
    },
  ])('answers 400 when Nuxt Content refuses the client SQL on $name', async ({ request }) => {
    const refusal = 'Invalid query: Query must be a valid SELECT statement with proper syntax'
    const { cache, handler } = createHarness({
      original: vi.fn().mockRejectedValue(new Error(refusal)),
    })

    await expect(handler(createQueryEvent(request))).rejects.toMatchObject({ statusCode: 400, message: refusal })
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('preserves the original error contract and caches nothing on a cold failure', async () => {
    const failure = Object.assign(new Error('D1_ERROR: requests queued too long'), { statusCode: 500 })
    const original = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce([
        { path: '/docs/head' },
      ])
    const { cache, handler } = createHarness({ original })

    await expect(handler(createQueryEvent())).rejects.toBe(failure)
    expect(cache.put).not.toHaveBeenCalled()

    const response = await handler(createQueryEvent())
    expect(original).toHaveBeenCalledTimes(2)
    expect(await response.text()).toBe('[{"path":"/docs/head"}]')
    expect(cache.put).toHaveBeenCalledOnce()
  })

  it('recovers when a coalesced fill fails because its owning request ended', async () => {
    let rejectFirst!: (error: Error) => void
    const firstPending = new Promise<unknown>((_resolve, reject) => {
      rejectFirst = reject
    })
    let resolveReplacement!: (value: unknown) => void
    const replacementPending = new Promise<unknown>((resolve) => {
      resolveReplacement = resolve
    })
    const original = vi.fn()
      .mockReturnValueOnce(firstPending)
      .mockReturnValueOnce(replacementPending)
    const { handler } = createHarness({ original })

    const first = handler(createQueryEvent())
    await vi.waitFor(() => expect(original).toHaveBeenCalledOnce())
    const second = handler(createQueryEvent())
    const third = handler(createQueryEvent())
    // Let both waiting callers finish cache.match and attach to activeFills.
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(original).toHaveBeenCalledOnce()

    const endedError = new Error('This promise was created by a request that has since ended, so it can never settle.')
    const firstRejection = expect(first).rejects.toBe(endedError)
    rejectFirst(endedError)

    await firstRejection
    await vi.waitFor(() => expect(original).toHaveBeenCalledTimes(2))
    resolveReplacement([
      { path: '/docs/recovered' },
    ])

    const [recoveredSecond, recoveredThird] = await Promise.all([second, third])
    expect(recoveredSecond.status).toBe(200)
    expect(recoveredThird.status).toBe(200)
    expect(await recoveredSecond.json()).toEqual([
      { path: '/docs/recovered' },
    ])
    expect(await recoveredThird.json()).toEqual([
      { path: '/docs/recovered' },
    ])
    expect(original).toHaveBeenCalledTimes(2)
  })

  it.each([
    'info',
    'learn',
    'snippets',
    'futureCollection',
  ])('bypasses caching for %s queries', async (collection) => {
    const { cache, handler } = createHarness()
    const response = await handler(createQueryEvent({ path: `/__nuxt_content/${collection}/query?v=${CHECKSUM}` }))

    expect(await response.json()).toEqual([
      { path: '/docs/head' },
    ])
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it.each(['info', 'learn', 'snippets'])('preserves unrelated errors for %s queries', async (collection) => {
    const failure = new Error('D1_ERROR: requests queued too long')
    const { handler, cache } = createHarness({
      original: async () => {
        throw failure
      },
    })

    await expect(handler(createQueryEvent({ path: `/__nuxt_content/${collection}/query` }))).rejects.toBe(failure)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('keeps serving the stale entry when refreshes fail', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('D1_ERROR: requests queued too long')
    const harness = createHarness({
      original: vi.fn()
        .mockResolvedValueOnce([
          { path: '/docs/head', version: 0 },
        ])
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce([
          { path: '/docs/head', version: 1 },
        ]),
    })
    const { cache, handler } = harness

    await handler(createQueryEvent())
    await harness.settle()

    harness.travelTo(DAY_MS + 1_000)
    const stale = await handler(createQueryEvent())
    expect(stale.headers.get('x-unhead-cache')).toBe('STALE')
    await harness.settle()

    const record = JSON.parse(String(output.mock.calls.at(-1)![0]))
    expect(record).toMatchObject({
      'cache.kind': 'content-query',
      'cache.operation': 'refresh',
      'cache.outcome': 'failed',
    })

    harness.travelTo(DAY_MS + 2_000)
    const stillStale = await handler(createQueryEvent())
    expect(stillStale.headers.get('x-unhead-cache')).toBe('STALE')
    expect(await stillStale.text()).toBe('[{"path":"/docs/head","version":0}]')
    await harness.settle()
    expect(cache.put).toHaveBeenCalledTimes(2)

    const recovered = await handler(createQueryEvent())
    expect(recovered.headers.get('x-unhead-cache')).toBe('HIT')
    expect(await recovered.text()).toBe('[{"path":"/docs/head","version":1}]')
  })

  it.each(['GET', 'HEAD', 'PUT'])('rejects %s requests with 405 Method Not Allowed before touching D1 or Nuxt Content', async (method) => {
    const isCollectionReady = vi.fn(async () => true)
    const { cache, handler, options } = createHarness({ isCollectionReady })

    const response = await handler(createQueryEvent({ method }))
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty body', ''],
    ['invalid JSON', 'not-json'],
    ['a JSON null body', 'null'],
    ['a JSON array body', '[]'],
    ['a JSON primitive body', '"SELECT 1"'],
    [
      'an over-cache-cutoff JSON null body',
      `${' '.repeat(64 * 1024)}null`,
    ],
    [
      'an over-cache-cutoff invalid JSON body',
      'x'.repeat(64 * 1024 + 1),
    ],
  ])('rejects POST with %s as 400 Bad Request before delegating to Nuxt Content', async (_label, body) => {
    const isCollectionReady = vi.fn(async () => true)
    const { cache, handler, options } = createHarness({ isCollectionReady })

    const response = await handler(createQueryEvent({ body }))
    expect(response.status).toBe(400)
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('rejects over-cache-cutoff JSON null bodies on uncached collections as 400 Bad Request', async () => {
    const isCollectionReady = vi.fn(async () => true)
    const { cache, handler, options } = createHarness({ isCollectionReady })

    const response = await handler(createQueryEvent({
      path: `/__nuxt_content/learn/query?v=${CHECKSUM}`,
      body: `${' '.repeat(64 * 1024)}null`,
    }))
    expect(response.status).toBe(400)
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it.each([
    ['a cacheable collection', `${QUERY_ROUTE}?v=${CHECKSUM}`],
    ['an uncached collection', `/__nuxt_content/learn/query?v=${CHECKSUM}`],
  ])('rejects POST with Content-Length over the body limit on %s with 413 without reading the stream', async (_label, path) => {
    const isCollectionReady = vi.fn(async () => true)
    const { cache, handler, options } = createHarness({ isCollectionReady })
    const streamed = createStreamingQueryEvent({
      path,
      chunkSize: 64 * 1024,
      chunkCount: 20,
      headers: {
        'content-length': String(700_000),
      },
    })

    const response = await handler(streamed.event)
    expect(response.status).toBe(413)
    expect(streamed.pulls).toBe(0)
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it.each([
    [
      'missing Content-Length',
      {},
    ],
    [
      'spoofed small Content-Length',
      { 'content-length': '10' },
    ],
  ])('stops streaming and returns 413 when a chunked body exceeds the limit (%s)', async (_label, headers) => {
    const isCollectionReady = vi.fn(async () => true)
    const { cache, handler, options } = createHarness({ isCollectionReady })
    const streamed = createStreamingQueryEvent({
      chunkSize: 64 * 1024,
      chunkCount: 20,
      headers,
    })

    const response = await handler(streamed.event)
    expect(response.status).toBe(413)
    expect(streamed.pulls).toBeLessThan(20)
    expect(streamed.cancelled).toBe(true)
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('rejects GET on uncached collections with 405 Method Not Allowed', async () => {
    const isCollectionReady = vi.fn(async () => true)
    const { handler, options } = createHarness({ isCollectionReady })

    const response = await handler(createQueryEvent({
      method: 'GET',
      path: '/__nuxt_content/learn/query',
    }))
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
    expect(isCollectionReady).not.toHaveBeenCalled()
    expect(options.original).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'a missing caller version',
      request: { path: QUERY_ROUTE },
    },
    {
      name: 'a mismatched caller version',
      request: { path: `${QUERY_ROUTE}?v=checksum-old` },
    },
    {
      name: 'a body without a single sql field',
      request: {
        body: JSON.stringify({ page: 1 }),
      },
    },
    {
      name: 'a body with extra fields',
      request: {
        body: JSON.stringify({ sql: SQL, version: 2 }),
      },
    },
    {
      name: 'an oversized request body',
      request: {
        body: JSON.stringify({ sql: `SELECT ${'x'.repeat(64 * 1024)}` }),
      },
    },
    {
      name: 'a cookie-bearing request',
      request: {
        headers: { cookie: 'session=private' },
      },
    },
    {
      name: 'an authorized request',
      request: {
        headers: { authorization: 'Bearer secret' },
      },
    },
    {
      name: 'a range request',
      request: {
        headers: { range: 'bytes=0-1' },
      },
    },
    {
      name: 'a no-cache request',
      request: {
        headers: { 'cache-control': 'no-cache' },
      },
    },
  ])('bypasses caching for $name', async ({ request }) => {
    const { cache, handler, options } = createHarness()

    const response = await handler(createQueryEvent(request))
    expect(options.original).toHaveBeenCalledOnce()
    expect(response.headers.get('x-unhead-cache')).toBe('BYPASS')
    expect(await response.text()).toBe('[{"path":"/docs/head"}]')
    expect(cache.put).not.toHaveBeenCalled()
    expect(cache.match).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'the content checksum is unavailable',
      overrides: {
        resolveChecksum: () => undefined,
      },
    },
    {
      name: 'the deployment identity is unavailable',
      overrides: {
        resolveDeployment: () => '',
      },
    },
    {
      name: 'the cache is unavailable',
      overrides: {
        openCache: async () => undefined,
      },
    },
  ])('bypasses caching when $name', async ({ overrides }) => {
    const { cache, handler, options } = createHarness(overrides)

    const response = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(response.headers.get('x-unhead-cache')).toBe('BYPASS')
    expect(await response.text()).toBe('[{"path":"/docs/head"}]')
    expect(cache.put).not.toHaveBeenCalled()
    expect(cache.match).not.toHaveBeenCalled()
  })

  it('delegates without caching when a result exceeds the size bound', async () => {
    const harness = createHarness({
      original: vi.fn(async () => [
        {
          path: '/docs/head',
          body: 'x'.repeat(1024 * 1024),
        },
      ]),
    })
    const { cache, handler, options } = harness

    const response = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(response.headers.get('x-unhead-cache')).toBe('MISS')
    expect(await response.text()).toContain('/docs/head')
    await harness.settle()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('delegates to the original handler when the cache read fails', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { cache, handler, options } = createHarness()
    cache.match.mockRejectedValueOnce(new Error('cache unavailable'))

    const response = await handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()
    expect(await response.text()).toBe('[{"path":"/docs/head"}]')
    expect(cache.put).not.toHaveBeenCalled()

    const record = JSON.parse(String(output.mock.calls.at(-1)![0]))
    expect(record).toMatchObject({
      'cache.kind': 'content-query',
      'cache.operation': 'match',
      'cache.outcome': 'failed',
    })
  })

  it('coalesces identical concurrent fills into one query', async () => {
    let resolveOriginal: (value: unknown) => void = () => {}
    const { cache, handler, options } = createHarness({
      original: vi.fn(() => new Promise((resolve) => {
        resolveOriginal = resolve
      })),
    })

    const first = handler(createQueryEvent())
    await vi.waitFor(() => expect(options.original).toHaveBeenCalledOnce())
    const second = handler(createQueryEvent())
    expect(options.original).toHaveBeenCalledOnce()

    resolveOriginal([
      { path: '/docs/head' },
    ])
    const [firstResponse, secondResponse] = await Promise.all([first, second])
    expect(await firstResponse.text()).toBe('[{"path":"/docs/head"}]')
    expect(await secondResponse.text()).toBe('[{"path":"/docs/head"}]')
    expect(firstResponse).not.toBe(secondResponse)
    expect(cache.put).toHaveBeenCalledOnce()
  })

  it('stops coalescing and caching once the fill bound is exhausted', async () => {
    const resolvers: ((value: unknown) => void)[] = []
    const { cache, handler, options } = createHarness({
      original: vi.fn(() => new Promise((resolve) => {
        resolvers.push(resolve)
      })),
    })

    const requests: Promise<Response>[] = []
    for (let index = 0; index < 100; index++) {
      requests.push(handler(createQueryEvent({
        body: JSON.stringify({ sql: `SELECT ${index}` }),
      })))
    }
    await vi.waitFor(() => expect(options.original).toHaveBeenCalledTimes(100))

    const overflow = handler(createQueryEvent({
      body: JSON.stringify({ sql: 'SELECT a distinct overflow query' }),
    }))
    await vi.waitFor(() => expect(options.original).toHaveBeenCalledTimes(101))

    for (let index = 0; index < 100; index++) {
      resolvers[index]!([
        { index },
      ])
    }
    resolvers[100]!([
      { index: 0, source: 'overflow' },
    ])

    const overflowResponse = await overflow
    expect(await overflowResponse.text()).toBe('[{"index":0,"source":"overflow"}]')
    await Promise.all(requests)
    expect(cache.put).toHaveBeenCalledTimes(100)
  })

  it('rejects cacheable queries with 503 before D1 sync and caches only after readiness passes', async () => {
    let ready = false
    const isCollectionReady = vi.fn(async () => ready)
    const original = vi.fn(async () => [
      { path: '/docs/new-page' },
    ])
    const harness = createHarness({
      isCollectionReady,
      original,
    })

    await expect(harness.handler(createQueryEvent())).rejects.toMatchObject({ statusCode: 503 })
    expect(original).not.toHaveBeenCalled()
    expect(harness.cache.put).not.toHaveBeenCalled()

    ready = true
    const miss = await harness.handler(createQueryEvent())
    expect(miss.headers.get('x-unhead-cache')).toBe('MISS')
    expect(await miss.text()).toBe('[{"path":"/docs/new-page"}]')
    expect(original).toHaveBeenCalledOnce()
    await harness.settle()
    expect(harness.cache.put).toHaveBeenCalledOnce()

    // Warm fresh hits stay in the edge cache without re-checking D1 readiness.
    isCollectionReady.mockClear()
    const hit = await harness.handler(createQueryEvent())
    expect(hit.headers.get('x-unhead-cache')).toBe('HIT')
    expect(isCollectionReady).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'an uncached collection',
      request: { path: `/__nuxt_content/learn/query?v=${CHECKSUM}` },
    },
    {
      name: 'a no-cache docs request',
      request: {
        headers: { 'cache-control': 'no-cache' },
      },
    },
    {
      name: 'a stale caller checksum',
      request: { path: `${QUERY_ROUTE}?v=checksum-old` },
    },
  ])('gates $name with 503 when D1 is not ready for the deployed checksum', async ({ request }) => {
    const isCollectionReady = vi.fn(async () => false)
    const original = vi.fn(async () => [
      { path: '/docs/stale' },
    ])
    const { cache, handler } = createHarness({
      isCollectionReady,
      original,
    })

    await expect(handler(createQueryEvent(request))).rejects.toMatchObject({ statusCode: 503 })
    expect(isCollectionReady).toHaveBeenCalledOnce()
    expect(original).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('preserves a stale entry when D1 is not ready during background refresh', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    let ready = true
    const isCollectionReady = vi.fn(async () => ready)
    const original = vi.fn(async () => [
      { path: '/docs/head', version: 1 },
    ])
    const harness = createHarness({
      isCollectionReady,
      original,
    })

    await harness.handler(createQueryEvent())
    await harness.settle()
    expect(harness.cache.put).toHaveBeenCalledOnce()

    ready = false
    harness.travelTo(DAY_MS + 1_000)
    const stale = await harness.handler(createQueryEvent())
    expect(stale.headers.get('x-unhead-cache')).toBe('STALE')
    expect(await stale.text()).toBe('[{"path":"/docs/head","version":1}]')
    await harness.settle()

    expect(original).toHaveBeenCalledOnce()
    expect(harness.cache.put).toHaveBeenCalledOnce()
    const record = JSON.parse(String(output.mock.calls.at(-1)![0]))
    expect(record).toMatchObject({
      'cache.kind': 'content-query',
      'cache.operation': 'refresh',
      'cache.outcome': 'failed',
    })
  })
})

describe('content query cache nitro wiring', () => {
  async function fireNitroConfigHooks(config: Record<string, unknown>, options: { dev?: boolean } = {}) {
    const { default: nuxtConfig } = await import('../nuxt.config')
    const hooks: Record<string, ((...args: unknown[]) => unknown)[]> = {}
    const fakeNuxt = {
      options: { dev: options.dev ?? false },
      hooks: {
        hook(name: string, fn: (...args: unknown[]) => unknown) {
          hooks[name] ||= []
          hooks[name].push(fn)
        },
      },
    }
    for (const module of nuxtConfig.modules ?? []) {
      if (typeof module === 'function')
        await module({}, fakeNuxt)
    }
    for (const hook of hooks['nitro:config'] ?? [])
      await hook(config)
    return hooks
  }

  function contentHandlers() {
    return [
      { route: '/__nuxt_content/docsUnhead/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/docsUnheadV2/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/snippets/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/learn/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/info/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/futureCollection/query', handler: ORIGINAL_QUERY_HANDLER },
      { route: '/__nuxt_content/docsUnhead/sql_dump.txt', handler: '/abs/dump.js' },
    ]
  }

  it('wraps all collection query routes and aliases the captured handler', async () => {
    const config: Record<string, unknown> = {
      handlers: contentHandlers(),
    }
    await fireNitroConfigHooks(config)

    const handlers = config.handlers as { route: string, handler: string }[]
    expect(handlers.find(handler => handler.route === '/__nuxt_content/docsUnhead/query')!.handler)
      .toBe(resolveWrapperPath())
    expect(handlers.find(handler => handler.route === '/__nuxt_content/docsUnheadV2/query')!.handler)
      .toBe(resolveWrapperPath())
    expect(handlers.find(handler => handler.route === '/__nuxt_content/snippets/query')!.handler)
      .toBe(resolveWrapperPath())
    expect(handlers.find(handler => handler.route === '/__nuxt_content/docsUnhead/sql_dump.txt')!.handler)
      .toBe('/abs/dump.js')
    expect((config.alias as Record<string, string>)['#unhead-content-query-original'])
      .toBe(ORIGINAL_QUERY_HANDLER)
  })

  it.each([
    'info',
    'learn',
    'snippets',
    'futureCollection',
  ])('answers 400 through the registered %s route', async (collection) => {
    const config = {
      handlers: contentHandlers(),
    }
    await fireNitroConfigHooks(config)
    const refusal = new Error('Invalid query: Query must be a valid SELECT statement with proper syntax')
    const original = async () => {
      throw refusal
    }
    const { handler, cache } = createHarness({ original })
    const route = `/__nuxt_content/${collection}/query`
    const registered = config.handlers.find(entry => entry.route === route)!
    const dispatch = registered.handler === resolveWrapperPath()
      ? handler
      : original

    await expect(dispatch(createQueryEvent({ path: route }))).rejects.toMatchObject({ statusCode: 400, message: refusal.message })
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('refuses to wrap collection query handlers from different modules', async () => {
    const config = {
      handlers: contentHandlers().map(handler => handler.route === '/__nuxt_content/info/query'
        ? { ...handler, handler: '/abs/another-handler.js' }
        : handler),
    }

    await expect(fireNitroConfigHooks(config)).rejects.toThrow('different modules')
  })

  it('fails the build when a docs query handler is missing', async () => {
    const config: Record<string, unknown> = {
      handlers: contentHandlers().filter(handler => handler.route !== '/__nuxt_content/docsUnheadV2/query'),
    }

    await expect(fireNitroConfigHooks(config)).rejects.toThrow('/__nuxt_content/docsUnheadV2/query')
  })

  it('fails the build when a docs query handler is ambiguous', async () => {
    const config: Record<string, unknown> = {
      handlers: [
        ...contentHandlers(),
        ...contentHandlers(),
      ],
    }

    await expect(fireNitroConfigHooks(config)).rejects.toThrow('/__nuxt_content/docsUnhead/query')
  })

  it('disables runtime content integrity checks for production cloudflare-pages builds only', async () => {
    const prodConfig: Record<string, unknown> = {
      preset: 'cloudflare-pages',
      runtimeConfig: {
        content: { integrityCheck: true },
      },
      handlers: contentHandlers(),
    }
    await fireNitroConfigHooks(prodConfig, { dev: false })
    expect((prodConfig.runtimeConfig as { content: { integrityCheck: boolean } }).content.integrityCheck).toBe(false)

    const devConfig: Record<string, unknown> = {
      preset: 'cloudflare-pages',
      runtimeConfig: {
        content: { integrityCheck: true },
      },
      handlers: contentHandlers(),
    }
    await fireNitroConfigHooks(devConfig, { dev: true })
    expect((devConfig.runtimeConfig as { content: { integrityCheck: boolean } }).content.integrityCheck).toBe(true)

    const prerenderConfig: Record<string, unknown> = {
      preset: 'nitro-prerender',
      runtimeConfig: {
        content: { integrityCheck: true },
      },
      handlers: contentHandlers(),
    }
    await fireNitroConfigHooks(prerenderConfig, { dev: false })
    expect((prerenderConfig.runtimeConfig as { content: { integrityCheck: boolean } }).content.integrityCheck).toBe(true)
  })
})

function resolveWrapperPath(): string {
  return resolve('./server/handlers/content-query-cache.ts')
}
