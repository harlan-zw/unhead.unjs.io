import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { adapterFactoryMock, localAdapterMock } = vi.hoisted(() => ({
  adapterFactoryMock: vi.fn(),
  localAdapterMock: vi.fn(),
}))

vi.mock('#content/adapter', () => ({
  default: (...args: unknown[]) => adapterFactoryMock(...args),
}))

vi.mock('#content/local-adapter', () => ({
  default: (...args: unknown[]) => localAdapterMock(...args),
}))

vi.mock('#content/manifest', () => ({
  tables: { info: '_content_info', docsUnhead: '_content_docsUnhead' },
  checksums: { docsUnhead: 'v3.5.0--test' },
  checksumsStructure: { docsUnhead: 'struct-1' },
}))

vi.mock('#content/server-fetch', () => ({
  serverFetchContent: vi.fn(),
}))

function createConnector(label: string) {
  return {
    prepare: () => ({
      all: async () => [
        { label },
      ],
      get: async () => ({ label }),
      run: async () => ({ success: true }),
    }),
  }
}

describe('@nuxt/content server database loader', () => {
  beforeEach(() => {
    vi.resetModules()
    adapterFactoryMock.mockReset()
    localAdapterMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not wedge subsequent requests when an earlier request never settles', async () => {
    const neverSettles = new Promise<never>(() => {})
    adapterFactoryMock
      .mockReturnValueOnce(neverSettles)
      .mockResolvedValueOnce(createConnector('request-2'))

    const { default: loadDatabaseAdapter } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
    }

    // Request 1 starts initializing and simulates a Cloudflare Worker request
    // ending before its promise can settle.
    void loadDatabaseAdapter(config)

    // Request 2 must initialize independently instead of awaiting Request 1's promise.
    const secondAdapter = await Promise.race([
      loadDatabaseAdapter(config),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out waiting on Request 1 promise')), 250)),
    ])
    expect(await secondAdapter.all('SELECT 1')).toEqual([
      { label: 'request-2' },
    ])

    // Once resolved, Request 3 reuses the resolved connector without re-invoking the factory.
    const thirdAdapter = await loadDatabaseAdapter(config)
    expect(await thirdAdapter.all('SELECT 1')).toEqual([
      { label: 'request-2' },
    ])
    expect(adapterFactoryMock).toHaveBeenCalledTimes(2)
  })
})
