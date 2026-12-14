import { describe, expect, it, vi } from 'vitest'
import {
  forwardFeedbackAlert,
  isQualityComment,
  resolveFeedbackPath,
} from '../server/utils/feedback-forward'
import { FeedbackPathSchema, ThumbsFeedbackSchema } from '../types/schemas'

describe('isQualityComment', () => {
  it.each([
    [undefined, false],
    [null, false],
    ['', false],
    ['   ', false],
    ['yo', false],
    ['terst', false],
    ['123456789', false],
    ['ssssssssss', false],
    ['aaaaaaaaaaaa', false],
    ['singleword12345', false],
    ['a b c d e', false],
    ['links are broken', true],
    ['needs more vue examples', true],
    ['singlewordlongenough20', true],
  ])('classifies %j as %s', (comment, expected) => {
    expect(isQualityComment(comment)).toBe(expected)
  })
})

describe('resolveFeedbackPath', () => {
  it('prefers explicit path over referer when privacy browsers strip referer', () => {
    expect(resolveFeedbackPath({ path: '/docs/vue/head/guides/core-concepts/titles' })).toEqual({
      storagePath: 'docs/vue/head/guides/core-concepts/titles',
      canonicalPath: '/docs/vue/head/guides/core-concepts/titles',
    })
  })

  it('preserves leading slash for tool paths', () => {
    expect(resolveFeedbackPath({ path: '/tools/schema-generator', toolId: 'schema-generator' })).toEqual({
      storagePath: '/tools/schema-generator',
      canonicalPath: '/tools/schema-generator',
    })
  })

  it('falls back to toolId when path is omitted', () => {
    expect(resolveFeedbackPath({ toolId: 'capo-analyzer' })).toEqual({
      storagePath: '/tools/capo-analyzer',
      canonicalPath: '/tools/capo-analyzer',
    })
  })

  it('falls back to referer pathname when path and toolId are omitted', () => {
    expect(resolveFeedbackPath({ referer: 'https://unhead.unjs.io/docs/head?tab=vue#usage' })).toEqual({
      storagePath: 'docs/head',
      canonicalPath: '/docs/head',
    })
  })

  it('strips query strings and hashes from explicit path', () => {
    expect(resolveFeedbackPath({ path: '/learn/guides/what-is-capo?ref=nav#intro' })).toEqual({
      storagePath: 'learn/guides/what-is-capo',
      canonicalPath: '/learn/guides/what-is-capo',
    })
  })

  it('handles root path', () => {
    expect(resolveFeedbackPath({ path: '/' })).toEqual({
      storagePath: '',
      canonicalPath: '/',
    })
  })
})

describe('feedbackPathSchema', () => {
  it.each([
    '/docs/head',
    '/tools/schema-generator',
    '/',
  ])('accepts relative path %s', (path) => {
    expect(FeedbackPathSchema.safeParse(path).success).toBe(true)
  })

  it.each([
    '',
    'docs/head',
    '//evil.com/docs',
    'https://evil.com/docs',
    `/${'a'.repeat(501)}`,
  ])('rejects invalid path %s', (path) => {
    expect(FeedbackPathSchema.safeParse(path).success).toBe(false)
  })

  it('accepts optional path in ThumbsFeedbackSchema', () => {
    expect(ThumbsFeedbackSchema.safeParse({ thumbs: 'up', path: '/docs/head' }).success).toBe(true)
    expect(ThumbsFeedbackSchema.safeParse({ thumbs: 'down', path: '//evil.com' }).success).toBe(false)
  })
})

describe('forwardFeedbackAlert', () => {
  it('skips forwarding when url is empty', async () => {
    const fetcher = vi.fn()
    const result = await forwardFeedbackAlert({
      url: '',
      comment: 'This page is missing Vite setup details.',
      path: '/docs/vue/head/guides/core-concepts/titles',
    }, fetcher)

    expect(result).toEqual({ _tag: 'skipped', reason: 'disabled' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('skips forwarding low-quality comments', async () => {
    const fetcher = vi.fn()
    const result = await forwardFeedbackAlert({
      url: 'https://nuxtseo.com/api/feedback',
      comment: 'sssss',
      path: '/docs/head',
    }, fetcher)

    expect(result).toEqual({ _tag: 'skipped', reason: 'low-quality' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('forwards quality comments with Referer and unhead context', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }))
    const result = await forwardFeedbackAlert({
      url: 'https://nuxtseo.com/api/feedback',
      comment: 'The schema generator should clarify required fields.',
      path: '/tools/schema-generator',
      toolId: 'schema-generator',
      context: { schemaType: 'Article', site: 'spoofed.example' },
    }, fetcher)

    expect(result).toEqual({ _tag: 'ok' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://nuxtseo.com/api/feedback')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      'content-type': 'application/json',
      'referer': 'https://unhead.unjs.io/tools/schema-generator',
    })
    expect(JSON.parse(String(init.body))).toEqual({
      comment: 'The schema generator should clarify required fields.',
      toolId: 'schema-generator',
      context: {
        schemaType: 'Article',
        site: 'unhead.unjs.io',
        path: '/tools/schema-generator',
        toolId: 'schema-generator',
      },
    })
  })

  it('returns an upstream error result without throwing when remote rejects', async () => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 503 }))
    const result = await forwardFeedbackAlert({
      url: 'https://nuxtseo.com/api/feedback',
      comment: 'Docs example failed to compile with TypeScript.',
      path: '/docs/typescript/head/guides/get-started/installation',
    }, fetcher)

    expect(result).toEqual({ _tag: 'err', reason: 'upstream', status: 503 })
  })

  it('returns a network error result without throwing when fetch throws', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('network down')
    })
    const result = await forwardFeedbackAlert({
      url: 'https://nuxtseo.com/api/feedback',
      comment: 'Docs example failed to compile with TypeScript.',
      path: '/docs/typescript/head/guides/get-started/installation',
    }, fetcher)

    expect(result).toEqual({ _tag: 'err', reason: 'network' })
  })
})
