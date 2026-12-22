import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, watch } from 'vue'
import { useNavMenu } from '../app/composables/navMenu'
import { getDocPath, getHomepageDocPath } from '../utils/urls'

describe('streaming SSR navigation', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['/docs/react', 'react'],
    ['/docs/vue', 'vue'],
    ['/docs/svelte', 'svelte'],
    ['/docs/solid-js', 'solid-js'],
    ['/docs/angular', 'typescript'],
    ['/docs/nuxt', 'typescript'],
    ['/docs/v2/react', 'react'],
    ['/docs', 'typescript'],
  ])('opens the available v3 guide from %s', (prefix, framework) => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('useRoute', () => ({ path: `${prefix}/head/guides/get-started/installation` }))
    vi.stubGlobal('useState', (_key: string, init: () => string | undefined) => ref(init()))

    const { megaMenuItems } = useNavMenu()
    const link = megaMenuItems.value.flatMap(menu => menu.categories)
      .flatMap(category => category.items)
      .find(item => item.label === 'Streaming SSR')
    expect(link?.to).toBe(`/docs/${framework}/head/guides/core-concepts/streaming`)
  })
})

describe('getDocPath', () => {
  it('links shared docs through their framework-neutral canonical path', () => {
    expect(getDocPath('/head/api/composables/use-head', {
      _tag: 'shared',
      version: 'v3',
    })).toBe('/docs/head/api/composables/use-head')
  })

  it('retains the framework path for authored implementation docs', () => {
    expect(getDocPath('/head/guides/get-started/installation', {
      _tag: 'framework',
      framework: 'vue',
      version: 'v3',
    })).toBe('/docs/vue/head/guides/get-started/installation')
  })

  it('retains the v2 prefix without introducing a framework alias', () => {
    expect(getDocPath('/head/guides/get-started/overview', {
      _tag: 'shared',
      version: 'v2',
    })).toBe('/docs/v2/head/guides/get-started/overview')
  })

  it('links the homepage Devtools item to its current guide', () => {
    expect(getHomepageDocPath('devtools')).toBe('/docs/head/guides/build-plugins/devtools')
  })
})
