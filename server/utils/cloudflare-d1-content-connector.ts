/// <reference types="@cloudflare/workers-types" />

import type { D1RetryOptions } from './d1-retry'
import { resolveCloudflareBindings } from '@harlan-zw/nuxt-cloudflare/bindings'
import { wrapD1WithRetry } from './d1-retry'

export interface RetryingCloudflareD1ConnectorOptions {
  bindingName?: string
  retry?: D1RetryOptions
}

interface BoundStatementLike {
  bind: (...params: unknown[]) => BoundStatementLike
  all: () => Promise<unknown[]>
  run: () => Promise<D1Result<unknown>>
  get: () => Promise<unknown>
}

interface StatementLike {
  bind: (...params: unknown[]) => BoundStatementLike
  all: (...params: unknown[]) => Promise<unknown[]>
  run: (...params: unknown[]) => Promise<D1Result<unknown>>
  get: (...params: unknown[]) => Promise<unknown>
}

function createStatement(resolveStatement: () => Promise<D1PreparedStatement>): StatementLike {
  async function all(...params: unknown[]) {
    const statement = await resolveStatement()
    const result = await statement.bind(...params).all()
    return result.results
  }

  async function run(...params: unknown[]) {
    const statement = await resolveStatement()
    return statement.bind(...params).run()
  }

  async function get(...params: unknown[]) {
    const statement = await resolveStatement()
    return statement.bind(...params).first()
  }

  function bind(...params: unknown[]): BoundStatementLike {
    return {
      bind: (...nextParams: unknown[]) => bind(...nextParams),
      all: () => all(...params),
      run: () => run(...params),
      get: () => get(...params),
    }
  }

  return { bind, all, run, get }
}

async function resolveD1Binding(bindingName: string, retry?: D1RetryOptions): Promise<D1Database> {
  const scoped = resolveCloudflareBindings<Record<string, unknown>>()?.[`${bindingName}`] as D1Database | undefined
  if (scoped)
    return wrapD1WithRetry(scoped, retry)

  // db0 0.4 resolves bindings via cloudflare:workers, bypassing the Pages Worker env wrapper.
  const { env } = await import('cloudflare:workers')
  const workerEnv = env as unknown as Record<string, unknown> | undefined
  const binding = workerEnv?.[`${bindingName}`] as D1Database | undefined
  if (!binding)
    throw new Error(`[db0] [d1] binding \`${bindingName}\` not found`)

  return wrapD1WithRetry(binding, retry)
}

export function createRetryingCloudflareD1Connector(options: RetryingCloudflareD1ConnectorOptions = {}) {
  const bindingName = options.bindingName || 'DB'
  const getDB = () => resolveD1Binding(bindingName, options.retry)

  return {
    name: 'cloudflare-d1',
    dialect: 'sqlite',
    capabilityOverrides: { transactions: false },
    getInstance: () => getDB(),
    exec: async (sql: string) => (await getDB()).exec(sql),
    prepare: (sql: string) => createStatement(async () => (await getDB()).prepare(sql)),
  }
}

export default function cloudflareD1Connector(options: { bindingName?: string } = {}) {
  return createRetryingCloudflareD1Connector(options)
}
