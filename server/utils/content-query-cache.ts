import type { H3Event } from 'h3'
import { createWideEvent } from '@harlan-zw/nuxt-wide-events/standalone'
import { createError, defineEventHandler, getRequestHeaders, getRequestURL } from 'h3'

export const CONTENT_QUERY_CACHE_NAME = 'unhead:content-queries:v1'

// Nuxt Content's `assertSafeQuery` starts every refusal of client SQL with this.
const INVALID_QUERY_PREFIX = 'Invalid query:'
// Cloudflare workerd throws this when awaiting a promise created by an ended request.
const CROSS_REQUEST_PROMISE_RE = /promise was created by a request that has since ended/i

const CACHE_SCHEMA_VERSION = 'v1'
const CACHE_KEY_ORIGIN = 'https://content-query.cache.unhead.internal'
const CACHE_CREATED_AT_HEADER = 'x-unhead-cache-created-at'
const CACHE_STATUS_HEADER = 'x-unhead-cache'

const minute = 60
const day = 24 * 60 * minute
// Cache keys bind the deployment id and the content checksum, so a stored
// result cannot change within one deployment. Serve it fresh for a full
// day; only requests after that pay for a background refresh.
const FRESH_MAX_AGE_SECONDS = day
const STALE_MAX_AGE_SECONDS = day
const STORED_CACHE_CONTROL = `public, max-age=${FRESH_MAX_AGE_SECONDS + STALE_MAX_AGE_SECONDS}`
// Matches Nuxt Content's MAX_QUERY_BODY_BYTES (100_000 * 6 + 16).
const MAX_REQUEST_BODY_BYTES = 100_000 * 6 + 16
const MAX_CACHEABLE_REQUEST_BODY_BYTES = 64 * 1024
const MAX_CACHED_RESULT_BYTES = 1024 * 1024
const MAX_CONCURRENT_FILLS = 100

const textEncoder = new TextEncoder()

/**
 * Per-isolate in-flight fills, keyed by the complete cache identity. Entries
 * are removed on both success and failure so a settled fill never serves
 * again. Coordination exists only within one isolate.
 */
const activeFills = new Map<string, Promise<FillOutcome>>()

export interface ContentQueryCacheAdapter {
  match: (request: Request) => Promise<Response | undefined>
  put: (request: Request, response: Response) => Promise<void>
}

export interface ContentQueryCacheIdentity {
  collection: string
  checksum: string
  deployment: string
  origin: string
  sqlHash: string
}

interface FillOutcome {
  body: string
}

type ContentQueryEligibility
  = | { tag: 'eligible', callerChecksum: string | undefined, sql: string }
    | { tag: 'ineligible' }
    | { tag: 'invalid-body' }
    | { tag: 'payload-too-large' }

type BoundedRequestBodyResult
  = | { tag: 'ok', text: string, byteLength: number }
    | { tag: 'too-large' }

export interface ContentQueryCacheHandlerOptions {
  /** Only these collections can use the query cache. */
  cacheCollections: readonly string[]
  /** The captured Nuxt Content query handler. Owns SQL validation and database access. */
  original: (event: H3Event) => Promise<unknown>
  /** The build-generated content checksum for a collection, from `#content/manifest`. */
  resolveChecksum: (collection: string) => string | undefined
  /**
   * Verifies that the backing database has finished syncing the deployed checksum
   * before serving uncached queries or filling the query cache.
   */
  isCollectionReady?: (event: H3Event, collection: string, checksum: string) => Promise<boolean>
  /** The deployed build identity; a new deployment must start a new key namespace. */
  resolveDeployment: (event: H3Event) => string
  /** Resolves the Cloudflare Cache adapter, or undefined when the runtime has none. */
  openCache: () => Promise<ContentQueryCacheAdapter | undefined>
  waitUntil: (event: H3Event, promise: Promise<unknown>) => void
  now?: () => number
}

