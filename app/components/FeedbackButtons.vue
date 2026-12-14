<script lang="ts" setup>
import type { CommentFeedbackSchemaOutput, ThumbsFeedbackResponse } from '~~/types/schemas'
import type { FormSubmitEvent } from '#ui/types'
import { CommentFeedbackSchema } from '~~/types/schemas'

const { editLink } = defineProps<{
  editLink?: string
}>()

interface SharedFeedbackState {
  thumbStatus: false | 'loading' | 'submitted'
  commentStatus: false | 'loading' | 'submitted'
  thumbsResponse?: ThumbsFeedbackResponse
}

const route = useRoute()
const feedbackStates = useState<Record<string, SharedFeedbackState>>('feedback-buttons', () => ({}))
const currentState = computed(() => feedbackStates.value[route.path])
const thumbSubmissionStatus = computed(() => currentState.value?.thumbStatus ?? false)
const commentSubmissionStatus = computed(() => currentState.value?.commentStatus ?? false)
const thumbsResponse = computed(() => currentState.value?.thumbsResponse)
const otherUpCount = computed(() => Math.max(0, (thumbsResponse.value?.stats.up ?? 0) - 1))

const toast = useToast()
const commentFormRef = useTemplateRef<HTMLElement>('commentForm')

const state = reactive<Partial<CommentFeedbackSchemaOutput>>({
  comment: undefined,
})

watch(() => route.path, () => {
  state.comment = undefined
})

function updateFeedbackState(path: string, patch: Partial<SharedFeedbackState>) {
  const prev = feedbackStates.value[path] ?? {
    thumbStatus: false,
    commentStatus: false,
    thumbsResponse: undefined,
  }
  feedbackStates.value[path] = {
    ...prev,
    ...patch,
  }
}

function thumbsNextStep(path: string, val: ThumbsFeedbackResponse) {
  updateFeedbackState(path, { thumbStatus: 'submitted', thumbsResponse: val })
  if (val.thumbs === 'down') {
    nextTick(() => {
      commentFormRef.value?.querySelector('textarea')?.focus()
    })
  }
}

function thumbs(vote: 'up' | 'down') {
  const path = route.path
  updateFeedbackState(path, { thumbStatus: 'loading' })
  $fetch<ThumbsFeedbackResponse>('/api/feedback-thumbs', {
    method: 'POST',
    body: { thumbs: vote, path },
  })
    .then(val => thumbsNextStep(path, val))
    .catch((error: unknown) => {
      updateFeedbackState(path, { thumbStatus: false })
      toast.add({
        title: 'Error',
        description: error instanceof Error
          ? error.message
          : 'Could not submit feedback',
        color: 'error',
      })
    })
}

async function onSubmit(event: FormSubmitEvent<CommentFeedbackSchemaOutput>) {
  const path = route.path
  updateFeedbackState(path, { commentStatus: 'loading' })
  try {
    await $fetch('/api/feedback', {
      method: 'POST',
      body: { ...event.data, path },
    })
    updateFeedbackState(path, { commentStatus: 'submitted' })
    toast.add({ title: 'Success', description: 'Your feedback has been submitted, thanks!', color: 'success' })
  }
  catch (error: unknown) {
    updateFeedbackState(path, { commentStatus: false })
    toast.add({
      title: 'Error',
      description: error instanceof Error
        ? error.message
        : 'Could not submit feedback',
      color: 'error',
    })
  }
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
      <span class="text-sm font-medium text-muted">Was this page helpful?</span>
      <div
        v-if="thumbSubmissionStatus === 'submitted' && thumbsResponse"
        class="flex items-center gap-2 text-sm text-toned"
        role="status"
        aria-live="polite"
      >
        <UIcon :name="thumbsResponse.thumbs === 'up' ? 'i-carbon-thumbs-up' : 'i-carbon-thumbs-down'" class="size-4 text-primary" />
        <span>Thanks for the feedback!</span>
        <span
          v-if="thumbsResponse.thumbs === 'up' && otherUpCount > 0"
          class="text-dimmed"
        >{{ otherUpCount }} {{ otherUpCount > 1 ? 'others agree' : 'other agrees' }}</span>
      </div>
      <div
        v-else
        class="flex items-center gap-2"
        :class="thumbSubmissionStatus === 'loading' && 'pointer-events-none opacity-50'"
      >
        <button
          type="button"
          :disabled="thumbSubmissionStatus === 'loading'"
          class="group flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-default px-3.5 text-sm font-medium text-toned transition-[color,background-color,border-color,scale] duration-150 ease-out hover:border-success/40 hover:bg-success/10 hover:text-success motion-safe:active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9 sm:px-3"
          @click="thumbs('up')"
        >
          <UIcon name="i-carbon-thumbs-up" class="size-4 shrink-0 transition-transform duration-150 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-px motion-reduce:transition-none" />
          Yes
        </button>
        <button
          type="button"
          :disabled="thumbSubmissionStatus === 'loading'"
          class="group flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-default px-3.5 text-sm font-medium text-toned transition-[color,background-color,border-color,scale] duration-150 ease-out hover:border-error/40 hover:bg-error/10 hover:text-error motion-safe:active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9 sm:px-3"
          @click="thumbs('down')"
        >
          <UIcon name="i-carbon-thumbs-down" class="size-4 shrink-0 transition-transform duration-150 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-y-px motion-reduce:transition-none" />
          No
        </button>
      </div>
    </div>
    <div
      v-if="thumbSubmissionStatus === 'submitted' && commentSubmissionStatus !== 'submitted'"
      ref="commentForm"
      class="mt-6"
    >
      <UCard>
        <template #header>
          <div class="flex items-center justify-between">
            Anything we could improve?
            <div>
              <UButton
                type="button"
                aria-label="Dismiss feedback form"
                variant="ghost"
                color="neutral"
                size="xs"
                @click="updateFeedbackState(route.path, { commentStatus: 'submitted' })"
              >
                <UIcon name="i-carbon-close" class="size-4" aria-hidden="true" />
              </UButton>
            </div>
          </div>
        </template>
        <div class="mb-3 text-sm text-muted">
          Help us improve this page.
          <template v-if="editLink">
            You can <NuxtLink :to="editLink" target="_blank" class="underline">
              edit this page
            </NuxtLink> on GitHub or provide anonymous feedback below.
          </template>
          <template v-else>
            Provide anonymous feedback below.
          </template>
        </div>
        <UForm :schema="CommentFeedbackSchema" :state="state" class="space-y-4" :validate-on="['change']" @submit="onSubmit">
          <UFormField label="Comments" name="comment" class="mb-3">
            <UTextarea v-model="state.comment" class="w-full" />
          </UFormField>
          <UButton type="submit" size="sm" color="secondary" :loading="commentSubmissionStatus === 'loading'">
            {{ commentSubmissionStatus === 'loading' ? 'Submitting…' : 'Submit' }}
          </UButton>
        </UForm>
      </UCard>
    </div>
  </div>
</template>
