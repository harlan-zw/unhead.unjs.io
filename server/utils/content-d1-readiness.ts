/// <reference types="@cloudflare/workers-types" />

import type { H3Event } from 'h3'
import type { D1RetryOptions } from './d1-retry'
import { wrapD1WithRetry } from './d1-retry'

const DEFAULT_INFO_TABLE = '_content_info'
const SAFE_SQL_IDENTIFIER_RE = /^\w+$/
const MISSING_TABLE_RE = /no such table/i

export interface ContentCollectionReadinessOptions {
  /** Resolves the D1 database binding for the current request, if available. */
  resolveDatabase: (event: H3Event) => D1Database | undefined
  /** Nuxt Content metadata table storing collection checksums and readiness flags. */
  infoTable?: string
  /** Retry configuration applied when wrapping an unwrapped D1 binding for reads. */
  retry?: D1RetryOptions
}

interface ContentInfoRow {
  version?: unknown
  ready?: unknown
}

function isMissingInfoTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const candidate = error as { message?: unknown, cause?: { message?: unknown } }
  const messages = [candidate.message, candidate.cause?.message]
    .filter((value): value is string => typeof value === 'string')
  return messages.some(message => MISSING_TABLE_RE.test(message))
}

function isReadyFlag(value: unknown): boolean {
  return value === true || value === 1
}

/**
 * Verifies that D1's `_content_info` row for a collection matches the deployed
 * checksum with `ready = true`. Verified `(collection, checksum)` pairs stay in
 * isolate memory as plain strings (never shared Promises), so subsequent reads
 * add zero D1 queries and cannot trigger workerd cross-request promise errors.
 */
export function createContentCollectionReadinessCheck(options: ContentCollectionReadinessOptions) {
  const infoTable = options.infoTable || DEFAULT_INFO_TABLE
  if (!SAFE_SQL_IDENTIFIER_RE.test(infoTable))
    throw new Error(`Invalid content info table identifier: ${infoTable}`)

  const readyChecksums = new Map<string, string>()

  return async function isCollectionReady(event: H3Event, collection: string, checksum: string): Promise<boolean> {
    if (!collection || !checksum)
      return false
    if (readyChecksums.get(collection) === checksum)
      return true

    const db = options.resolveDatabase(event)
    if (!db)
      return false

    const retryingDb = wrapD1WithRetry(db, options.retry)
    try {
      const row = await retryingDb
        .prepare(`SELECT version, ready FROM ${infoTable} WHERE id = ?`)
        .bind(`checksum_${collection}`)
        .first<ContentInfoRow>()
      const ready = row?.version === checksum && isReadyFlag(row.ready)
      if (ready)
        readyChecksums.set(collection, checksum)
      return ready
    }
    catch (error) {
      if (isMissingInfoTableError(error))
        return false
      throw error
    }
  }
}