export function createCachedContentQueryHandler(handlerOptions: ContentQueryCacheHandlerOptions) {
  const options: ContentQueryCacheHandlerOptions = {
    ...handlerOptions,
    original: event => handlerOptions.original(event).catch(rejectInvalidQuery),
  }
  const now = options.now ?? Date.now

  return defineEventHandler(async (event) => {
    // Nuxt Content registers query routes without a method filter; reject non-POST
    // probes before readBody(event) returns undefined and throws a 500.
    if (event.req.method !== 'POST')
      return buildErrorResponse(405, 'Method Not Allowed', { allow: 'POST' })

    const eligibility = await parseContentQueryEligibility(event)
    if (eligibility.tag === 'payload-too-large')
      return buildErrorResponse(413, 'Payload Too Large', undefined, 'Request body too large.')
    if (eligibility.tag === 'invalid-body')
      return buildErrorResponse(400, 'Bad Request', undefined, 'Invalid query: Request body must be a JSON object.')

    // Development runs against a local database with changing content, so the
    // query cache stays out of the path entirely.
    if (isDevRuntime())
      return serveUncached(event, options)

    const requestUrl = getRequestURL(event)
    const collection = requestUrl.pathname.split('/')[2] || ''
    const checksum = options.resolveChecksum(collection)
    if (!options.cacheCollections.includes(collection))
      return serveGatedUncached(event, collection, checksum, options)

    if (eligibility.tag === 'ineligible')
      return serveGatedUncached(event, collection, checksum, options)

    const deployment = options.resolveDeployment(event)
    if (!collection || !checksum || !deployment || eligibility.callerChecksum !== checksum)
      return serveGatedUncached(event, collection, checksum, options)

    if (requiresFreshResponse(event))
      return serveGatedUncached(event, collection, checksum, options)

    let cache: ContentQueryCacheAdapter | undefined
    try {
      cache = await options.openCache()
    }
    catch {
      logContentQueryCacheError('open')
      return serveGatedUncached(event, collection, checksum, options)
    }
    if (!cache)
      return serveGatedUncached(event, collection, checksum, options)

    const identity: ContentQueryCacheIdentity = {
      collection,
      checksum,
      deployment,
      origin: requestUrl.origin,
      sqlHash: await sha256Hex(eligibility.sql),
    }
    const cacheKey = createContentQueryCacheKey(identity)

    let cached: Response | undefined
    try {
      cached = await cache.match(cacheKey)
    }
    catch {
      logContentQueryCacheError('match')
      return serveGatedUncached(event, collection, checksum, options)
    }

    if (cached) {
      const age = getCacheAgeSeconds(cached, now)
      if (age <= FRESH_MAX_AGE_SECONDS)
        return restoreCachedResponse(cached, 'HIT')

      if (age <= FRESH_MAX_AGE_SECONDS + STALE_MAX_AGE_SECONDS) {
        options.waitUntil(
          event,
          ensureCollectionReady(event, collection, checksum, options)
            .then(() => runCoalescedFill(identity, cacheKey, cache, event, options, now))
            .catch(() => logContentQueryCacheError('refresh')),
        )
        return restoreCachedResponse(cached, 'STALE')
      }
    }

    await ensureCollectionReady(event, collection, checksum, options)
    const outcome = await runCoalescedFill(identity, cacheKey, cache, event, options, now)
    return buildJsonResponse(outcome.body, 'MISS')
  })
}

export function createContentQueryCacheKey(identity: ContentQueryCacheIdentity): Request {
  const url = new URL(`${CACHE_KEY_ORIGIN}/${CACHE_SCHEMA_VERSION}/${encodeURIComponent(identity.deployment)}/${encodeURIComponent(identity.collection)}/${encodeURIComponent(identity.checksum)}/${identity.sqlHash}`)
  url.searchParams.set('origin', identity.origin)
  return new Request(url, { method: 'GET' })
}

