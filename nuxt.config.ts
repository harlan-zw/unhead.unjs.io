import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineNuxtConfig } from 'nuxt/config'
import { dirname, resolve } from 'pathe'
import { parse as parseYaml } from 'yaml'
import { externalCheckin } from './shared/checkin-external.ts'
import { disableEntryDynamicPrefetch } from './shared/deferred-prefetch.ts'

/**
 * The Agent Skill that ships inside the installed `@unhead/vue`, so the skill
 * agents download always matches the Unhead version these docs run. Resolve
 * it through Nuxt: `@nuxt/ui` also installs `@unhead/vue` 2, which has no
 * skill.
 *
 * The file is served as a static asset and listed as an external entry. A
 * local entry embeds the file in the server bundle, where Nitro rewrites the
 * skill's own `import.meta.env.SSR` examples, so the served bytes stop
 * matching the digest in the discovery index.
 */
function unheadVueSkill() {
  const fromNuxt = createRequire(createRequire(import.meta.url).resolve('nuxt/package.json'))
  const dir = resolve(dirname(fromNuxt.resolve('@unhead/vue')), '../skills')
  const bytes = readFileSync(resolve(dir, 'unhead-vue/SKILL.md'))
  const frontmatter = new TextDecoder().decode(bytes).match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
  const { name, description } = (frontmatter
    ? parseYaml(frontmatter)
    : null) ?? {}
  if (typeof name !== 'string' || typeof description !== 'string')
    throw new TypeError(`${dir}/unhead-vue/SKILL.md has no name and description frontmatter, so the Unhead Agent Skill cannot be published.`)
  return {
    publicAssets: { dir, baseURL: '/skills', maxAge: 60 * 60 },
    entry: {
      source: 'external' as const,
      type: 'skill-md' as const,
      name,
      description,
      url: `/skills/${name}/SKILL.md`,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const,
    },
  }
}

const unheadSkill = unheadVueSkill()

