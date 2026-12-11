<script setup lang="ts">
defineOptions({
  inheritAttrs: false,
})

const { verbose = false } = defineProps<{
  verbose?: boolean
}>()

const colorMode = useColorMode()
const isMounted = useMounted()

// Computed

const isDark = computed({
  get() {
    return colorMode.value === 'dark'
  },
  set() {
    colorMode.preference = colorMode.value === 'dark'
      ? 'light'
      : 'dark'
  },
})

const label = computed(() => {
  if (!isMounted.value)
    return 'Toggle color mode'
  return `Switch to ${isDark.value ? 'light' : 'dark'} mode`
})
</script>

<template>
  <UButton
    color="neutral"
    class="cursor-pointer"
    variant="ghost"
    v-bind="{
      ...$attrs,
    }"
    :aria-label="label"
    @click="isDark = !isDark"
  >
    <ClientOnly>
      <UIcon v-if="isDark" name="i-ph-moon-stars-duotone" class="w-5 h-5" />
      <UIcon v-else name="i-ph-sun-dim-duotone" class="w-5 h-5" />
      <span v-if="verbose">{{ isDark ? 'Light mode' : 'Dark mode' }}</span>
    </ClientOnly>
  </UButton>
</template>
