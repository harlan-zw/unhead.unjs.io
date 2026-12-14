<script lang="ts" setup>
import type { CommentFeedbackSchemaOutput, FeedbackReason, ThumbsFeedbackResponse } from '~~/types/schemas'
import type { FormSubmitEvent } from '#ui/types'
import { CommentFeedbackSchema, DOC_FEEDBACK_REASONS } from '~~/types/schemas'

const { editLink } = defineProps<{
  editLink?: string
}>()

interface SharedFeedbackState {
  thumbStatus: false | 'loading' | 'submitted'
  commentStatus: false | 'loading' | 'submitted'
  reasonStatus: false | 'saving' | 'saved'
  selectedReason?: FeedbackReason
  thumbsResponse?: ThumbsFeedbackResponse
}

const route = useRoute()
const feedbackStates = useState<Record<string, SharedFeedbackState>>('feedback-buttons', () => ({}))
const currentState = computed(() => feedbackStates.value[route.path])
const thumbSubmissionStatus = computed(() => currentState.value?.thumbStatus ?? false)
const commentSubmissionStatus = computed(() => currentState.value?.commentStatus ?? false)
const reasonStatus = computed(() => currentState.value?.reasonStatus ?? false)
const selectedReason = computed(() => currentState.value?.selectedReason)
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
    reasonStatus: false,
    selectedReason: undefined,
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
          : 'Could not submit feedback. Try again.',
        color: 'error',
      })
    })
}

async function selectReason(reason: FeedbackReason) {
  const path = route.path
  const previousReason = selectedReason.value
  const previousStatus = reasonStatus.value
  if (previousReason === reason && previousStatus === 'saved')
    return

  updateFeedbackState(path, { selectedReason: reason, reasonStatus: 'saving' })
  const feedbackId = thumbsResponse.value?.feedbackId
  if (!feedbackId) {
    updateFeedbackState(path, { reasonStatus: 'saved' })
    return
  }

  try {
    const val = await $fetch<ThumbsFeedbackResponse>('/api/feedback-thumbs', {
      method: 'POST',
      body: {
        thumbs: 'down',
        path,
        feedbackId,
        reason,
      },
    })
    updateFeedbackState(path, { thumbsResponse: val, reasonStatus: 'saved' })
  }
  catch (error: unknown) {
    updateFeedbackState(path, { selectedReason: previousReason, reasonStatus: previousStatus })
    toast.add({
      title: 'Reason not saved',
      description: error instanceof Error
        ? error.message
        : 'Could not save reason. Try again.',
      color: 'error',
    })
  }
}

async function onSubmit(event: FormSubmitEvent<CommentFeedbackSchemaOutput>) {
  const path = route.path
  updateFeedbackState(path, { commentStatus: 'loading' })
  try {
    await $fetch('/api/feedback', {
      method: 'POST',
      body: {
        ...event.data,
        path,
        ...(selectedReason.value
          ? { reason: selectedReason.value }
          : {}),
      },
    })
    updateFeedbackState(path, { commentStatus: 'submitted' })
    toast.add({ title: 'Feedback sent', description: 'Thanks for helping improve these docs.', color: 'success' })
  }
  catch (error: unknown) {
    updateFeedbackState(path, { commentStatus: false })
    toast.add({
      title: 'Feedback not sent',
      description: error instanceof Error
        ? error.message
        : 'Could not submit feedback. Try again.',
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
        <div v-if="thumbsResponse?.thumbs === 'down'" class="mb-4">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-muted">What went wrong?</span>
            <span
              v-if="reasonStatus === 'saved'"
              role="status"
              aria-live="polite"
              class="text-xs text-primary"
            >Saved</span>
          </div>
          <div role="group" aria-label="What went wrong?" class="flex flex-wrap gap-2">
            <button
              v-for="item in DOC_FEEDBACK_REASONS"
              :key="item.value"
              type="button"
              :aria-pressed="selectedReason === item.value"
              :disabled="reasonStatus === 'saving'"
              class="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium transition-[color,background-color,border-color,scale] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-safe:active:scale-[0.97] motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-60 sm:min-h-9 sm:px-3"
              :class="selectedReason === item.value
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-default bg-default text-toned hover:border-primary/40 hover:bg-elevated hover:text-highlighted'"
              @click="selectReason(item.value)"
            >
              <UIcon
                v-if="selectedReason === item.value"
                name="i-carbon-checkmark"
                class="size-3.5 shrink-0"
                aria-hidden="true"
              />
              {{ item.label }}
            </button>
          </div>
        </div>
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
