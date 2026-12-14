import { createWideEvent } from '@harlan-zw/nuxt-wide-events/standalone'
import { createError, defineEventHandler, getHeader, readValidatedBody } from 'h3'
import { useRuntimeConfig } from 'nuxt/server'
import { CommentFeedbackSchema, FeedbackContextSchema, FeedbackPathSchema, ToolIdSchema } from '~~/types/schemas'
import { feedback } from '../database/schema'
import { getOrCreateAnalyticsSession } from '../utils/analytics'
import { getDB } from '../utils/db'
import { forwardFeedbackAlert, isQualityComment, resolveFeedbackPath } from '../utils/feedback-forward'
import { checkFreeToolRateLimit } from '../utils/rate-limit'

const BodySchema = CommentFeedbackSchema.extend({
  path: FeedbackPathSchema.optional(),
  toolId: ToolIdSchema.optional(),
  context: FeedbackContextSchema.optional(),
})

export default defineEventHandler(async (e) => {
  await checkFreeToolRateLimit(e)
  const body = await readValidatedBody(e, BodySchema.safeParse)
  if (!body.success) {
    throw createError({ statusCode: 400, message: 'Invalid input' })
  }

  const { comment, path: bodyPath, toolId, reason, context } = body.data
  const resolved = resolveFeedbackPath({
    path: bodyPath,
    toolId,
    referer: getHeader(e, 'Referer'),
  })
  const sessionId = getOrCreateAnalyticsSession(e)
  const metadata = reason
    ? { ...context, reason }
    : context

  const db = getDB(e)
  await db.insert(feedback).values({
    path: resolved.storagePath,
    comment,
    metadata,
    sessionId,
  })

  if (!import.meta.dev) {
    const forwardUrl = (useRuntimeConfig().feedbackForwardUrl as string | undefined)?.trim()
    if (forwardUrl && isQualityComment(comment)) {
      const forwardPromise = forwardFeedbackAlert({
        url: forwardUrl,
        comment,
        path: resolved.canonicalPath,
        toolId,
        reason,
        context,
      }).then((result) => {
        if (result._tag === 'err') {
          const failure = createWideEvent({
            'feedback.forwardFailed': true,
            'feedback.forwardStatus': result.reason === 'upstream'
              ? result.status
              : 0,
          })
          failure.setLevel('warn')
          failure.emit()
        }
      }).catch(() => {
        const failure = createWideEvent({
          'feedback.forwardFailed': true,
        })
        failure.setLevel('warn')
        failure.emit()
      })

      if (typeof e.waitUntil === 'function')
        e.waitUntil(forwardPromise)
      else
        void forwardPromise
    }
  }

  return { ok: true }
})
