import type { ContentNavigationItem } from '@nuxt/content'
import { titleCase } from 'scule'
import { shareCodeMarkup } from '~~/utils/content'
import { createResilientDocsQuery } from '~~/utils/docs-retry'
import {
  getLastPathSegment,
  getPathSection,
  getPathSegments,
  getPathSubSection,
  getPathWithFramework,
  getPathWithoutFramework,
} from '~~/utils/urls'
import { useFrameworkSelector } from '~/composables/frameworkSelector'

export interface NavItem extends ContentNavigationItem {
  html?: boolean
  deprecated?: boolean
  tag?: string
  icon?: string
  new?: boolean
  children?: NavItem[]
}

export interface Stats {
  fetchedAt: number
  modules: any[]
  versions: string[]
  stars: { stars: number }
  commitCount: number
  issuesClosed: number
  releases: any[]
  contributors: any[]
}

export async function useStats(options?: { lazy?: boolean, server?: boolean }) {
  const { data: stats } = await useFetch<Stats>('/api/stats.json', {
    key: 'stats-summary',
    pick: [
      'fetchedAt',
      'modules',
      'versions',
      'stars',
      'commitCount',
      'issuesClosed',
      'contributors',
    ],
    ...options,
  })
  return stats
}

// Module-level so the cache survives across requests on the server and across
// client navigations, giving D1 overload windows a stale fallback.
const queryDocs = createResilientDocsQuery({
  onStaleFallback: (error, key) => {
    console.warn('[docs] Serving stale content after query failure', key, error)
  },
})

export async function useCurrentDocPage() {
  const nuxtApp = useNuxtApp()
  const route = useRouter().currentRoute.value
  if (nuxtApp.static.data.docsCurrent?.path === route.path) {
    return await nuxtApp.static.data.docsCurrent.promise
  }

  const contentPath = route.path
  const fallbackPath = getPathWithoutFramework(route.path)
  const isV2 = route.path.startsWith('/docs/v2')
  const collection = isV2 ? 'docsUnheadV2' : 'docsUnhead'
  const queryPage = (path: string) => queryDocs(`${collection}:page:${path}`, async () => {
    const page = await queryCollection(collection).path(path).first()
    if (Array.isArray(page?.body?.value))
      shareCodeMarkup(page.body.value)
    return page
  })

  const navigation = inject<NavRef | undefined>('navigation')
  const loadNavigation = inject<(() => Promise<unknown>) | undefined>('loadNavigation')

  // app.vue provides its navigation ref and loader. The surroundings API
  // rebuilds that same tree, so reading the injected value removes a second
  // full-collection listing from each SSR render.
  //
  // Start the listing here and await it only inside the handler. A composable
  // called from `<script setup>` loses the Nuxt app context at its first
  // `await`. An `await` before `useAsyncData` makes it throw E1001 on the
  // server, and every docs page then returns a 500.
  const navigationTree = resolveInjectedNavigationTree(navigation, loadNavigation)

  const p = (async () => {
    // Reuse server content during hydration instead of loading browser SQLite.
    const { data: docResult, error: docError } = await useAsyncData(`docs:${collection}:${contentPath}`, async () => {
      let result = await queryPage(contentPath)
      if (!result.data)
        result = await queryPage(fallbackPath)
      const pageData = result.data
      if (!pageData?.body?.value)
        return { page: pageData, surround: [] }

      const tree = await navigationTree
      const pageListing = findFlatPagePaths(tree)
      const pageIndex = pageListing.indexOf(pageData.path)
      if (pageIndex === -1)
        return { page: pageData, surround: [] }

      const neighbourPaths = [
        pageListing[pageIndex - 1] ?? null,
        pageListing[pageIndex + 1] ?? null,
      ].filter(path => path !== null)
      if (!neighbourPaths.length)
        return { page: pageData, surround: [] }

      // Titles come from the navigation tree; descriptions need one tiny
      // two-row select (the navigation listing columns do not carry them).
      const { data: neighbourRows } = await queryDocs(
        `${collection}:neighbours:${pageData.path}`,
        () => queryCollection(collection)
          .where('path', 'IN', neighbourPaths)
          .select('path', 'title', 'description')
          .all(),
      )

      return {
        page: pageData,
        surround: neighbourPaths.map((neighbourPath) => {
          const row = neighbourRows.find(row => row.path === neighbourPath)
          return {
            path: neighbourPath,
            title: row?.title ?? getNavNodeTitle(tree, neighbourPath) ?? neighbourPath.replaceAll('-', ' '),
            description: row?.description ?? '',
          }
        }),
      }
    })
    if (docError.value)
      throw docError.value
    const pageData = docResult.value?.page

    if (!pageData?.body?.value) {
      throw createError({ statusCode: 404, statusMessage: `Page not found: ${route.path}`, fatal: true })
    }

    const surroundData = docResult.value?.surround ?? []

    const page = ref(pageData)
    const surround = ref(surroundData.filter(m => m).map(m => ({
      ...m,
      _path: m.path,
    })))

    return {
      page,
      surround,
      isV2,
    }
  })()

  nuxtApp.static.data.docsCurrent = {
    promise: p,
    path: toRaw(route.path),
  }
  return p
}

