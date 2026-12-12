<script setup lang="ts">
import type { ToolColor } from '../utils/tool-colors'

defineProps<{
  title: string
  icon: string
  color?: ToolColor
}>()
</script>

<template>
  <div class="flex items-center gap-3 mb-6">
    <UIcon :name="icon" class="w-5 h-5 text-primary" />
    <h2 class="text-xl font-semibold text-highlighted">
      {{ title }}
    </h2>
  </div>
</template>
