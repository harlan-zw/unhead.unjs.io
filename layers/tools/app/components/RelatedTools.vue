<script setup lang="ts">
const route = useRoute()

const tools = [
  {
    id: 'meta-tag-generator',
    title: 'Meta Tag Generator',
    description: 'Generate useSeoMeta() code with live SERP and social card preview.',
    icon: 'i-carbon-code',
    to: '/tools/meta-tag-generator',
  },
  {
    id: 'og-image-generator',
    title: 'OG Image Generator',
    description: 'Design and generate Open Graph images for your website.',
    icon: 'i-carbon-image',
    to: '/tools/og-image-generator',
  },
  {
    id: 'schema-generator',
    title: 'Schema.org Generator',
    description: 'Build structured data for articles, products, and more.',
    icon: 'i-carbon-data-structured',
    to: '/tools/schema-generator',
  },
  {
    id: 'capo-analyzer',
    title: 'Capo.js Head Analyzer',
    description: 'Analyze your HTML head tag order for optimal page load performance.',
    icon: 'i-carbon-chart-evaluation',
    to: '/tools/capo-analyzer',
  },
]

const filteredTools = computed(() => {
  return tools.filter(t => t.to !== route.path)
})
</script>

<template>
  <div class="mt-24 sm:mt-32">
    <div class="flex items-center gap-4 mb-8">
      <h2 class="text-sm font-semibold text-muted whitespace-nowrap">
        More tools
      </h2>
      <div class="h-px flex-1 bg-[var(--ui-border)]" />
    </div>

    <div class="grid md:grid-cols-2 gap-4">
      <NuxtLink
        v-for="tool in filteredTools"
        :key="tool.id"
        :to="tool.to"
        class="group p-5 rounded-2xl border border-default bg-default transition-all duration-200 hover:border-primary/40 hover:shadow-md"
      >
        <div class="flex items-start gap-4">
          <div class="p-3 rounded-xl bg-accented text-default group-hover:bg-primary/10 group-hover:text-primary transition-colors">
            <UIcon :name="tool.icon" class="w-6 h-6" />
          </div>
          <div>
            <h3 class="font-bold text-highlighted group-hover:text-primary transition-colors mb-1">
              {{ tool.title }}
            </h3>
            <p class="text-sm text-muted leading-relaxed">
              {{ tool.description }}
            </p>
          </div>
        </div>
      </NuxtLink>
    </div>
  </div>
</template>
