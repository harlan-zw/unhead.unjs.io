<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import { formatTimeAgo } from '@vueuse/core'
import { normalizeReleaseBodyHeadings } from '~/utils/releases'

interface Release {
  body: string | null
  name: string
  prerelease: boolean
  publishedAt: string | null
  url: string
}

interface ReleaseStats {
  fetchedAt: number
  releases: Release[]
}

type ReleaseFilter = 'stable' | 'prerelease' | 'all'

definePageMeta({
  layout: 'main',
  breadcrumb: {
    icon: 'i-heroicons-home',
    ariaLabel: 'Home',
  },
})

const releasesTitle = 'Unhead Release Notes'
const releasesDescription = 'Follow stable and pre-release versions of Unhead, including fixes, features, and upgrade details.'

useSeoMeta({
  title: releasesTitle,
  description: releasesDescription,
  ogTitle: releasesTitle,
  ogDescription: releasesDescription,
  ogType: 'website',
  twitterCard: 'summary_large_image',
})

defineOgImage('Unhead', {
  title: releasesTitle,
  description: releasesDescription,
})

const RELEASES_PER_PAGE = 10
const requestFetch = useRequestFetch()
const fetchStats = () => requestFetch<ReleaseStats>('/api/stats.json')
const { data: preview, error: previewError, refresh: refreshPreview } = await useAsyncData('release-notes-preview', async () => {
  const { fetchedAt, releases } = await fetchStats()
  const stable = releases.filter(release => !release.prerelease)
  const { parseMarkdown } = await import('@nuxtjs/mdc/runtime')
  const notes = await Promise.all(stable.slice(0, RELEASES_PER_PAGE).map(async ({ body, ...release }) => {
    const markdown = normalizeReleaseBodyHeadings(body ?? '')
    const parsed = await parseMarkdown(markdown, { toc: false, contentHeading: false })
    return {
      ...release,
      parsed: { body: parsed.body, data: parsed.data },
    }
  }))
  return {
    fetchedAt,
    notes,
    total: releases.length,
    prerelease: releases.length - stable.length,
  }
})

const { data: allReleases, status, execute } = useAsyncData('release-notes-all', async () => (await fetchStats()).releases, {
  server: false,
  immediate: false,
})

const filterItems: TabsItem[] = [
  { label: 'Stable', value: 'stable', icon: 'i-carbon-checkmark-filled' },
  { label: 'Pre-releases', value: 'prerelease', icon: 'i-carbon-chemistry' },
  { label: 'All', value: 'all', icon: 'i-carbon-list' },
]

const activeFilter = ref<ReleaseFilter>('stable')
const visibleReleaseCount = ref(RELEASES_PER_PAGE)

const releases = computed(() => {
  const notes = preview.value?.notes ?? []
  if (!allReleases.value)
    return notes

  const rendered = new Map(notes.map(release => [release.name, release]))
  return allReleases.value.map(release => rendered.get(release.name) ?? release)
})

const counts = computed(() => {
  const total = allReleases.value?.length ?? preview.value?.total ?? 0
  const prerelease = allReleases.value?.filter(release => release.prerelease).length ?? preview.value?.prerelease ?? 0
  return { all: total, prerelease, stable: total - prerelease }
})

const filteredReleases = computed(() => {
  if (activeFilter.value === 'all') {
    return !allReleases.value && counts.value.prerelease
      ? []
      : releases.value
  }
  if (activeFilter.value === 'prerelease')
    return releases.value.filter(r => r.prerelease)
  return releases.value.filter(r => !r.prerelease)
})

const visibleReleases = computed(() => filteredReleases.value.slice(0, visibleReleaseCount.value))
const hasMoreReleases = computed(() => visibleReleaseCount.value < counts.value[activeFilter.value])
const needsMore = computed(() => !allReleases.value
  && filteredReleases.value.length < Math.min(visibleReleaseCount.value, counts.value[activeFilter.value]))

watch(needsMore, (needed) => {
  if (needed && status.value !== 'pending')
    void execute()
})

function setFilter(filter: string | number) {
  if (filter !== 'stable' && filter !== 'prerelease' && filter !== 'all')
    return
  visibleReleaseCount.value = RELEASES_PER_PAGE
  activeFilter.value = filter
}

function showMoreReleases() {
  visibleReleaseCount.value += RELEASES_PER_PAGE
}

const VersionSplitPattern = /(\.)/g

// credits https://github.com/antfu/releases.antfu.me/blob/main/app/components/TheItem.vue
const HighlightedVersion = defineComponent({
  props: {
    version: {
      type: String,
      required: true,
    },
  },
  setup(props) {
    return () => {
      const version = props.version
      const parts = version.split(VersionSplitPattern)

      let highlightedIndex = -1
      for (let i = parts.length - 1; i >= 0; i--) {
        if (parts[i] !== '.') {
          const num = +parts[i]!
          if (!Number.isNaN(num) && num > 0) {
            highlightedIndex = i
            break
          }
        }
      }

      const mergedParts = [
        parts.slice(0, highlightedIndex),
        parts.slice(highlightedIndex).join(''),
      ]

      const colors = [
        'text-rose-700 bg-rose-100 dark:text-rose-300 dark:bg-rose-700',
        'text-green-700 bg-green-100 dark:text-green-300 dark:bg-green-700',
        'text-purple-700 bg-purple-100 dark:text-purple-300 dark:bg-purple-700',
        'text-teal-700 bg-teal-100  dark:text-teal-300 dark:bg-teal-700',
      ]
      const color = colors[Math.round(highlightedIndex / 2)] || colors[3]

      return h('span', [
        'v',
        ...mergedParts.map((part, i) => {
          if (i) {
            return h('span', { class: `${color} font-bold px-1 rounded` }, part)
          }
          return part
        }),
      ])
    }
  },
})
</script>

