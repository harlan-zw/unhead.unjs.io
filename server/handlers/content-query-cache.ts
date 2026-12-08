/// <reference types="@cloudflare/workers-types" />

import { useRuntimeConfig } from 'nuxt/server'
import { checksums } from '#content/manifest'
import originalHandler from '#unhead-content-query-original'
import { CONTENT_QUERY_CACHE_NAME, createCachedContentQueryHandler } from '../utils/content-query-cache'

// The generated `#content/manifest` template types `checksums` from its JSON
// literal, which carries no index signature. Queries name collections
// dynamically, so widen it at this one boundary.
const contentChecksums = checksums as unknown as Record<string, string | undefined>

/**
 * All collection query routes use this handler for SQL rejection handling.
 * Only the two docs collections use the cache.
 * nuxt.config.ts captures the original Nuxt Content handler through an alias.
 */
export default createCachedContentQueryHandler({
  cacheCollections: ['docsUnhead', 'docsUnheadV2'],
  original: async event => originalHandler(event),
  resolveChecksum: collection => contentChecksums[collection],
  resolveDeployment: () => useRuntimeConfig().checkinDeployment || '',
  openCache: async () => {
    // Cloudflare Cache API. Environments without it (prerender, plain Node)
    // get no adapter and the handler delegates uncached.
    if (typeof caches === 'undefined')
      return undefined
    return caches.open(CONTENT_QUERY_CACHE_NAME)
  },
  waitUntil: (event, promise) => event.waitUntil(promise),
})