async function readBoundedRequestBody(event: H3Event, maxBytes: number): Promise<BoundedRequestBodyResult> {
  const declaredLength = Number(event.req.headers.get('content-length') || '')
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelRequestBody(event)
    return { tag: 'too-large' }
  }

  const cloned = event.req.clone()
  if (!cloned.body)
    return { tag: 'ok', text: '', byteLength: 0 }

  const reader = cloned.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  let exceeded = false

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      size += value.byteLength
      if (size > maxBytes) {
        exceeded = true
        return { tag: 'too-large' }
      }
      text += decoder.decode(value, { stream: true })
    }
    return { tag: 'ok', text: text + decoder.decode(), byteLength: size }
  }
  finally {
    if (exceeded) {
      // Request.clone() tees the body stream; cancel both branches together or
      // awaiting one branch deadlocks waiting for the other.
      await Promise.allSettled([
        reader.cancel(),
        cancelRequestBody(event),
      ])
    }
    reader.releaseLock()
  }
}

async function cancelRequestBody(event: H3Event): Promise<void> {
  await event.req.body?.cancel().catch(() => {
    // Cancellation can race with an already closed or locked request body.
  })
}

async function parseContentQueryEligibility(event: H3Event): Promise<ContentQueryEligibility> {
  const body = await readBoundedRequestBody(event, MAX_REQUEST_BODY_BYTES)
  if (body.tag === 'too-large')
    return { tag: 'payload-too-large' }

  if (!body.text.trim()) {
    await cancelRequestBody(event)
    return { tag: 'invalid-body' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(body.text)
  }
  catch {
    await cancelRequestBody(event)
    return { tag: 'invalid-body' }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    await cancelRequestBody(event)
    return { tag: 'invalid-body' }
  }

  if (body.byteLength > MAX_CACHEABLE_REQUEST_BODY_BYTES)
    return { tag: 'ineligible' }

  const record = parsed as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1 || keys[0] !== 'sql' || typeof record.sql !== 'string')
    return { tag: 'ineligible' }

  const callerChecksum = getRequestURL(event).searchParams.get('v') ?? undefined
  return { tag: 'eligible', callerChecksum, sql: record.sql }
}

/**
 * Nuxt Content throws a plain `Error` when it refuses client SQL, which Nitro
 * answers as a 500. The request is at fault, so answer 400 instead.
 */
function rejectInvalidQuery(error: unknown): never {
  if (error instanceof Error && error.message.startsWith(INVALID_QUERY_PREFIX))
    throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message })
  throw error
}

function requiresFreshResponse(event: H3Event): boolean {
  const headers = getRequestHeaders(event)
  if (headers.cookie || headers.authorization || headers.range)
    return true
  const cacheControl = headers['cache-control'] || ''
  return /(?:^|,)\s*(?:no-cache|no-store)\b/i.test(cacheControl)
}

async function ensureCollectionReady(
  event: H3Event,
  collection: string,
  checksum: string | undefined,
  options: ContentQueryCacheHandlerOptions,
): Promise<void> {
  if (!options.isCollectionReady || !collection || !checksum)
    return
  const ready = await options.isCollectionReady(event, collection, checksum)
  if (!ready) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Service Unavailable',
      message: `Content collection "${collection}" is not ready for checksum ${checksum}`,
    })
  }
}

async function serveGatedUncached(
  event: H3Event,
  collection: string,
  checksum: string | undefined,
  options: ContentQueryCacheHandlerOptions,
): Promise<Response> {
  await ensureCollectionReady(event, collection, checksum, options)
  return serveUncached(event, options)
}

async function serveUncached(event: H3Event, options: ContentQueryCacheHandlerOptions): Promise<Response> {
  const value = await options.original(event)
  return buildJsonResponse(JSON.stringify(value), 'BYPASS')
}

function runCoalescedFill(
  identity: ContentQueryCacheIdentity,
  cacheKey: Request,
  cache: ContentQueryCacheAdapter,
  event: H3Event,
  options: ContentQueryCacheHandlerOptions,
  now: () => number,
): Promise<FillOutcome> {
  const identityKey = cacheKey.url
  const existing = activeFills.get(identityKey)
  if (existing) {
    return existing.catch((error) => {
      if (!(error instanceof Error) || !CROSS_REQUEST_PROMISE_RE.test(error.message))
        throw error
      if (activeFills.get(identityKey) === existing)
        activeFills.delete(identityKey)
      // Recheck after eviction so multiple woken waiters share one replacement fill.
      const replacement = activeFills.get(identityKey)
      if (replacement)
        return replacement
      return startCoalescedFill(identityKey, cacheKey, cache, event, options, now)
    })
  }

  return startCoalescedFill(identityKey, cacheKey, cache, event, options, now)
}

