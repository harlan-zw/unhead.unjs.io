<script lang="ts" setup>
import type { CommentFeedbackSchemaOutput, ThumbsFeedbackResponse } from '~~/types/schemas'
import type { FormSubmitEvent } from '#ui/types'
import { useSessionStorage } from '@vueuse/core'
import { CommentFeedbackSchema } from '~~/types/schemas'

const { toolId, context } = defineProps<{
  toolId: string
  context?: Record<string, unknown>
}>()

const route = useRoute()
// Defer the persisted read so SSR and the first client render match during hydration.
const hidden = useSessionStorage(() => `tool-feedback-hidden:${toolId}`, false, { initOnMounted: true })

const thumbSubmissionStatus = ref<false | 'loading' | 'submitted'>(false)
const commentSubmissionStatus = ref<false | 'loading' | 'submitted'>(false)

const toast = useToast()
const thumbsResponse = ref<ThumbsFeedbackResponse>()
const otherUpCount = computed(() => Math.max(0, (thumbsResponse.value?.stats.up ?? 0) - 1))
const commentSectionRef = useTemplateRef<HTMLElement>('commentSection')

const state = reactive<Partial<CommentFeedbackSchemaOutput>>({
  comment: undefined,
})

function thumbsNextStep(val: ThumbsFeedbackResponse) {
  thumbSubmissionStatus.value = 'submitted'
  thumbsResponse.value = val
  if (val.thumbs === 'down') {
    nextTick(() => {
      commentSectionRef.value?.querySelector('textarea')?.focus()
    })
  }
}

function thumbs(vote: 'up' | 'down') {
  thumbSubmissionStatus.value = 'loading'
  $fetch<ThumbsFeedbackResponse>('/api/feedback-thumbs', {
    method: 'POST',
    body: {
      thumbs: vote,
      toolId,
      path: route.path,
      context,
    },
  })
    .then(thumbsNextStep)
    .catch((error: unknown) => {
      thumbSubmissionStatus.value = false
      toast.add({
        title: 'Feedback not sent',
        description: error instanceof Error
          ? error.message
          : 'Try again in a moment.',
        color: 'error',
      })
    })
}

async function onSubmit(event: FormSubmitEvent<CommentFeedbackSchemaOutput>) {
  commentSubmissionStatus.value = 'loading'
  try {
    await $fetch('/api/feedback', {
      method: 'POST',
      body: {
        ...event.data,
        toolId,
        path: route.path,
        context,
      },
    })
    commentSubmissionStatus.value = 'submitted'
    toast.add({ title: 'Feedback sent', description: 'Thanks for helping us improve this tool.', color: 'success' })
  }
  catch (error: unknown) {
    commentSubmissionStatus.value = false
    toast.add({
      title: 'Feedback not sent',
      description: error instanceof Error
        ? error.message
        : 'Try again in a moment.',
      color: 'error',
    })
  }
}
</script>

<template>
  <UCard v-if="!hidden" class="mt-6">
    <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
      <div class="min-w-0">
        <div class="text-sm font-medium text-highlighted">
          Was this tool helpful?
        </div>
        <p class="text-xs text-muted mt-0.5">
          Your feedback helps us improve
        </p>
      </div>

      <div class="col-span-2 row-start-2 flex flex-wrap items-center gap-3 sm:col-span-1 sm:col-start-2 sm:row-start-1">
        <template v-if="thumbSubmissionStatus === 'submitted'">
          <div v-if="thumbsResponse?.thumbs === 'up'" class="flex items-center gap-2 text-[var(--ui-text-success)]" role="status" aria-live="polite">
            <UIcon name="i-carbon-thumbs-up-filled" class="size-5" />
            <span class="text-sm">
              <template v-if="otherUpCount > 0">
                Thanks! {{ otherUpCount }} {{ otherUpCount > 1 ? 'others agree' : 'other agrees' }}
              </template>
              <template v-else>
                Thanks for the feedback
              </template>
            </span>
          </div>
          <div v-else class="flex items-center gap-2 text-muted" role="status" aria-live="polite">
            <UIcon name="i-carbon-thumbs-down-filled" class="size-5" />
            <span class="text-sm">Thanks for the feedback</span>
          </div>
        </template>
        <template v-else>
          <UButton
            type="button"
            class="min-h-11 cursor-pointer motion-reduce:transition-none sm:min-h-8"
            size="sm"
            color="neutral"
            variant="soft"
            :loading="thumbSubmissionStatus === 'loading'"
            @click="thumbs('up')"
          >
            <UIcon name="i-carbon-thumbs-up" class="size-4" />
            <span>Useful</span>
          </UButton>
          <UButton
            type="button"
            class="min-h-11 cursor-pointer motion-reduce:transition-none sm:min-h-8"
            size="sm"
            color="neutral"
            variant="soft"
            :loading="thumbSubmissionStatus === 'loading'"
            @click="thumbs('down')"
          >
            <UIcon name="i-carbon-thumbs-down" class="size-4" />
            <span>Needs work</span>
          </UButton>
        </template>
      </div>

      <UButton
        type="button"
        variant="ghost"
        color="neutral"
        size="xs"
        icon="i-carbon-close"
        aria-label="Dismiss feedback"
        class="col-start-2 row-start-1 min-h-11 min-w-11 sm:col-start-3 sm:min-h-0 sm:min-w-0"
        @click="hidden = true"
      />
    </div>

    <div
      v-if="thumbSubmissionStatus === 'submitted' && thumbsResponse?.thumbs === 'down' && commentSubmissionStatus !== 'submitted'"
      ref="commentSection"
      class="mt-4 pt-4 border-t border-default"
    >
      <UForm :schema="CommentFeedbackSchema" :state="state" class="space-y-3" :validate-on="['change']" @submit="onSubmit">
        <UFormField label="What could be better?" name="comment">
          <UTextarea v-model="state.comment" placeholder="Tell us how we can improve this tool…" class="w-full" :rows="2" />
        </UFormField>
        <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
          <UButton type="submit" size="xs" color="primary" :loading="commentSubmissionStatus === 'loading'" class="min-h-11 w-full sm:min-h-8 sm:w-auto">
            {{ commentSubmissionStatus === 'loading' ? 'Submitting…' : 'Submit feedback' }}
          </UButton>
          <UButton type="button" size="xs" variant="ghost" color="neutral" class="min-h-11 w-full sm:min-h-8 sm:w-auto" @click="commentSubmissionStatus = 'submitted'">
            Skip
          </UButton>
        </div>
      </UForm>
    </div>
  </UCard>
</template>
