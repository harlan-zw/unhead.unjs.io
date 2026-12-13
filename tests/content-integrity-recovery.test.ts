import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  firstImpl: vi.fn(),
  dumpImpl: vi.fn(async () => ''),
}))

vi.mock('#content/manifest', () => ({
  default: {
    info: {
      fields: { ready: 'boolean' },
    },
    docsUnhead: { fields: {} },
  },
  tables: { info: '_content_info', docsUnhead: '_content_docsUnhead' },
  checksums: { docsUnhead: 'v3.5.0--abc' },
  checksumsStructure: { docsUnhead: 'struct-1' },
}))

vi.mock('#content/adapter', () => ({
  default: () => ({
    prepare: () => ({
      get: (...args: unknown[]) => state.firstImpl(...args),
      all: async () => [],
      run: async () => ({}),
    }),
  }),
}))

vi.mock('#content/local-adapter', () => ({
  default: () => ({
    prepare: () => ({
      get: (...args: unknown[]) => state.firstImpl(...args),
      all: async () => [],
      run: async () => ({}),
    }),
  }),
}))

vi.mock('#content/server-fetch', () => ({
  serverFetchContent: (...args: unknown[]) => state.dumpImpl(...args),
}))

describe('nuxt content database integrity check', () => {
  it('does not block or poison later requests when an earlier request never settles', async () => {
    vi.resetModules()
    state.firstImpl.mockReset()

    const { checkAndImportDatabaseIntegrity } = await import('../node_modules/@nuxt/content/dist/runtime/internal/database.server.js')
    const config = {
      databaseVersion: 'v3.5.0',
      database: { type: 'd1', bindingName: 'DB' },
      localDatabase: { type: 'sqlite', filename: ':memory:' },
      integrityCheck: true,
    } as Parameters<typeof checkAndImportDatabaseIntegrity>[2]

    // Request A starts an integrity check whose promise is dropped by workerd when Request A ends.
    state.firstImpl
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce({
        id: 'checksum_docsUnhead',
        version: 'v3.5.0--abc',
        structureVersion: 'struct-1',
        ready: 1,
      })

    // Fire Request A without awaiting (simulates an ended request whose I/O promise never settles).
    void checkAndImportDatabaseIntegrity({} as never, 'docsUnhead', config)
    await Promise.resolve()

    // Request B must complete in its own request context instead of awaiting Request A's dead promise.
    const outcome = await Promise.race([
      checkAndImportDatabaseIntegrity({} as never, 'docsUnhead', config).then(() => 'completed'),
      new Promise(resolve => setTimeout(resolve, 50, 'hung')),
    ])
    expect(outcome).toBe('completed')
    expect(state.firstImpl).toHaveBeenCalledTimes(2)

    // Request C reuses the verified isolate state without another D1 integrity query.
    await checkAndImportDatabaseIntegrity({} as never, 'docsUnhead', config)
    expect(state.firstImpl).toHaveBeenCalledTimes(2)
  })
})
