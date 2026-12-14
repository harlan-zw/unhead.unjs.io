<script setup lang="ts">
import { useClipboard } from '@vueuse/core'

const { track, trackUse } = useToolTracking('schema-generator')

const codeOutputRef = ref<HTMLElement | null>(null)
useIntersectionObserver(codeOutputRef, ([{ isIntersecting }]) => {
  if (isIntersecting) {
    trackUse()
  }
}, { threshold: 0.5 })

useToolSeo({
  title: 'Schema.org Generator - Free Structured Data Markup Tool',
  description: 'Free Schema.org JSON-LD generator. Build LocalBusiness, Article, HowTo, FAQ, and Product structured data visually. Export as useSchemaOrg() or raw JSON-LD.',
})

const {
  state,
  schemaTypes,
  presets,
  currentSchemaConfig,
  hasAnyValue,
  generatedCode,
  codeLanguage,
  jsonLdPreview,
  reset,
  applyPreset,
  setSchemaType,
} = useSchemaOrgGenerator()

// Sync framework selector with code generator
const { selectedFramework } = useFrameworkSelector()
watch(selectedFramework, (fw) => {
  if (fw?.slug)
    state.framework = fw.slug as typeof state.framework
}, { immediate: true })

const { copy, copied } = useClipboard()

const showJsonPreview = ref(true)

const outputModes = [
  { label: 'useSchemaOrg', value: 'useSchemaOrg' as const },
  { label: 'JSON-LD', value: 'jsonld' as const },
]

const codeLang = computed(() => codeLanguage.value === 'json'
  ? 'json'
  : 'ts')

function handleTypeSelect(type: SchemaType) {
  setSchemaType(type)
}

const feedbackContext = computed(() => ({
  schemaType: state.schemaType,
  outputMode: state.outputMode,
  framework: state.framework,
  filledFields: Object.values(state.fields).filter(v => Boolean(String(v ?? '').trim())).length,
  hasAnyValue: Boolean(hasAnyValue.value),
}))
</script>