function mapPath(data) {
  return [
    ...data.map((item) => {
      if (item.children?.length && !item.page) {
        item.title = titleCase(item.title)
        item.children = mapPath(item.children)
      }
      return {
        ...item,
        children: item.children
          ? [...item.children]
          : undefined,
        _path: item.path,
      }
    }),
  ]
}

function flattenNavigation(items: NavItem[]): NavItem[] {
  return items.flatMap(item => [
    item,
    ...flattenNavigation(item.children || []),
  ])
}

interface NavNode {
  title: string
  path: string
  page?: false
  children?: NavNode[]
}

interface NavRef {
  value: NavNode[] | null
}

/**
 * Visits a @nuxt/content navigation tree pre-order depth-first, mirroring the
 * traversal in @nuxt/content's own surroundings implementation, and keeps the
 * paths of leaf nodes (drop non-page nodes like folder separators; index pages
 * whose only child shares their path count as the folder itself).
 */
function findFlatPagePaths(items: NavNode[]): string[] {
  const paths: string[] = []
  function visit(node: NavNode) {
    const childPaths = new Set((node.children ?? []).filter(c => c.path).map(c => c.path))
    const isLeafPage = !node.children?.length
      && typeof node.path === 'string'
      && node.path.length > 1
      && !childPaths.has(node.path)
    if (isLeafPage) {
      paths.push(node.path)
      return
    }
    for (const child of node.children || [])
      visit(child)
  }

  for (const node of items)
    visit(node)
  return paths
}

function getNavNodeTitle(items: NavNode[], path: string): string | undefined {
  for (const node of items) {
    if (node.path === path)
      return node.title
    if (node.children?.length) {
      const childTitle = getNavNodeTitle(node.children, path)
      if (childTitle !== undefined)
        return childTitle
    }
  }
  return undefined
}

/**
 * Returns the injected navigation tree, filling it in by running the loader
 * app.vue provides when a navigation listing has not happened yet. Without a
 * provider (a page outside the docs layout) this resolves to an empty list
 * and the rendered docs page simply carries no surround link.
 */
async function resolveInjectedNavigationTree(
  navigation: NavRef | undefined,
  loadNavigation: (() => Promise<unknown>) | undefined,
): Promise<NavNode[]> {
  if (!navigation || !loadNavigation)
    return []
  if (!navigation.value?.length)
    await loadNavigation()
  return navigation.value ?? []
}

export function enhanceTitlesAndIcons(n: NavItem) {
  if (n.children) {
    n.children = n.children.map(enhanceTitlesAndIcons)
  }
  if (n.title.endsWith('()')) {
    n.html = true
    const [fnName] = n.title.split('()')
    n.title = `<code class="language-ts shiki shiki-themes github-light-high-contrast github-light-high-contrast github-dark-high-contrast" language="ts"><span style="--shiki-light: #512598; --shiki-default: #512598; --shiki-dark: #82AAFF;">${fnName}</span><span style="--shiki-light: #0E1116; --shiki-default: #0E1116; --shiki-dark: #BABED8;">()</span></code>`
  }
  else if (n.title.startsWith('<') && n.title.endsWith('>') && !n.title.includes('<code')) {
    const inner = n.title.slice(1, -1)
    n.html = true
    n.title = `<code class="language-ts shiki shiki-themes github-light-high-contrast github-light-high-contrast github-dark-high-contrast" language="ts"><span class="line" line="2"><span style="--shiki-light: #0E1116; --shiki-default: #0E1116; --shiki-dark: #89DDFF;">  &lt;</span><span style="--shiki-light: #055D20; --shiki-default: #055D20; --shiki-dark: #F07178;">${inner}</span><span style="--shiki-light: #0E1116; --shiki-default: #0E1116; --shiki-dark: #89DDFF;"> /&gt;
</span></span></code>`
  }
  return n
}

