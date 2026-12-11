<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import type { Stats } from '~/composables/data'
import { formatTimeAgo } from '@vueuse/core'
import { normalizeReleaseBodyHeadings } from '~/utils/releases'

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

const { data: stats } = await useFetch<Stats>('/api/stats.json', {
  key: 'stats-releases',
  pick: ['fetchedAt', 'releases'],
})

const filterItems: TabsItem[] = [
  { label: 'Stable', value: 'stable', icon: 'i-carbon-checkmark-filled' },
  { label: 'Pre-releases', value: 'prerelease', icon: 'i-carbon-chemistry' },
  { label: 'All', value: 'all', icon: 'i-carbon-list' },
]

const activeFilter = ref('stable')
const RELEASES_PER_PAGE = 10
const visibleReleaseCount = ref(RELEASES_PER_PAGE)

const releases = computed(() => stats.value?.releases || [])

const filteredReleases = computed(() => {
  if (activeFilter.value === 'all')
    return releases.value
  if (activeFilter.value === 'prerelease')
    return releases.value.filter(r => r.prerelease)
  return releases.value.filter(r => !r.prerelease)
})

const visibleReleases = computed(() => filteredReleases.value.slice(0, visibleReleaseCount.value))
const hasMoreReleases = computed(() => visibleReleaseCount.value < filteredReleases.value.length)

watch(activeFilter, () => {
  visibleReleaseCount.value = RELEASES_PER_PAGE
})

function showMoreReleases() {
  visibleReleaseCount.value += RELEASES_PER_PAGE
}

const prereleaseCount = computed(() => releases.value.filter(r => r.prerelease).length)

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
          <div class="mt-3 dark:text-neutral-300 text-sm">
            Last fetched:
            {{ formatTimeAgo(new Date(stats.fetchedAt)) }}.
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
            @update:model-value="activeFilter = String($event)"
          />
        </div>

        <p v-if="activeFilter === 'prerelease' && prereleaseCount === 0" class="text-center text-dimmed text-sm py-8">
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
              class="overflow-hidden border border-gray-200 dark:border-gray-800 shadow-sm hover:shadow-md transition-shadow duration-300"
              :class="release.prerelease && 'border-l-2 border-l-[var(--ui-warning)]'"
            >
              <div class="flex items-center gap-3 pb-4 mb-4 border-b border-gray-100 dark:border-gray-800">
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
                <MDC :value="normalizeReleaseBodyHeadings(release.body)" />
              </div>

              <div v-if="release.url" class="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 flex justify-end">
                <UButton
                  :to="release.url"
                  target="_blank"
                  variant="ghost"
                  size="sm"
                  color="neutral"
                  class="text-xs font-medium"
                  trailing-icon="i-heroicons-arrow-top-right-on-square"
                >
                  View on GitHub
                </UButton>
              </div>
            </UCard>
          </li>
        </TransitionGroup>

        <div v-if="hasMoreReleases" class="mt-10 text-center">
          <UButton
            variant="soft"
            color="neutral"
            trailing-icon="i-carbon-chevron-down"
            @click="showMoreReleases"
          >
            Show more releases
          </UButton>
        </div>

        <div class="mt-10 text-center">
          <p class="text-sm text-gray-500 dark:text-gray-400 mb-3">
            Looking for older releases?
          </p>
          <UButton
            to="https://github.com/unjs/unhead/releases"
            target="_blank"
            variant="outline"
            size="sm"
            class="font-medium"
            color="info"
            trailing-icon="i-heroicons-arrow-right"
          >
            View all releases on GitHub
          </UButton>
        </div>
      </UContainer>
    </section>
  </div>
</template>