<template>
  <ToolPageLayout>
    <ToolHero
      title="Schema.org Generator"
      description="Build Schema.org JSON-LD and useSchemaOrg() markup from form fields. Enter your details below for articles, products, FAQs, and more."
    />

    <!-- Quick Start Presets -->
    <div
      class="mb-12 max-w-6xl"
    >
      <div class="flex items-center gap-4 mb-5">
        <span class="text-sm font-medium text-muted">Quick start</span>
        <div class="h-px flex-1 bg-[var(--ui-border)]" />
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-3">
        <button
          v-for="preset in presets"
          :key="preset.id"
          type="button"
          class="group relative overflow-hidden rounded-xl border border-default bg-[var(--ui-bg-elevated)]/50 p-3 sm:p-4 text-left transition-all duration-300 hover:border-primary/40 cursor-pointer"
          @click="() => { applyPreset(preset); track('preset', preset.id) }"
        >
          <div>
            <div class="flex items-center gap-2 sm:gap-3 mb-2">
              <div class="p-1.5 sm:p-2 rounded-lg bg-accented text-muted group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                <UIcon :name="preset.icon" class="size-3.5 sm:size-4" />
              </div>
            </div>
            <span class="text-xs sm:text-sm font-semibold text-highlighted group-hover:text-primary transition-colors">{{ preset.label }}</span>
            <p class="text-[10px] sm:text-xs text-dimmed mt-1 line-clamp-2">
              {{ preset.description }}
            </p>
          </div>
        </button>
      </div>
    </div>

    <!-- Main Content: Type Selector + Form + Preview -->
    <div
      class="max-w-6xl"
    >
      <!-- Schema Type Selector -->
      <div class="mb-8">
        <div class="flex items-center gap-2.5 mb-4">
          <UIcon name="i-carbon-data-structured" class="w-4 h-4 text-primary" />
          <h2 class="text-sm font-semibold text-default">
            Schema type
          </h2>
        </div>

        <!-- Mobile: horizontal scroll, Desktop: grid -->
        <div class="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 sm:overflow-visible sm:grid sm:grid-cols-3 md:grid-cols-5">
          <button
            v-for="schemaType in schemaTypes"
            :key="schemaType.type"
            type="button"
            :aria-pressed="state.schemaType === schemaType.type"
            class="group relative overflow-hidden rounded-xl border p-3 text-left transition-all duration-300 shrink-0 w-[140px] sm:w-auto cursor-pointer"
            :class="[
              state.schemaType === schemaType.type
                ? 'border-primary bg-primary/10 shadow-sm'
                : 'border-default bg-[var(--ui-bg-elevated)]/50 hover:border-primary/40',
            ]"
            @click="handleTypeSelect(schemaType.type)"
          >
            <div class="flex items-center gap-2.5">
              <div
                class="p-1.5 rounded-lg transition-colors shrink-0"
                :class="state.schemaType === schemaType.type ? 'bg-primary/15 text-primary' : 'bg-accented text-muted'"
              >
                <UIcon
                  :name="schemaType.icon"
                  class="size-4 transition-colors"
                />
              </div>
              <div class="min-w-0 flex-1">
                <p
                  class="text-sm font-medium truncate transition-colors"
                  :class="state.schemaType === schemaType.type ? 'text-primary' : 'text-highlighted'"
                >
                  {{ schemaType.label }}
                </p>
              </div>
            </div>
          </button>
        </div>
      </div>

      <!-- Form + JSON Preview Grid -->
      <div class="grid lg:grid-cols-2 gap-6 sm:gap-8">
        <!-- Left Column: Form Fields -->
        <div>
          <ToolInputGlow>
            <div class="flex items-center gap-3 mb-6">
              <UIcon :name="currentSchemaConfig.icon" class="w-5 h-5 text-primary" />
              <div>
                <h3 class="font-semibold text-highlighted">
                  {{ currentSchemaConfig.label }}
                </h3>
                <p class="text-xs text-dimmed">
                  {{ currentSchemaConfig.description }}
                </p>
              </div>
            </div>

            <div class="space-y-4 max-h-[400px] sm:max-h-[600px] overflow-y-auto pr-2 -mr-2">
              <template v-for="field in currentSchemaConfig.fields" :key="field.key">
                <UFormField :label="field.label" :help="field.help" :required="field.required">
                  <template v-if="field.type === 'textarea'">
                    <UTextarea
                      v-model="state.fields[field.key]"
                      :placeholder="field.placeholder"
                      :rows="2"
                      class="w-full"
                    />
                  </template>
                  <template v-else-if="field.type === 'select'">
                    <USelect
                      v-model="state.fields[field.key]"
                      :items="field.options || []"
                      value-key="value"
                      :placeholder="`Select ${field.label}`"
                      class="w-full"
                    />
                  </template>
                  <template v-else-if="field.type === 'datetime'">
                    <UInput
                      v-model="state.fields[field.key]"
                      type="datetime-local"
                      class="w-full"
                    />
                  </template>
                  <template v-else>
                    <UInput
                      v-model="state.fields[field.key]"
                      :placeholder="field.placeholder"
                      :type="field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text'"
                      class="w-full"
                    />
                  </template>
                </UFormField>
              </template>
            </div>
          </ToolInputGlow>
        </div>

        <!-- Right Column: JSON-LD Preview -->
        <div>
          <div class="relative group">
            <!-- Header - clickable on mobile to toggle -->
            <div class="flex items-center justify-between gap-3 mb-3 sm:mb-4 w-full">
              <button
                type="button"
                class="flex flex-1 items-center gap-2.5 text-left lg:cursor-default"
                aria-controls="schema-json-preview"
                :aria-expanded="showJsonPreview"
                @click="showJsonPreview = !showJsonPreview"
              >
                <UIcon name="i-carbon-code" class="w-4 h-4 text-muted" />
                <h3 class="text-sm font-semibold text-default">
                  JSON-LD preview
                </h3>
                <UIcon
                  name="i-carbon-chevron-down"
                  class="ml-auto w-4 h-4 text-muted transition-transform lg:hidden"
                  :class="{ 'rotate-180': showJsonPreview }"
                />
              </button>
              <div class="flex items-center gap-2">
                <ClientOnly>
                  <UButton
                    :icon="copied ? 'i-carbon-checkmark' : 'i-carbon-copy'"
                    :color="copied ? 'success' : 'neutral'"
                    variant="ghost"
                    size="xs"
                    :aria-label="copied ? 'JSON-LD copied' : 'Copy JSON-LD'"
                    @click.stop="() => { copy(jsonLdPreview); track('copy', 'jsonld') }"
                  />
                </ClientOnly>
              </div>
            </div>

            <!-- Preview card with structured data visualization -->
            <div
              id="schema-json-preview"
              class="bg-elevated rounded-xl border border-default overflow-hidden transition-all duration-300"
              :class="showJsonPreview ? 'opacity-100' : 'hidden lg:block opacity-100'"
            >
              <!-- Schema type badge -->
              <div class="flex items-center gap-2 px-4 py-2.5 border-b border-default">
                <span class="text-xs font-mono text-muted">@type</span>
                <span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
                  {{ state.schemaType }}
                </span>
              </div>

              <!-- JSON preview -->
              <div class="p-4 max-h-[300px] sm:max-h-[400px] overflow-auto">
                <div class="max-w-none [&_pre]:!my-0 [&_pre]:!rounded-lg [&_pre]:!text-xs">
                  <ToolCodeBlock :code="jsonLdPreview" lang="json" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Code Output -->
    <div
      v-if="hasAnyValue"
      ref="codeOutputRef"
      class="max-w-6xl mt-10"
    >
      <div class="relative bg-elevated rounded-2xl border border-default overflow-hidden">
        <!-- Terminal-style header -->
        <div class="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-default">
          <div class="flex items-center gap-2">
            <UIcon name="i-carbon-code" class="w-4 h-4 text-primary" />
            <span class="text-sm font-medium text-default">Generated code</span>
          </div>
          <ClientOnly>
            <UButton
              :icon="copied ? 'i-carbon-checkmark' : 'i-carbon-copy'"
              :color="copied ? 'success' : 'neutral'"
              :aria-label="copied ? 'Code copied' : 'Copy generated code'"
              variant="soft"
              size="xs"
              class="transition-all"
              @click="() => { copy(generatedCode); track('copy') }"
            >
              <span class="hidden sm:inline">{{ copied ? 'Copied!' : 'Copy' }}</span>
            </UButton>
          </ClientOnly>
        </div>

        <!-- Code content -->
        <div class="p-3 sm:p-5 space-y-4">
          <!-- Toolbar -->
          <div class="flex flex-wrap items-center gap-3">
            <FrameworkSelectorMinimal size="small" ignore-redirect />
            <div class="h-4 w-px bg-[var(--ui-border)] hidden sm:block" />
            <UTabs
              :model-value="state.outputMode"
              :items="outputModes"
              size="xs"
              color="neutral"
              variant="pill"
              :content="false"
              @update:model-value="state.outputMode = outputModes.find(mode => mode.value === $event)?.value ?? state.outputMode"
            />
          </div>
          <div class="max-w-none [&_pre]:!my-0 [&_pre]:!rounded-lg sm:[&_pre]:!rounded-xl">
            <ToolCodeBlock :code="generatedCode" :lang="codeLang" />
          </div>
        </div>
      </div>

      <div class="flex justify-end mt-4">
        <UButton variant="ghost" color="neutral" size="sm" icon="i-carbon-reset" @click="() => { reset(); track('reset') }">
          Reset All
        </UButton>
      </div>
    </div>

    <!-- Educational Content -->
    <div class="max-w-4xl space-y-10 sm:space-y-16 mt-16 sm:mt-24">
      <div class="h-px bg-[var(--ui-border)] my-16" />

      <section v-if="!hasAnyValue">
        <ToolSectionHeader title="What is Schema.org?" icon="i-carbon-data-structured" color="purple" />
        <p class="text-muted mb-6 sm:mb-8 text-base sm:text-lg leading-relaxed">
          Schema.org is a collaborative vocabulary for structured data that helps search engines understand your content. When implemented correctly, it can enable rich results in Google Search.
        </p>
        <div class="grid sm:grid-cols-2 gap-3 sm:gap-4">
          <div class="p-4 rounded-xl bg-[var(--ui-bg-elevated)]/50 border border-default">
            <div class="flex items-start gap-3">
              <div class="p-2 rounded-lg bg-primary/10 text-primary">
                <UIcon name="i-carbon-search" class="w-4 h-4" />
              </div>
              <div>
                <strong class="text-highlighted block mb-1">Rich Results</strong>
                <span class="text-sm text-muted">Enable enhanced search snippets with ratings, prices, and more</span>
              </div>
            </div>
          </div>
          <div class="p-4 rounded-xl bg-[var(--ui-bg-elevated)]/50 border border-default">
            <div class="flex items-start gap-3">
              <div class="p-2 rounded-lg bg-primary/10 text-primary">
                <UIcon name="i-carbon-analytics" class="w-4 h-4" />
              </div>
              <div>
                <strong class="text-highlighted block mb-1">Better CTR</strong>
                <span class="text-sm text-muted">Rich snippets can significantly improve click-through rates</span>
              </div>
            </div>
          </div>
          <div class="p-4 rounded-xl bg-[var(--ui-bg-elevated)]/50 border border-default">
            <div class="flex items-start gap-3">
              <div class="p-2 rounded-lg bg-primary/10 text-primary">
                <UIcon name="i-carbon-machine-learning" class="w-4 h-4" />
              </div>
              <div>
                <strong class="text-highlighted block mb-1">AI-Ready</strong>
                <span class="text-sm text-muted">Structured data helps AI systems understand your content</span>
              </div>
            </div>
          </div>
          <div class="p-4 rounded-xl bg-[var(--ui-bg-elevated)]/50 border border-default">
            <div class="flex items-start gap-3">
              <div class="p-2 rounded-lg bg-primary/10 text-primary">
                <UIcon name="i-carbon-checkmark-filled" class="w-4 h-4" />
              </div>
              <div>
                <strong class="text-highlighted block mb-1">Type-Safe</strong>
                <span class="text-sm text-muted">useSchemaOrg provides full TypeScript support</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section>
        <ToolSectionHeader title="Learn More" icon="i-carbon-book" color="blue" />
        <div class="flex flex-wrap gap-2 sm:gap-3">
          <NuxtLink to="/docs/typescript/schema-org/guides/get-started/overview" aria-label="Schema.org Guide">
            <UButton variant="soft" color="primary" trailing-icon="i-carbon-arrow-right" size="sm">
              Schema.org Guide
            </UButton>
          </NuxtLink>
          <NuxtLink to="/docs/schema-org/api/composables/use-schema-org" aria-label="useSchemaOrg API">
            <UButton variant="soft" color="neutral" trailing-icon="i-carbon-arrow-right" size="sm">
              useSchemaOrg API
            </UButton>
          </NuxtLink>
          <UButton
            variant="soft"
            color="neutral"
            trailing-icon="i-carbon-launch"
            size="sm"
            as="a"
            href="https://developers.google.com/search/docs/appearance/structured-data/search-gallery"
            target="_blank"
            rel="noopener"
          >
            Google Rich Results
          </UButton>
        </div>
      </section>

      <RelatedTools />

      <ToolFeedback tool-id="schema-generator" :context="feedbackContext" />
    </div>
  </ToolPageLayout>
</template>
