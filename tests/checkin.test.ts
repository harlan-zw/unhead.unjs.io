import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'
import { runChecks } from '@harlan-zw/nuxt-checkin/server'
import { expect, it } from 'vitest'
import aiReady from '../server/checks/ai-ready'
import docsV2 from '../server/checks/docs-v2'
import docsV3 from '../server/checks/docs-v3'
import feedbackCheck from '../server/checks/feedback'

it('reports an empty documentation collection as a failure', async () => {
  const report = await runChecks([docsV3], {
    event: {
      readContent: async () => null,
    },
  })
  expect(report.severity).toBe('fail')
  expect(report.coverage).toBe('complete')
})

it('retains documentation failure alongside unavailable database evidence', async () => {
  const report = await runChecks([docsV3, aiReady], {
    event: {
      readContent: async () => null,
    },
  })
  expect(report.severity).toBe('fail')
  expect(report.coverage).toBe('incomplete')
})

it('reads both supported documentation versions', async () => {
  const reads: string[] = []
  const report = await runChecks([docsV3, docsV2], {
    event: {
      readContent: async (collection) => {
        reads.push(collection)
        return { path: '/docs/example' }
      },
    },
  })
  expect(report.severity).toBe('pass')
  expect(reads).toEqual(['docsUnhead', 'docsUnheadV2'])
})

it('summarizes 24h and 7d feedback totals and recent comments from D1', async () => {
  const now = new Date('2026-12-14T12:00:00Z')
  const nowSec = Math.floor(now.getTime() / 1000)
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`CREATE TABLE feedback (
    id TEXT PRIMARY KEY, path TEXT NOT NULL, thumb TEXT, comment TEXT,
    metadata TEXT, user_id TEXT, session_id TEXT, created_at INTEGER
  )`)
  sqlite.prepare(`INSERT INTO feedback (id, path, thumb, comment, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    '1',
    'docs/head',
    'up',
    null,
    nowSec - 3600,
  )
  sqlite.prepare(`INSERT INTO feedback (id, path, thumb, comment, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    '2',
    '/tools/schema-generator',
    'down',
    'Needs clearer required field hints.',
    nowSec - 1800,
  )
  sqlite.prepare(`INSERT INTO feedback (id, path, thumb, comment, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    '3',
    'docs/vue',
    'up',
    'Older comment within 7 days.',
    nowSec - 3 * 24 * 60 * 60,
  )
  sqlite.prepare(`INSERT INTO feedback (id, path, thumb, comment, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    '4',
    'docs/old',
    'down',
    'Outside 7 day window.',
    nowSec - 10 * 24 * 60 * 60,
  )

  const db = {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql)
      return {
        bind(...values: SQLInputValue[]) {
          return {
            async first() {
              return statement.get(...values) ?? null
            },
            async all() {
              return {
                results: statement.all(...values),
              }
            },
          }
        },
      }
    },
  }

  try {
    const report = await runChecks([feedbackCheck], {
      now,
      event: {
        context: {
          cloudflare: {
            env: { DB: db },
          },
        },
      },
    })
    expect(report.severity).toBe('pass')
    const entry = report.results[0]
    expect(entry?.id).toBe('unhead.feedback')
    expect(entry?.result._tag).toBe('Pass')
    if (entry?.result._tag === 'Pass') {
      expect(entry.result.evidence).toEqual({
        last24h: { up: 1, down: 1, comments: 1 },
        last7d: { up: 2, down: 1, comments: 2 },
        recentComments: [
          {
            path: '/tools/schema-generator',
            comment: 'Needs clearer required field hints.',
            thumb: 'down',
            createdAt: new Date((nowSec - 1800) * 1000).toISOString(),
          },
          {
            path: 'docs/vue',
            comment: 'Older comment within 7 days.',
            thumb: 'up',
            createdAt: new Date((nowSec - 3 * 24 * 60 * 60) * 1000).toISOString(),
          },
        ],
      })
    }
  }
  finally {
    sqlite.close()
  }
})

it('marks feedback check unavailable when D1 binding is missing', async () => {
  const report = await runChecks([feedbackCheck], { event: {} })
  expect(report.coverage).toBe('incomplete')
  expect(report.results[0]?.result._tag).toBe('Unavailable')
})
