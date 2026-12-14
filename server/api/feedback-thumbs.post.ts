import type { ThumbsFeedbackResponse } from '~~/types/schemas'
import { sql } from 'drizzle-orm'
import { createError, defineEventHandler, getHeader, readValidatedBody } from 'h3'
import { ThumbsFeedbackSchema } from '~~/types/schemas'
import { feedback } from '../database/schema'
import { getOrCreateAnalyticsSession } from '../utils/analytics'
import { getDB } from '../utils/db'
import { resolveFeedbackPath } from '../utils/feedback-forward'
import { checkFreeToolRateLimit } from '../utils/rate-limit'

export default defineEventHandler(async (e): Promise<ThumbsFeedbackResponse> => {
  await checkFreeToolRateLimit(e)
  const body = await readValidatedBody(e, ThumbsFeedbackSchema.safeParse)
  if (!body.success) {
    throw createError({ statusCode: 400, message: 'Invalid input' })
  }

  const { thumbs, path: bodyPath, toolId, context } = body.data
  const resolved = resolveFeedbackPath({
    path: bodyPath,
    toolId,
    referer: getHeader(e, 'Referer'),
  })
  const sessionId = getOrCreateAnalyticsSession(e)

  const db = getDB(e)
  await db.insert(feedback).values({
    path: resolved.storagePath,
    thumb: thumbs,
    metadata: context,
    sessionId,
  })

  const stats = await db
    .select({
      up: sql<number>`sum(case when thumb = 'up' then 1 else 0 end)`,
      down: sql<number>`sum(case when thumb = 'down' then 1 else 0 end)`,
    })
    .from(feedback)
    .where(sql`path = ${resolved.storagePath} and thumb is not null`)
    .get()

  return {
    thumbs,
    stats: { up: stats?.up || 0, down: stats?.down || 0 },
  }
})