export default defineNuxtConfig({
  checkin: { external: externalCheckin },
  extends: ['./layers/admin', './layers/tools'],

  nuxtDx: {
    report: true,
  },

  nuxtSentry: {
    // Report only from deploy builds that set SENTRY_RELEASE, not PR CI builds with GITHUB_SHA.
    enabled: Boolean(process.env.SENTRY_RELEASE?.trim()),
    dsn: 'https://f3ae6ad9827cb10d4527a1a47d3fc4de@o4510507748163584.ingest.us.sentry.io/4511887362686976',
    project: 'unhead',
    // Stale docs URLs throw an expected fatal 404 from useCurrentDocPage, so
    // the client and server beforeSend drop them before they become reports.
    // The message rule also catches a report that lost its original error and
    // can no longer be matched by status.
    policy: {
      dropServerStatus: [404],
      dropClientStatus: [401, 403, 404],
      ignoreErrors: ['Page not found: '],
      // A dev server on a private origin is never a deployment, so a report
      // whose whole stack comes from one is local noise: drop localhost, the
      // loopback and RFC 1918 ranges, ::1, and *.local hosts, as bare origins
      // or full http(s) dev URLs. A stack filed against a local checkout is
      // the same noise: drop bare POSIX filesystem paths (dev machine, CI
      // runner, container) and their file:// form. One production frame
      // keeps the report.
      denyUrls: [
        /^(?:[a-z][a-z\d+.-]*:\/\/)?(?:localhost|\[?::1\]?|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[^/?#]+\.local)(?::\d+)?(?:[/?#]|$)/i,
        /^(?:file:\/\/)?\/(?:app|build|builds|data|etc|home|media|mnt|opt|private|root|srv|tmp|usr|Users|var|workspace|workspaces)(?:\/|$)/i,
      ],
    },
  },

  modules: [
    '@harlan-zw/nuxt-dx',
    '@harlan-zw/nuxt-checkin',
    '@harlan-zw/nuxt-wide-events',
    '@harlan-zw/nuxt-github-sponsors',
    '@nuxt/ui',
    '@nuxtjs/seo',
    'radix-vue/nuxt',
    '@vueuse/nuxt',
    '@nuxt/fonts',
    '@nuxt/content',
    '@nuxt/scripts',
    'nuxt-auth-utils',
    // Installs before @sentry/nuxt/module so its nuxt.options.sentry write
    // hands org, project, release, and auth token to the upload plugin.
    '@harlan-zw/nuxt-sentry',
    '@sentry/nuxt/module',
    // 'nuxt-build-cache',
    async (_, nuxt) => {
      nuxt.hooks.hook('build:manifest', (manifest) => {
        disableEntryDynamicPrefetch(manifest)
        // These animation datasets load on visibility, including their download.
        for (const [id, chunk] of Object.entries(manifest)) {
          if (chunk.name === 'magic-move' || /(?:^|\/)magic-move(?:-mount)?\.ts$/.test(chunk.src || id))
            chunk.prefetch = false
        }
      })
      // addBuildPlugin(UnheadImportsPlugin({ sourcemap: true }))
      nuxt.hooks.hook('nitro:config', (config) => {
        // deploy-cloudflare.yml syncs D1 via scripts/sync-nuxt-content-d1.mjs; runtime
        // lazy imports share a cross-request promise on workerd and can wedge D1.
        // server/handlers/content-query-cache.ts gates queries and cache fills on D1
        // readiness for the deployed checksum before allowing any query through.
        if (!nuxt.options.dev && config.preset === 'cloudflare-pages') {
          const contentConfig = (config.runtimeConfig as { content?: { integrityCheck?: boolean } } | undefined)?.content
          if (contentConfig)
            contentConfig.integrityCheck = false
        }
        // Wrap every collection query route for SQL rejection handling.
        // The wrapper caches only docs queries, including internal SSR dispatch.
        // Nuxt Content registers its handlers before this hook runs.
        const wrapperPath = resolve('./server/handlers/content-query-cache.ts')
        const queryHandlers = (config.handlers ||= []).filter(handler => /^\/__nuxt_content\/[^/]+\/query$/.test(handler.route || ''))
        const queryRoutes = new Set([
          '/__nuxt_content/docsUnhead/query',
          '/__nuxt_content/docsUnheadV2/query',
          ...queryHandlers.map(handler => handler.route),
        ])
        for (const route of queryRoutes) {
          const registered = queryHandlers.filter(handler => handler.route === route)
          if (registered.length !== 1)
            throw new Error(`Expected exactly one Nitro handler for ${route}. Found ${registered.length}.`)
        }
        const capturedHandlers = queryHandlers.map(handler => handler.handler)
        const [originalHandler] = new Set(capturedHandlers)
        if (!originalHandler || capturedHandlers.some(handlerPath => handlerPath !== originalHandler))
          throw new Error('The collection query handlers resolve to different modules. Use one Nuxt Content query handler for all collections.')
        for (const handler of queryHandlers)
          handler.handler = wrapperPath
        config.alias ||= {}
        config.alias['#unhead-content-query-original'] = originalHandler
      })
      nuxt.hooks.hook('nitro:init', (nitro) => {
        // from sponsorkit
        nitro.options.alias.sharp = 'unenv/mock/empty'
        nitro.options.alias.pnpapi = 'unenv/mock/empty' // ?
        nitro.hooks.hook('prerender:init', (prerenderer) => {
          // Content's legacy handler reads the generated dumps from build storage.
          // Nitro 3 cannot serve the raw assets through serverFetch during prerender.
          for (const handler of prerenderer.options.handlers) {
            handler.handler = handler.handler.replace(/(\/presets\/cloudflare\/database-handler)(?:\.js)?$/, '$1.legacy.js')
          }
        })
        nitro.hooks.hook('build:before', (nitro) => {
          if (nitro.options.preset !== 'cloudflare-pages')
            return
          if (!nitro.options.dev) {
            const contentConfig = (nitro.options.runtimeConfig as { content?: { integrityCheck?: boolean } } | undefined)?.content
            if (contentConfig)
              contentConfig.integrityCheck = false
          }
          // Content uses D1 on Pages. Keep its Node connector out of the Worker.
          nitro.options.alias['better-sqlite3'] = 'unenv/mock/empty'
          nitro.options.alias['db0/connectors/better-sqlite3'] = 'unenv/mock/empty'
          // db0 0.4 reads cloudflare:workers env directly, bypassing the Worker's retry-wrapped env.DB.
          nitro.options.alias['db0/connectors/cloudflare-d1'] = resolve('./server/utils/cloudflare-d1-content-connector.ts')
          // The Pages project date predates workerd process v2, so native process lacks the stdio and cwd that consola reads.
          nitro.options.inject.process = resolve('./server/cloudflare-pages-process.ts')
          nitro.options.alias['#unhead-cloudflare-pages-runtime'] = nitro.options.entry
          nitro.options.entry = resolve('./server/cloudflare-pages-worker.ts')
        })
      })
    },
  ],

  wideEvents: {
    request: true,
    service: 'unhead.unjs.io',
    fields: [
      'auth.github.failed',
      'cache.kind',
      'cache.name',
      'cache.operation',
      'cache.outcome',
      'feedback.forwardFailed',
      'feedback.forwardStatus',
      'toolAnalytics.fetchFailed',
      'toolTracking.analyticsEngineWriteFailed',
      'toolTracking.d1WriteFailed',
    ],
  },

  ui: {
    mdc: true,
    content: true,
    experimental: {
      // Markdown renders UPageCard without a matching Vue template reference.
      componentDetection: ['PageCard'],
    },
    theme: {
      transitions: true,
    },
  },

  experimental: {
    // Vite shares CSS between parallel builds. Font URLs can differ between provider responses.
    parallelBuild: false,
    checkOutdatedBuildInterval: 5 * 60 * 1000,
  },

  skewProtection: {
    updateStrategy: 'polling',
    reloadStrategy: 'prompt',
  },

  mdc: {
    components: {
      prose: true,
    },
    highlight: {
      theme: {
        light: 'github-light-high-contrast',
        default: 'github-light-high-contrast',
        dark: 'github-dark-high-contrast',
      },
      langs: [
        'ts',
        'tsx',
        'vue',
        'json',
        'html',
        'bash',
        'xml',
        'diff',
        'md',
        'dotenv',
        'svelte',
      ],
    },
  },

  aiReady: {
    debug: true,
    contentSource: false,
    llmsTxt: {
      directive: { html: true },
    },
    database: {
      type: 'd1',
      // Cron, runtimeSync, and IndexNow writes get their own database so they
      // never contend with docs content queries on `DB`.
      bindingName: 'AI_READY_DB',
    },
    cron: true,
    runtimeSync: true,
    contentSignal: {
      search: true,
      aiInput: true,
      aiTrain: true,
    },
    agentSkills: {
      skills: [unheadSkill.entry],
    },
  },

  sitemap: {
    exclude: [
      '**/.navigation',
      '/admin',
      '/docs/v2/**',
    ],
    xslColumns: [
      { label: 'URL', width: '100%' },
    ],
  },

  // Nuxt Content reads event.$fetch from the legacy event in server-side queries.
  nitroLegacy: true,

  runtimeConfig: {
    checkinToken: '',
    checkinDeployment: process.env.NUXT_CHECKIN_DEPLOYMENT || process.env.CF_PAGES_COMMIT_SHA || '',
    feedbackForwardUrl: 'https://nuxtseo.com/api/feedback',
    oauth: {
      github: {
        clientId: '', // NUXT_OAUTH_GITHUB_CLIENT_ID
        clientSecret: '', // NUXT_OAUTH_GITHUB_CLIENT_SECRET
      },
    },
    session: {
      maxAge: 60 * 60 * 24 * 7, // 7 days
      cookie: {
        sameSite: 'lax',
        secure: true,
      },
    },
    githubAccessToken: '', // NUXT_GITHUB_ACCESS_TOKEN
    cloudflareAccountId: '', // NUXT_CLOUDFLARE_ACCOUNT_ID
    cloudflareAnalyticsApiToken: '', // NUXT_CLOUDFLARE_ANALYTICS_API_TOKEN
  },

  githubSponsors: {
    login: 'harlan-zw',
    // The sponsor list is below the fold and changes between deploys, so it is
    // fetched in the browser instead of prerendered into the HTML.
    mode: 'client',
    route: '/api/github/sponsors.json',
    tokenEnv: 'NUXT_GITHUB_AUTH_TOKEN',
    overrides: {
      'Kintell-labs': { name: 'Kintell', websiteUrl: 'https://kintell.com' },
      'Massive Monster': { websiteUrl: 'https://massivemonster.co' },
    },
  },

  fonts: {
    processCSSVariables: true,
    families: [
      { name: 'Hubot Sans', stretch: '75% 125%', global: true },
      { name: 'Nunito Sans' },
    ],
  },

  $development: {
    nitro: {
      // Attach Wrangler bindings to H3 requests, including in-process requests.
      devServer: { runner: 'node-worker' },
      plugins: [
        resolve('./server/internal/cloudflare-dev.ts'),
      ],
      rolldownConfig: {
        external: ['wrangler'],
      },
    },
  },

  nitro: {
    preset: 'cloudflare-pages',
    alias: {
      // Docs examples use the parser at runtime, even without Vue's runtime compiler.
      '@babel/parser': fileURLToPath(import.meta.resolve('@babel/parser')),
    },
    publicAssets: [unheadSkill.publicAssets],
    rollupConfig: {
      plugins: [
        {
          name: 'preserve-unhead-stream-runtime',
          transform(code, id) {
            if (!id.replaceAll('\\', '/').endsWith('/unhead/dist/stream/iife.mjs'))
              return null

            // Nitro's textual `typeof window` replacement otherwise corrupts
            // Unhead's JavaScript source string before Rollup parses the module.
            return code.replaceAll('typeof window', 'typeof globalThis.window')
          },
        },
      ],
    },
    prerender: {
      autoSubfolderIndex: false,
      failOnError: false,
      crawlLinks: false,
      routes: ['/404.html'],
      ignore: ['/auth/github', '/admin/**'],
    },
    cloudflare: {
      nodeCompat: true,
      pages: {
        routes: {
          exclude: [
            // '/guides/*',
            // '/schema-org/*',
            // '/docs/*',
            // '/plugins/*',
            // '/usage/*',
          ],
        },
      },
      wrangler: {
        compatibility_flags: ['nodejs_compat'],
        observability: {
          enabled: true,
          logs: {
            enabled: true,
            head_sampling_rate: 1,
          },
        },
        analytics_engine_datasets: [
          {
            binding: 'TOOL_ANALYTICS',
            dataset: 'unhead_tool_usage',
          },
        ],
        // Keep this binding aligned with the Pages project update in the deploy workflow.
        d1_databases: [
          {
            binding: 'AI_READY_DB',
            database_name: 'unhead-ai-ready',
          },
        ],
        // Nitro's generated Wrangler type currently lags Wrangler's rate-limit binding schema.
        ...{
          ratelimits: [
            {
              name: 'RL_FREE_TOOLS',
              namespace_id: '1001',
              simple: { limit: 10, period: 60 },
            },
          ],
        },
        vars: {
          NUXT_CLOUDFLARE_ACCOUNT_ID: process.env.NUXT_CLOUDFLARE_ACCOUNT_ID || '',
        },
      },
    },
  },

  linkChecker: {
    report: {
      // generate both a html and markdown report
      html: true,
      markdown: true,
      json: true,
      publish: true,
    },
  },

  site: {
    url: 'https://unhead.unjs.io/',
    name: 'Unhead',
    description: 'Unhead is the any-framework document head manager built for performance and delightful developer experience.',
  },

  imports: {
    autoImport: true,
  },

  typescript: {
    strict: false,
  },

  content: {
    database: { type: 'd1', bindingName: 'DB' },
    build: {
      markdown: {
        highlight: {
          theme: {
            light: 'github-light-high-contrast',
            default: 'github-light-high-contrast',
            dark: 'github-dark-high-contrast',
          },
          langs: [
            'ts',
            'tsx',
            'vue',
            'json',
            'html',
            'bash',
            'xml',
            'diff',
            'md',
            'dotenv',
            'svelte',
          ],
        },
      },
    },
  },

  components: [
    {
      path: '~/components',
      pathPrefix: false,
    },
  ],

  hooks: {
    'components:extend': function (components) {
      for (const component of components) {
        if (component.pascalName === 'UAlert' || component.pascalName.startsWith('Prose') || component.pascalName.startsWith('Chart')) {
          component.global = true
        }
      }
    },
  },

  schemaOrg: {
    identity: {
      type: 'Organization',
      name: 'Unhead',
      logo: '/logo.svg',
    },
  },

  $production: {
    routeRules: {
      '/api/stats.json': { prerender: true },
    },
    scripts: {
      registry: {
        fathomAnalytics: {
          site: 'BRDEJWKJ',
        },
      },
    },
  },

  routeRules: {
    '/sitemap.xml': { swr: 3600 },
    // auth endpoints must not be cached (cookies need to be set fresh)
    '/auth/**': {
      prerender: false,
      cache: false,
      headers: { 'cache-control': 'no-store' },
    },
    '/admin/**': { prerender: false },
    '/api/admin/**': { prerender: false, cache: false },
    '/api/tools/**': { prerender: false, cache: false },
    '/api/debug/**': { prerender: false, cache: false },
    '/tools/og-image-generator': { prerender: false },
    '/releases/v3': {
      redirect: { to: '/docs/releases/v3', status: 301 },
    },
    '/api/core/hooks': {
      redirect: { to: '/guides/hooks', status: 301 },
    },
    '/plugins/plugins/infer-seo-meta-tags': {
      redirect: { to: '/docs/typescript/head/guides/plugins/infer-seo-meta-tags', status: 301 },
    },
    '/usage/guides/template-params': {
      redirect: { to: '/docs/typescript/head/guides/plugins/template-params', status: 301 },
    },
    '/schema-org/recipes/blog': {
      redirect: { to: '/docs/schema-org/guides/recipes/blog', status: 301 },
    },
    '/schema-org/recipes/breadcrumbs': {
      redirect: { to: '/docs/schema-org/guides/recipes/breadcrumbs', status: 301 },
    },
    '/schema-org/recipes/e-commerce': {
      redirect: { to: '/docs/schema-org/guides/recipes/e-commerce', status: 301 },
    },
    '/schema-org/recipes/identity': {
      redirect: { to: '/docs/schema-org/guides/recipes/identity', status: 301 },
    },
    '/schema-org/recipes/site-search': {
      redirect: { to: '/docs/schema-org/guides/recipes/site-search', status: 301 },
    },
  },

  css: [
    '~/css/global.css',
  ],

  ogImage: {
    enabled: true,
  },

  icon: {
    customCollections: [
      {
        prefix: 'custom',
        dir: resolve('./app/assets/icons'),
      },
    ],
    clientBundle: {
      scan: true,
      includeCustomCollections: true,
    },
    provider: 'iconify',
  },

  seo: {
    meta: {
      themeColor: [
        { content: '#18181b', media: '(prefers-color-scheme: dark)' },
        { content: 'white', media: '(prefers-color-scheme: light)' },
      ],
    },
  },

  vite: {
    optimizeDeps: {
      include: [
        '@vue/devtools-core',
        '@vue/devtools-kit',
        'fuse.js',
        'reka-ui',
        'tailwind-variants',
        '@unhead/schema-org/vue',
        'zod',
      ],
    },
  },

  app: {
    layoutTransition: false,
    pageTransition: false,
    head: {
      meta: [
        { name: 'google-site-verification', content: 'SnwVo-uFg39U69WHDoKma6bdT7hoh7sNYrviT8QuJww' },
      ],
      link: [
        {
          rel: 'icon',
          type: 'image/x-icon',
          href: '/favicon.ico',
        },
        {
          rel: 'author',
          href: 'https://harlanzw.com/',
        },
      ],
      templateParams: {
        separator: '·',
      },

    },
  },

  compatibilityDate: '2026-07-20',
  // `@harlan-zw/nuxt-sentry` sets `sourcemap.client` when a Sentry auth token is
  // present, and deliberately leaves the server alone, where Nuxt defaults to true.
  // Without this the server bundle ships its own source maps.
  sourcemap: {
    server: false,
  },

})