function startCoalescedFill(
  identityKey: string,
  cacheKey: Request,
  cache: ContentQueryCacheAdapter,
  event: H3Event,
  options: ContentQueryCacheHandlerOptions,
  now: () => number,
): Promise<FillOutcome> {
  // Bound exceeded: delegate without caching and without coalescing, so a
  // burst of distinct queries cannot grow the map without limit.
  if (activeFills.size >= MAX_CONCURRENT_FILLS)
    return fillWithoutCaching(event, options)

  const fill = (async () => {
    const value = await options.original(event)
    const body = JSON.stringify(value)
    if (byteLength(body) <= MAX_CACHED_RESULT_BYTES) {
      options.waitUntil(
        event,
        storeResponse(cache, cacheKey, body, now).catch(() => logContentQueryCacheError('put')),
      )
    }
    return { body }
  })()

  const tracked = fill.finally(() => {
    if (activeFills.get(identityKey) === tracked)
      activeFills.delete(identityKey)
  })
  // Coalesced callers hold the only references to `tracked`, so every failure
  // is already surfaced through it. Marking the underlying fill as handled
  // only prevents a duplicate unhandled-rejection report when the shared
  // entry is referenced by other requests.
  fill.catch(() => {
    // handled through `tracked`
  })
  activeFills.set(identityKey, tracked)
  return tracked
}

async function fillWithoutCaching(event: H3Event, options: ContentQueryCacheHandlerOptions): Promise<FillOutcome> {
  const value = await options.original(event)
  return {
    body: JSON.stringify(value),
  }
}

async function storeResponse(
  cache: ContentQueryCacheAdapter,
  cacheKey: Request,
  body: string,
  now: () => number,
): Promise<void> {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set(CACHE_CREATED_AT_HEADER, String(now()))
  headers.set('cache-control', STORED_CACHE_CONTROL)

  await cache.put(cacheKey, new Response(body, { status: 200, headers }))
}

function restoreCachedResponse(cached: Response, status: 'HIT' | 'STALE'): Response {
  const headers = new Headers(cached.headers)
  headers.delete(CACHE_CREATED_AT_HEADER)
  headers.delete('cache-control')
  headers.set(CACHE_STATUS_HEADER, status)

  return new Response(cached.body, {
    headers,
    status: cached.status,
    statusText: cached.statusText,
  })
}

function buildJsonResponse(body: string, status: 'BYPASS' | 'MISS'): Response {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set(CACHE_STATUS_HEADER, status)

  return new Response(body, { status: 200, headers })
}

function buildErrorResponse(
  status: number,
  statusMessage: string,
  extraHeaders?: Record<string, string>,
  message?: string,
): Response {
  const headers = new Headers({ 'content-type': 'application/json', ...extraHeaders })
  const payload: Record<string, unknown> = { statusCode: status, statusMessage }
  if (message)
    payload.message = message
  return new Response(
    JSON.stringify(payload),
    { status, statusText: statusMessage, headers },
  )
}

function getCacheAgeSeconds(cached: Response, now: () => number): number {
  const createdAt = Number(cached.headers.get(CACHE_CREATED_AT_HEADER))
  return Number.isFinite(createdAt)
    ? Math.max(0, (now() - createdAt) / 1000)
    : Number.POSITIVE_INFINITY
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(input))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

function byteLength(input: string): number {
  return textEncoder.encode(input).length
}

function isDevRuntime(): boolean {
  return Boolean((import.meta as unknown as { dev?: boolean }).dev)
}

function logContentQueryCacheError(operation: string) {
  const event = createWideEvent({
    'cache.kind': 'content-query',
    'cache.name': CONTENT_QUERY_CACHE_NAME,
    'cache.operation': operation,
    'cache.outcome': 'failed',
  })
  event.setLevel('warn')
  event.emit()
}
