<script setup lang="ts">
import type { ToolColor } from '../utils/tool-colors'

interface FAQ {
  question: string
  answer: string
}

defineProps<{
  faqs: FAQ[]
  color?: ToolColor
}>()
</script>

<template>
  <section class="mt-16">
    <div class="flex items-center gap-3 mb-6">
      <UIcon name="i-carbon-help" class="w-5 h-5 text-primary" />
      <h2 class="text-2xl font-semibold text-highlighted">
        Frequently Asked Questions
      </h2>
    </div>

    <div class="space-y-3">
      <details
        v-for="(faq, index) in faqs"
        :key="index"
        :open="index === 0"
        class="group rounded-xl border border-default bg-elevated/50 overflow-hidden transition-colors open:border-accented"
      >
        <summary class="flex items-center justify-between gap-4 p-5 cursor-pointer select-none transition-colors hover:bg-elevated">
          <h3 class="flex-1 font-medium text-highlighted leading-snug pr-2 text-base">
            {{ faq.question }}
          </h3>

          <span class="relative w-5 h-5 shrink-0 text-muted">
            <UIcon
              name="i-carbon-add"
              class="absolute inset-0 w-5 h-5 transition-all duration-200 group-open:rotate-45 group-open:opacity-0"
            />
            <UIcon
              name="i-carbon-subtract"
              class="absolute inset-0 w-5 h-5 transition-all duration-200 opacity-0 group-open:opacity-100"
            />
          </span>
        </summary>

        <div class="px-5 pb-5 pt-0">
          <p class="text-muted text-sm leading-relaxed">
            {{ faq.answer }}
          </p>
        </div>
      </details>
    </div>
  </section>
</template>
