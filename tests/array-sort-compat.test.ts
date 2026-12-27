import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, toValue, watch } from 'vue'
import { useDocsNav } from '../app/composables/data'
import { useFrameworkSelector } from '../app/composables/frameworkSelector'
import { generateUseHeadCode } from '../layers/tools/app/composables/useCapoAnalyzer'

function withoutToSorted<T>(fn: () => T): T {
  const arrayProto = Object.getPrototypeOf([]) as object
  const descriptor = Object.getOwnPropertyDescriptor(arrayProto, 'toSorted')
  Object.defineProperty(arrayProto, 'toSorted', {
    value: undefined,
    configurable: true,
    writable: true,
  })
  try {
    return fn()
  }
  finally {
    if (descriptor)
      Object.defineProperty(arrayProto, 'toSorted', descriptor)
  }
}

describe('array sorting compatibility without ES2023 toSorted', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('builds docs navigation without Array.prototype.toSorted', () => {
    const navigation = ref([
      {
        title: 'Migration Guide',
        path: '/docs/migration-guide',
        children: [
          { title: 'v2 to v3', path: '/docs/migration-guide/v2-to-v3', stem: '2.v2-to-v3' },
        ],
      },
      {
        title: 'Releases',
        path: '/docs/releases',
        children: [
          { title: 'v3', path: '/docs/releases/v3', stem: '1.v3' },
        ],
      },
      {
        title: 'Head',
        path: '/docs/head',
        children: [
          {
            title: 'Guides',
            path: '/docs/head/guides',
            children: [
              {
                title: 'Core Concepts',
                path: '/docs/head/guides/core-concepts',
                children: [
                  { title: 'Titles', path: '/docs/head/guides/core-concepts/titles', stem: '2.titles' },
                  { title: 'Getting Started', path: '/docs/head/guides/core-concepts/getting-started', stem: '1.getting-started' },
                ],
              },
            ],
          },
        ],
      },
      {
        title: 'Vue',
        path: '/docs/vue',
        children: [
          {
            title: 'Head',
            path: '/docs/vue/head',
            children: [
              {
                title: 'Guides',
                path: '/docs/vue/head/guides',
                children: [
                  {
                    title: 'Core Concepts',
                    path: '/docs/vue/head/guides/core-concepts',
                    children: [
                      { title: 'Reactivity', path: '/docs/vue/head/guides/core-concepts/reactivity', stem: '0.reactivity' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ])

    vi.stubGlobal('computed', computed)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('toValue', toValue)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('inject', () => navigation)
    vi.stubGlobal('useRoute', () => ({ path: '/docs/vue/head/guides/core-concepts/titles' }))
    vi.stubGlobal('useState', (_key: string, init: () => string | undefined) => ref(init()))

    const result = withoutToSorted(() => useDocsNav().value)
    expect(result.bottom[0]?.children?.map(item => item.path)).toEqual([
      '/docs/head/guides/core-concepts/getting-started',
      '/docs/head/guides/core-concepts/titles',
      '/docs/vue/head/guides/core-concepts/reactivity',
    ])
    expect(result.contentSections.map(item => item.path)).toEqual([
      '/docs/releases',
      '/docs/migration-guide',
    ])
  })

  it('orders framework selector items without Array.prototype.toSorted', () => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('useRoute', () => ({ path: '/docs/vue/head/guides/get-started/installation' }))
    vi.stubGlobal('useState', (_key: string, init: () => string | undefined) => ref(init()))

    const nav = ref({
      navFlat: [
        { path: '/docs/vue/head/guides/get-started/installation' },
      ],
    })
    const frameworks = withoutToSorted(() => useFrameworkSelector(nav).frameworks.value)
    expect(frameworks[0]?.slug).toBe('vue')
  })

  it('generates Capo useHead code without Array.prototype.toSorted', () => {
    const code = withoutToSorted(() => generateUseHeadCode([
      {
        tag: 'meta',
        attributes: { name: 'description', content: 'Docs' },
        weight: 5,
        weightLabel: 'other',
        color: 'gray',
        raw: '<meta name="description" content="Docs">',
      },
      {
        tag: 'title',
        attributes: {},
        content: 'Unhead',
        weight: 2,
        weightLabel: 'title',
        color: 'green',
        raw: '<title>Unhead</title>',
      },
    ], 'typescript'))

    expect(code).toContain('title: "Unhead"')
    expect(code).toContain('"name": "description"')
  })
})
