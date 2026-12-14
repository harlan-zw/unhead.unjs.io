import { parseURL } from 'ufo'

const SITE_ORIGIN = 'https://unhead.unjs.io'
const SITE_HOST = 'unhead.unjs.io'
const EdgeSlashesPattern = /^\/+|\/+$/g
const RepeatedCharPattern = /^(.)\1+$/
const WhitespacePattern = /\s+/
const FORWARD_TIMEOUT_MS = 5_000

export interface ResolvedFeedbackPath {
  storagePath: string
  canonicalPath: string
  legacyPath: string
}

export interface ForwardFeedbackAlertInput {
  url?: string | null
  comment: string
  path: string
  toolId?: string
  reason?: string
  context?: Record<string, unknown>
}

export type FeedbackFetch = (
  input: string,
  init: RequestInit,
) => Promise<{ ok: boolean, status?: number }>

export type ForwardFeedbackAlertResult
  = | { _tag: 'ok' }
    | { _tag: 'skipped', reason: 'disabled' | 'low-quality' }
    | { _tag: 'err', reason: 'upstream', status: number }
    | { _tag: 'err', reason: 'network' }

// Lenient junk filter matching nuxtseo.com's operator alert gate.
// Every comment is still stored in local D1; only quality comments trigger alerts.
export function isQualityComment(comment?: string | null): boolean {
  if (!comment)
    return false
  const t = comment.trim()
  if (t.length < 10)
    return false
  if (RepeatedCharPattern.test(t))
    return false
  const words = t.split(WhitespacePattern).filter(w => w.length > 1)
  return words.length >= 2 || t.length >= 20
}

function normalizePathname(raw: string): ResolvedFeedbackPath {
  const pathname = parseURL(raw).pathname || ''
  const trimmed = pathname.replace(EdgeSlashesPattern, '').slice(0, 499)
  const canonicalPath = trimmed
    ? `/${trimmed}`
    : '/'
  return {
    storagePath: canonicalPath,
    canonicalPath,
    legacyPath: trimmed,
  }
}

export function resolveFeedbackPath(input: {
  path?: string
  toolId?: string
  referer?: string
}): ResolvedFeedbackPath {
  const rawPath = input.path?.trim()
  if (rawPath)
    return normalizePathname(rawPath)

  if (input.toolId)
    return normalizePathname(`/tools/${input.toolId}`)

  return normalizePathname(input.referer || '')
}

export async function forwardFeedbackAlert(
  input: ForwardFeedbackAlertInput,
  fetcher: FeedbackFetch = globalThis.fetch,
): Promise<ForwardFeedbackAlertResult> {
  const targetUrl = input.url?.trim()
  if (!targetUrl)
    return { _tag: 'skipped', reason: 'disabled' }

  if (!isQualityComment(input.comment))
    return { _tag: 'skipped', reason: 'low-quality' }

  const canonicalPath = input.path.startsWith('/')
    ? input.path
    : `/${input.path}`
  const body = {
    comment: input.comment,
    ...(input.toolId
      ? { toolId: input.toolId }
      : {}),
    context: {
      ...input.context,
      site: SITE_HOST,
      path: canonicalPath,
      ...(input.toolId
        ? { toolId: input.toolId }
        : {}),
      ...(input.reason
        ? { reason: input.reason }
        : {}),
    },
  }

  try {
    const response = await fetcher(targetUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'referer': `${SITE_ORIGIN}${canonicalPath}`,
      },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(FORWARD_TIMEOUT_MS)
        : undefined,
    })

    if (!response.ok)
      return { _tag: 'err', reason: 'upstream', status: response.status || 502 }

    return { _tag: 'ok' }
  }
  catch {
    return { _tag: 'err', reason: 'network' }
  }
}
