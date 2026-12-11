<script setup lang="ts">
definePageMeta({
  layout: 'main',
  breadcrumb: {
    icon: 'i-heroicons-wrench-screwdriver',
    ariaLabel: 'Tools',
  },
})

useSeoMeta({
  title: 'Free Head Management & SEO Tools',
  description: 'Free meta tag generator, schema.org builder, OG image creator, and head tag analyzer. Generate production-ready code with live previews.',
})

defineOgImage('Unhead', {
  title: 'Free Head & SEO Tools',
  description: 'Meta tags, Schema.org, OG images, and more',
})

const tools = [
  {
    title: 'Meta Tag Generator',
    description: 'Generate useSeoMeta() code with live Google SERP preview and social card previews for Twitter, Facebook, LinkedIn, and more.',
    icon: 'i-carbon-code',
    to: '/tools/meta-tag-generator',
    tags: ['SEO', 'Meta Tags', 'SERP Preview'],
  },
  {
    title: 'OG Image Generator',
    description: 'Design and generate beautiful Open Graph images for social sharing. Preview how your content looks across platforms.',
    icon: 'i-carbon-image',
    to: '/tools/og-image-generator',
    tags: ['Social', 'Open Graph', 'Images'],
  },
  {
    title: 'Schema.org Generator',
    description: 'Build structured data for articles, products, FAQs, and more. Generate JSON-LD with useSchemaOrg() code output.',
    icon: 'i-carbon-data-structured',
    to: '/tools/schema-generator',
    tags: ['Schema.org', 'JSON-LD', 'Rich Results'],
  },
  {
    title: 'Capo.js Head Analyzer',
    description: 'Analyze your HTML head tag order for optimal page load performance. Paste HTML or fetch from a URL.',
    icon: 'i-carbon-chart-evaluation',
    to: '/tools/capo-analyzer',
    tags: ['Performance', 'Head Order', 'Capo.js'],
  },
]
</script>

<template>
  <div class="min-h-screen">
    <section class="relative pt-12 pb-8 lg:pt-16 lg:pb-12">
      <div class="max-w-4xl mx-auto px-6 text-center">
        <h1 class="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight leading-[1.1] text-highlighted mb-4">
          Head & SEO
          <span class="text-[var(--ui-text-primary)]">Tools</span>
        </h1>
        <p class="text-lg text-muted max-w-2xl mx-auto">
          Free interactive tools to generate, test, and optimize your document head.
        </p>
      </div>
    </section>

    <section class="px-4 sm:px-6 lg:px-8 pb-16">
      <div class="max-w-4xl mx-auto">
        <div class="grid gap-6">
          <NuxtLink
            v-for="tool in tools"
            :key="tool.to"
            :to="tool.to"
            class="group relative p-6 rounded-2xl bg-default border border-default transition-all hover:border-primary/40 hover:shadow-lg"
          >
            <div class="flex items-start gap-4">
              <div class="p-3 rounded-xl bg-accented text-default group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                <UIcon :name="tool.icon" class="w-6 h-6" />
              </div>
              <div class="flex-1">
                <h2 class="text-xl font-semibold text-highlighted mb-2 transition-colors group-hover:text-primary">
                  {{ tool.title }}
                </h2>
                <p class="text-muted mb-3">
                  {{ tool.description }}
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="tag in tool.tags"
                    :key="tag"
                    class="px-2 py-0.5 text-xs font-medium rounded-full bg-accented text-muted"
                  >
                    {{ tag }}
                  </span>
                </div>
              </div>
              <UIcon
                name="i-heroicons-arrow-right"
                class="w-5 h-5 text-dimmed group-hover:translate-x-1 group-hover:text-primary transition-all"
              />
            </div>
          </NuxtLink>
        </div>
      </div>
    </section>
  </div>
</template>
