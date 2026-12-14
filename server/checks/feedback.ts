/// <reference types="@cloudflare/workers-types" />
import { defineCheck, pass, unavailable } from '@harlan-zw/nuxt-checkin/server'
import { resolveCloudflareBindings } from '@harlan-zw/nuxt-cloudflare/bindings'

interface FeedbackTotalsRow {
  up: number | null
  down: number | null
  comments: number | null
}

interface FeedbackCommentRow {
  path: string
  comment: string
  thumb: string | null
  created_at: number | null
}

const DAY_SECONDS = 24 * 60 * 60
const WEEK_SECONDS = 7 * DAY_SECONDS

export default defineCheck({
  id: 'unhead.feedback',
  async run({ event, collect, now }) {
    const db = (event
      ? resolveCloudflareBindings(event)
      : undefined)?.DB as D1Database | undefined
    if (typeof db?.prepare !== 'function')
      return unavailable('Feedback D1 binding is unavailable.')

    const nowSec = Math.floor(now.getTime() / 1000)
    const since24h = nowSec - DAY_SECONDS
    const since7d = nowSec - WEEK_SECONDS

    const evidence = await collect(db, 'cloudflare.d1-feedback-summary', async () => {
      const [totals24h, totals7d, recentComments] = await Promise.all([
        db.prepare(
          `SELECT
            SUM(CASE WHEN thumb = 'up' THEN 1 ELSE 0 END) AS up,
            SUM(CASE WHEN thumb = 'down' THEN 1 ELSE 0 END) AS down,
            SUM(CASE WHEN comment IS NOT NULL AND TRIM(comment) != '' THEN 1 ELSE 0 END) AS comments
          FROM feedback WHERE created_at >= ?1`,
        ).bind(since24h).first<FeedbackTotalsRow>(),
        db.prepare(
          `SELECT
            SUM(CASE WHEN thumb = 'up' THEN 1 ELSE 0 END) AS up,
            SUM(CASE WHEN thumb = 'down' THEN 1 ELSE 0 END) AS down,
            SUM(CASE WHEN comment IS NOT NULL AND TRIM(comment) != '' THEN 1 ELSE 0 END) AS comments
          FROM feedback WHERE created_at >= ?1`,
        ).bind(since7d).first<FeedbackTotalsRow>(),
        db.prepare(
          `SELECT path, comment, thumb, created_at
          FROM feedback
          WHERE created_at >= ?1 AND comment IS NOT NULL AND TRIM(comment) != ''
          ORDER BY created_at DESC
          LIMIT 20`,
        ).bind(since7d).all<FeedbackCommentRow>(),
      ])

      return {
        value: {
          last24h: {
            up: Number(totals24h?.up ?? 0),
            down: Number(totals24h?.down ?? 0),
            comments: Number(totals24h?.comments ?? 0),
          },
          last7d: {
            up: Number(totals7d?.up ?? 0),
            down: Number(totals7d?.down ?? 0),
            comments: Number(totals7d?.comments ?? 0),
          },
          recentComments: (recentComments?.results ?? []).map(row => ({
            path: row.path,
            comment: row.comment,
            thumb: row.thumb,
            createdAt: row.created_at
              ? new Date(row.created_at * 1000).toISOString()
              : null,
          })),
        },
        metrics: { requests: 3 },
      }
    })

    return pass(evidence)
  },
})
