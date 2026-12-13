/// <reference types="@cloudflare/workers-types" />

import { resolveCloudflareBindings } from '@harlan-zw/nuxt-cloudflare/bindings'
import { useRuntimeConfig } from 'nuxt/server'
import { checksums } from '#content/manifest'
import originalHandler from '#unhead-content-query-original'
import { createContentCollectionReadinessCheck } from '../utils/content-d1-readiness'
import { CONTENT_QUERY_CACHE_NAME, createCachedContentQueryHandler } from '../utils/content-query-cache'

// The generated `#content/manifest` template types `checksums` from its JSON
// literal, which carries no index signature. Queries name collections
// dynamically, so widen it at this one boundary.
const contentChecksums = checksums as unknown as Record<string, string | undefined>

interface ContentRuntimeConfig {
  integrityCheck?: boolean
  database?: {
    bindingName?: string
  }
}

function getContentRuntimeConfig(): ContentRuntimeConfig | undefined {
  return (useRuntimeConfig() as { content?: ContentRuntimeConfig }).content
}

const checkD1CollectionReady = createContentCollectionReadinessCheck({
  resolveDatabase: (event) => {
    const bindingName = getContentRuntimeConfig()?.database?.bindingName || 'DB'
    return resolveCloudflareBindings<Record<string, unknown>>(event)?.[bindingName] as D1Database | undefined
  },
})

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
  isCollectionReady: async (event, collection, checksum) => {
    // When Nuxt Content's own integrity check is active (dev, prerender), it owns
    // schema and data synchronization. When disabled on Cloudflare Pages, gate
    // queries and cache fills on D1 having synced the deployed checksum.
    if (getContentRuntimeConfig()?.integrityCheck !== false)
      return true
    return checkD1CollectionReady(event, collection, checksum)
  },
  openCache: async () => {
    // Cloudflare Cache API. Environments without it (prerender, plain Node)
    // get no adapter and the handler delegates uncached.
    if (typeof caches === 'undefined')
      return undefined
    return caches.open(CONTENT_QUERY_CACHE_NAME)
  },
  waitUntil: (event, promise) => event.waitUntil(promise),
})