export function useDocsNav(all: boolean = false) {
  const { selectedFramework } = useFrameworkSelector()
  const route = useRoute()
  const navigation = inject<Ref<NavItem[]>>('navigation', ref([]))
  return computed(() => {
    const _nav = toValue(navigation)
    const framework = selectedFramework.value.slug
    const nav = mapPath(_nav)

    // For section matching, use the actual path (with v2 prefix if on v2)
    const pathWithoutFramework = getPathWithoutFramework(route.path)
    const isV2 = route.path.startsWith('/docs/v2')
    const versionPrefix = isV2 ? '/docs/v2' : '/docs'
    // v2 needs 3 segments (/docs/v2/head), v3 needs 2 (/docs/head)
    const sectionPath = isV2
      ? getPathSegments(pathWithoutFramework, 3)
      : getPathSection(pathWithoutFramework)
    // For v2, nav is nested under /docs/v2 parent, so look in children
    const sectionDocs = isV2
      ? nav.find(n => n.path === '/docs/v2')?.children?.find(c => c.path?.startsWith(sectionPath))
      : nav.find(n => n.path?.startsWith(sectionPath))
    const frameworkRoot = isV2
      ? nav.find(n => n.path === '/docs/v2')?.children?.find(n => n.path === `/docs/v2/${framework}`)
      : nav.find(n => n.path === `/docs/${framework}`)
    const frameworkSectionPath = getPathWithFramework(sectionPath, framework)
    const subSectionPath = isV2
      ? getPathSegments(pathWithoutFramework, 4)
      : getPathSubSection(pathWithoutFramework)
    const frameworkSubSectionPath = getPathWithFramework(subSectionPath, framework)
    const frameworkDocs = frameworkRoot
      ?.children
      ?.find(n => n.path === frameworkSectionPath)
      ?.children
      ?.find(n => n.path === frameworkSubSectionPath)
      ?.children
      ?.map((c) => {
        return {
          ...c,
          icon: selectedFramework.value?.icon,
        }
      })

    const subSectionDocs = sectionDocs?.children?.find(n => n.path === (isV2
      ? getPathSegments(pathWithoutFramework, 4)
      : getPathSubSection(pathWithoutFramework)))?.children

    // For v2, sections are nested under /docs/v2 parent
    const allSections = isV2
      ? (nav.find(n => n.path === '/docs/v2')?.children || []).filter(n => n.path?.startsWith(`${versionPrefix}/head`) || n.path?.startsWith(`${versionPrefix}/schema-org`))
      : nav.filter(n => n.path?.startsWith(`${versionPrefix}/head`) || n.path?.startsWith(`${versionPrefix}/schema-org`))
    const bottom = (all
      ? [...allSections]
      : [
          ...(subSectionDocs || []),
        ])
      .map((section) => {
        return {
          ...section,
          children: [
            ...section.children ?? [],
            ...((frameworkDocs || []).find((s2) => {
              return getPathWithoutFramework(s2?.path) === section.path
            })?.children || []).map((c) => {
              return {
                ...c,
                icon: selectedFramework.value?.icon,
              }
            }),
            // sort by stem
          ].toSorted((a, b) => {
            const aIsFramework = a.icon ? 1 : 0
            const bIsFramework = b.icon ? 1 : 0
            if (aIsFramework !== bIsFramework)
              return aIsFramework - bIsFramework
            return getLastPathSegment(a.stem).localeCompare(getLastPathSegment(b.stem))
          }),
        }
      })
      .map(enhanceTitlesAndIcons)
      // Shared pages keep their framework-neutral canonical paths. Authored
      // framework pages already carry their framework prefix and remain
      // independently discoverable in the same navigation tree.
    const navFlat = flattenNavigation(nav)
    // Releases and general migration guides are framework-neutral content.
    const contentSections = nav
      .filter(n =>
        n.path?.startsWith(`${versionPrefix}/releases`) || n.path?.startsWith(`${versionPrefix}/migration-guide`),
      )
      .toSorted((a, b) => {
        // releases before migration-guide
        const aIsReleases = a.path?.includes('/releases')
          ? 0
          : 1
        const bIsReleases = b.path?.includes('/releases')
          ? 0
          : 1
        return aIsReleases - bIsReleases
      })
      .map(section => ({
        ...section,
        children: section.children?.map(c => ({ ...c })),
      }))
    // Top horizontal sub-section nav: always show head's User Guides + API + Releases,
    // independent of current section (so it stays visible on releases/migration pages too)
    const headSectionDocs = isV2
      ? nav.find(n => n.path === '/docs/v2')?.children?.find(c => c.path === `${versionPrefix}/head`)
      : nav.find(n => n.path === `${versionPrefix}/head`)
    const firstSubSectionLinks = [
      ...(headSectionDocs?.children || []).filter(n =>
        n.path?.includes('/head/') || n.path?.endsWith('/head'),
      ),
      ...contentSections.filter(n => n.path?.includes('/releases')),
    ]
    return {
      navFlat,
      bottom,
      firstSubSectionLinks,
      contentSections,
    }
  })
}