<template>
  <div>
    <div class="gradient" />
    <section class="py-12 mb-14">
      <UContainer>
        <h1 class="text-3xl font-bold mb-8 text-center">
          Release Notes
        </h1>
        <div class="text-center">
          <div v-if="preview" class="mt-3 dark:text-neutral-300 text-sm">
            Last fetched:
            {{ formatTimeAgo(new Date(preview.fetchedAt)) }}.
          </div>
          <div class="mt-1 text-muted text-sm">
            See <NuxtLink external href="https://github.com/unjs/unhead/releases" target="_blank">
              GitHub Releases
            </NuxtLink> for realtime updates.
          </div>
        </div>

        <div class="flex justify-center mt-8 mb-10">
          <UTabs
            :model-value="activeFilter"
            :items="filterItems"
            :content="false"
            variant="pill"
            color="neutral"
            size="sm"
            @update:model-value="setFilter"
          />
        </div>

        <p v-if="activeFilter === 'prerelease' && counts.prerelease === 0" class="text-center text-dimmed text-sm py-8">
          No pre-releases found.
        </p>

        <TransitionGroup
          name="release-list"
          tag="ul"
          class="space-y-6 max-w-3xl mx-auto"
        >
          <li
            v-for="(release, key) in visibleReleases"
            :key="release.name"
            class="transform transition-all duration-300 hover:translate-y-[-2px]"
          >
            <div class="flex items-center mb-3 gap-2">
              <UBadge variant="soft" color="neutral">
                <UIcon name="i-carbon-calendar" class="w-3.5 h-3.5" />
                <time :datetime="new Date(release.publishedAt).toString()">
                  {{ formatTimeAgo(new Date(release.publishedAt)) }}
                </time>
              </UBadge>
              <UBadge v-if="release.prerelease" variant="subtle" color="warning" size="sm">
                <UIcon name="i-carbon-chemistry" class="w-3 h-3" />
                Pre-release
              </UBadge>
            </div>

            <UCard
              class="overflow-hidden border border-default shadow-sm hover:shadow-md transition-shadow duration-300"
            >
              <div class="flex items-center gap-3 pb-4 mb-4 border-b border-muted">
                <NuxtLink target="_blank" :to="`https://github.com/unjs/unhead/releases/tag/${release.name}`" :aria-label="`Release ${release.name}`">
                  <h2 class="text-xl font-bold flex items-center gap-2">
                    <HighlightedVersion :version="release.name.slice(1)" class="font-mono" />
                    <UBadge v-if="key === 0 && activeFilter !== 'prerelease'" icon="i-carbon-star" variant="soft">
                      Latest release
                    </UBadge>
                  </h2>
                </NuxtLink>
              </div>

              <div class="prose prose-zinc dark:prose-invert prose-sm max-w-none">
                <MDCRenderer v-if="'parsed' in release" :body="release.parsed.body" :data="release.parsed.data" />
                <MDC v-else :value="normalizeReleaseBodyHeadings(release.body ?? '')" />
              </div>

              <div v-if="release.url" class="mt-4 pt-4 border-t border-muted flex justify-end">
                <UButton
                  :to="release.url"
                  target="_blank"
                  variant="ghost"
                  size="xs"
                  color="neutral"
                  trailing-icon="i-heroicons-arrow-top-right-on-square"
                >
                  View on GitHub
                </UButton>
              </div>
            </UCard>
          </li>
        </TransitionGroup>

        <div v-if="previewError" class="mt-10 text-center">
          <p role="status" class="mb-3 text-sm">
            Could not load release notes.
          </p>
          <UButton variant="soft" color="neutral" @click="refreshPreview()">
            Try again
          </UButton>
        </div>
        <div v-else-if="needsMore && status === 'error'" class="mt-10 text-center">
          <p role="status" class="mb-3 text-sm">
            Could not load more releases.
          </p>
          <UButton variant="soft" color="neutral" @click="execute()">
            Try again
          </UButton>
        </div>
        <p v-else-if="needsMore" role="status" class="mt-10 text-center text-dimmed text-sm">
          Loading releases…
        </p>
        <div v-else-if="hasMoreReleases" class="mt-10 text-center">
          <UButton
            variant="soft"
            color="neutral"
            trailing-icon="i-carbon-chevron-down"
            @click="showMoreReleases"
          >
            Show more releases
          </UButton>
        </div>
      </UContainer>
    </section>
  </div>
</template>
