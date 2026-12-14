import { z } from 'zod'

export const ToolIdSchema = z.enum([
  'meta-tag-generator',
  'schema-generator',
  'og-image-generator',
  'capo-analyzer',
])

export const TOOL_FEEDBACK_REASONS = [
  { value: 'wrong-result', label: 'Wrong result' },
  { value: 'too-slow', label: 'Too slow' },
  { value: 'failed-to-load', label: 'Failed to load' },
  { value: 'missing-feature', label: 'Missing feature' },
] as const

export const DOC_FEEDBACK_REASONS = [
  { value: 'hard-to-install', label: 'Hard to install' },
  { value: 'outdated', label: 'Outdated' },
  { value: 'missing-example', label: 'Missing example' },
  { value: 'unclear', label: 'Unclear' },
] as const

export const FeedbackReasonSchema = z.enum([
  'wrong-result',
  'too-slow',
  'failed-to-load',
  'missing-feature',
  'hard-to-install',
  'outdated',
  'missing-example',
  'unclear',
])

export type FeedbackReason = z.output<typeof FeedbackReasonSchema>

export const FeedbackIdSchema = z.string().uuid()

export const FeedbackContextSchema = z.record(
  z.string().max(64),
  z.union([
    z.string().max(500),
    z.number().finite(),
    z.boolean(),
    z.null(),
  ]),
).refine(context => Object.keys(context).length <= 20, 'Too many context fields')

export interface ThumbsFeedbackResponse {
  feedbackId?: string
  thumbs: 'up' | 'down'
  stats: {
    up: number
    down: number
  }
}

export const FeedbackPathSchema = z.string().trim().max(500).regex(/^\/(?!\/)/, 'Invalid path')

export const ThumbsFeedbackSchema = z.object({
  thumbs: z.enum(['up', 'down']),
  path: FeedbackPathSchema.optional(),
  toolId: ToolIdSchema.optional(),
  feedbackId: FeedbackIdSchema.optional(),
  reason: FeedbackReasonSchema.optional(),
  context: FeedbackContextSchema.optional(),
})

export const CommentFeedbackSchema = z.object({
  comment: z.string().trim().min(3, 'Must be at least 3 characters').max(2000, 'Must be at most 2000 characters'),
  reason: FeedbackReasonSchema.optional(),
})

export type CommentFeedbackSchemaOutput = z.output<typeof CommentFeedbackSchema>
