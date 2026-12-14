import type { ThumbsFeedbackResponse } from '~~/types/schemas'
import { eq, sql } from 'drizzle-orm'
import { createError, defineEventHandler, getHeader, readValidatedBody } from 'h3'
import { ThumbsFeedbackSchema } from '~~/types/schemas'
import { feedback } from '../database/schema'
import { getOrCreateAnalyticsSession } from '../utils/analytics'
import { getDB } from '../utils/db'
import { resolveFeedbackPath } from '../utils/feedback-forward'
import { checkFreeToolRateLimit } from '../utils/rate-limit'

const REASON_UPDATE_WINDOW_MS = 30 * 60 * 1000

export default defineEventHandler(async (e): Promise<ThumbsFeedbackResponse> => {
  await checkFreeToolRateLimit(e)
  const body = await readValidatedBody(e, ThumbsFeedbackSchema.safeParse)
  if (!body.success) {
    throw createError({ statusCode: 400, message: 'Invalid input' })
  }

  const { thumbs, path: bodyPath, toolId, feedbackId, reason, context } = body.data
  const resolved = resolveFeedbackPath({
    path: bodyPath,
    toolId,
    referer: getHeader(e, 'Referer'),
  })
  const sessionId = getOrCreateAnalyticsSession(e)
  const db = getDB(e)

  let responseFeedbackId: string | undefined

  if (feedbackId && reason) {
    if (thumbs === 'down') {
      const existing = await db
        .select({
          id: feedback.id,
          path: feedback.path,
          thumb: feedback.thumb,
          metadata: feedback.metadata,
          createdAt: feedback.createdAt,
        })
        .from(feedback)
        .where(eq(feedback.id, feedbackId))
        .get()

      const matchesPath = existing?.path === resolved.storagePath || existing?.path === resolved.legacyPath
      const isRecent = !existing?.createdAt || Date.now() - existing.createdAt.getTime() <= REASON_UPDATE_WINDOW_MS

      if (existing && existing.thumb === 'down' && matchesPath && isRecent) {
        const nextMetadata = context
          ? { ...context, reason }
          : { ...existing.metadata, reason }
        await db
          .update(feedback)
          .set({ metadata: nextMetadata })
          .where(eq(feedback.id, existing.id))
        responseFeedbackId = existing.id
      }
    }
  }
  else {
    const id = crypto.randomUUID()
    const metadata = reason
      ? { ...context, reason }
      : context
    await db.insert(feedback).values({
      id,
      path: resolved.storagePath,
      thumb: thumbs,
      metadata,
      sessionId,
    })
    responseFeedbackId = id
  }

  const stats = await db
    .select({
      up: sql<number>`sum(case when thumb = 'up' then 1 else 0 end)`,
      down: sql<number>`sum(case when thumb = 'down' then 1 else 0 end)`,
    })
    .from(feedback)
    .where(sql`(path = ${resolved.storagePath} or path = ${resolved.legacyPath}) and thumb is not null`)
    .get()

  return {
    ...(responseFeedbackId
      ? { feedbackId: responseFeedbackId }
      : {}),
    thumbs,
    stats: { up: stats?.up || 0, down: stats?.down || 0 },
  }
})
