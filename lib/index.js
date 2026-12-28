/**
 * Qwenwork API (dsh-qwenwork-guard) — QwenWork (千问办公) as a DSH model provider, with an
 * in-process loopback shim instead of an external gateway.
 *
 * Layout, and why:
 *   lib/constants.mjs     the gateway's wire facts and the fallback catalog
 *   lib/account.mjs       PKCE login, token rotation, account context (from pi-qwenwork-provider, MIT)
 *   lib/catalog.mjs       the desktop chat-modes catalog parser (from pi-qwenwork-provider, MIT)
 *   lib/chat.mjs          the signed inference request and its SSE decoder (from pi-qwenwork-provider, MIT)
 *   lib/wasm.mjs          the official WASM signer glue (from pi-qwenwork-provider, MIT)
 *   lib/runtime.mjs       locating the bundled/installed signing component (from pi-qwenwork-provider, MIT)
 *   lib/store.mjs         this machine's credentials, with serialized rotation
 *   lib/catalog-store.mjs the account's model listing, cached on disk
 *   lib/model-state.mjs   per-model switch and capability overrides
 *   lib/model-resolve.mjs catalog facts + overrides → the model DSH sees
 *   lib/probe.mjs         smoke-testing the account and each model
 *   lib/shim.mjs          127.0.0.1 server that speaks OpenAI chat completions
 *                         and forwards signed requests upstream
 *   lib/adapter.mjs       pi-ai descriptors + PiAiAdapter over the shim
 *   lib/login.mjs         one browser authorization attempt
 *   lib/panel.mjs         the settings page's route behaviour
 *   lib/panel-view.mjs    the payload shapes the panel renders
 *   lib/http-fence.mjs    the loopback/origin check every route runs
 *
 * Nothing here reaches outside the process for the chat path: no magpie, no
 * separate daemon, no port to remember. That is the whole point of copying
 * dsh-connect-autoclaw's pattern rather than wrapping a gateway.
 */
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { createAuthStore } from './store.mjs'
import { createCatalog } from './catalog-store.mjs'
import { createModelState, statePath } from './model-state.mjs'
import { createShim } from './shim.mjs'
import { createAdapter } from './adapter.mjs'
import { prepareQwenworkInfer } from './wasm.mjs'
import { getRuntime } from './runtime-config.mjs'
import { createPanel } from './panel.mjs'
import { makeFence, routeHandler } from './http-fence.mjs'
import { createNodeFetch } from './transport.mjs'
import { resolveGuardOptions } from './resilience.mjs'
import { createRecoveryTelemetry, observeRequestFinish, RECOVERY_LOG_FILENAME } from './telemetry.mjs'

export const name = 'dsh-qwenwork-guard'
export const inject = ['llm']

const PROVIDER = 'qwenwork'
const PROVIDER_NAME = 'Qwenwork API'

/**
 * Validate the row at activation and expose its editable fields to the
 * Plugin Manager. Defaults live in resolveGuardOptions so an omitted field
 * and the values written by cordis.patch.yml resolve to the same policy.
 */
export const Config = z.object({
  firstOutputTimeoutMs: z.number().step(1).min(1),
  streamIdleTimeoutMs: z.number().step(1).min(1),
  watchdogTimeoutMs: z.number().step(1).min(1),
  maxRetries: z.number().step(1).min(0).max(10),
  retryInitialDelayMs: z.number().step(1).min(100).max(60_000),
  retryMaxDelayMs: z.number().step(1).min(1000).max(300_000),
  retryJitterRatio: z.number().min(0).max(0.5),
  telemetryEnabled: z.boolean(),
  telemetryMaxBytes: z.number().step(1).min(512).max(64 * 1024 * 1024),
})

/**
 * The panel's routes, as a table.
 *
 * A table rather than eight near-identical `child.effect(register(...))` blocks:
 * the path, the method and the handler belong together, and adding a route used
 * to mean copying a block and editing three lines inside it.
 */
const ROUTES = [
  { key: 'status', method: 'GET', call: (panel, url) => panel.status(url) },
  { key: 'login', method: 'POST', call: (panel) => panel.login() },
  { key: 'cancel', method: 'POST', call: (panel) => panel.cancel() },
  { key: 'models', method: 'POST', call: (panel) => panel.refreshModels() },
  { key: 'model', method: 'POST', call: (panel, _url, body) => panel.setModel(body || {}) },
  { key: 'testAccount', method: 'POST', call: (panel) => panel.testAccount() },
  { key: 'testModel', method: 'POST', call: (panel, _url, body) => panel.testModels(body || {}) },
  { key: 'logout', method: 'POST', call: (panel) => panel.logout() },
]

/** Resolve $DSH_HOME the way the host does, with the documented fallbacks. */
function dshHomeOf(ctx) {
  const paths = ctx.get('homePaths')
  if (paths !== undefined && typeof paths.home === 'string' && paths.home.length > 0) return paths.home
  const candidates = [process.env.DSH_HOME, join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')]
  for (const candidate of candidates) if (typeof candidate === 'string' && candidate.length > 0) return candidate
  return '.dsh'
}

export async function apply(ctx, config = {}) {
  const dshHome = dshHomeOf(ctx)
  const log = (message) => ctx.logger.warn('dsh-qwenwork-guard: ' + message)
  // Tunable resilience knobs, normally supplied by this bundle's
  // cordis.patch.yml. DSH's llm-retry executor consumes the resolved policy;
  // this shim still performs one HTTP attempt per invocation.
  const guard = resolveGuardOptions(config)
  const telemetry = createRecoveryTelemetry({
    file: join(dshHome, RECOVERY_LOG_FILENAME),
    enabled: guard.telemetryEnabled,
    maxBytes: guard.telemetryMaxBytes,
  })
  // Outermost listener: observe the retry decision DSH actually returns after
  // llm-retry's cancellable backoff and persistence. `agent/request-finish`
  // fires for every finished attempt (including successful ones), so only
  // `error`/`aborted` reasons for the qwenwork route are recorded. Returning
  // the same action untouched keeps retry ownership in DSH; only a terminal
  // decision counts as one manual-takeover hand-off in the local ledger.
  ctx.on('agent/request-finish', async (payload, next) => {
    const action = await next()
    observeRequestFinish(telemetry, payload, action, PROVIDER)
    return action
  }, { prepend: true })
  // Both hops get their own explicit pools and inactivity timers. The outer
  // one protects the OpenAI SDK -> loopback shim call; the inner one protects
  // shim -> qwenwork gateway. Neither uses Node's hidden 300 s fetch defaults.
  const outerFetch = createNodeFetch(guard.outer)
  const innerFetch = createNodeFetch(guard.inner)
  const store = createAuthStore({ dshHome, runtimeProvider: getRuntime, log })
  const modelState = createModelState({ file: statePath(dshHome), log })
  const catalog = createCatalog({ file: join(dshHome, '.qwenwork-models.json.catalog'), state: modelState, log })
  const shim = createShim({
    store,
    catalog,
    runtimeProvider: getRuntime,
    signer: prepareQwenworkInfer,
    fetchImpl: innerFetch,
    firstOutputTimeoutMs: guard.firstOutputTimeoutMs,
    streamIdleTimeoutMs: guard.streamIdleTimeoutMs,
    retryMaxDelayMs: guard.retryPolicy.maxDelayMs,
    telemetry,
    log,
  })

  ctx.effect(() => () => {
    shim.close()
    outerFetch.close()
    innerFetch.close()
  })

  let releaseAdapter
  let releaseDirectory
  let disposed = false
  let retryTimer
  try {
    await shim.ready
  } catch (error) {
    ctx.logger.error('dsh-qwenwork-guard: shim startup failed: ' + (error && error.message ? error.message : String(error)))
    return
  }

  const built = createAdapter({
    shim,
    catalog,
    providerId: PROVIDER,
    displayName: PROVIDER_NAME,
    fetch: outerFetch,
    guard,
    /**
     * Image input's two host seams, both resolved lazily at request time.
     *
     * `attachments` is the same durable store every built-in route reads:
     * without it pi-ai refuses any request that carries an image, which is why
     * this route used to answer every image turn with "pi-ai image input
     * requires the durable attachment service". `mapHostPath` only feeds the
     * model-facing text that names the normalized copy; a mount that cannot
     * map it must not fail the turn.
     */
    attachments: () => ctx.get('attachments'),
    mapHostPath: (hostPath) => {
      try { return ctx.get('fs')?.processPathFromHostPath(hostPath) } catch { return undefined }
    },
  })

  /**
   * Register qwenwork, or wait for a previous adapter to release that route.
   *
   * This makes a side-by-side migration possible: install this named bundle
   * while dsh-qwenwork-guard is still serving sessions, then disable the old
   * bundle. DSH permits only one adapter per provider route and returns
   * DUPLICATE_ADAPTER instead of replacing it. Polling only that specific
   * condition lets the new bundle take over on its next tick, without a
   * restart or a failed model call between the two switches. Other errors are
   * reported and do not loop.
   */
  const tryRegister = () => {
    if (disposed || releaseAdapter !== undefined) return
    let adapterHandle
    try {
      adapterHandle = ctx.llm.registerAdapter([PROVIDER], built.adapter)
      const directoryHandle = ctx.llm.registerConfigurableProviders([{
        provider: PROVIDER,
        displayName: PROVIDER_NAME,
        settingsNs: ctx.fiber?.entry?.options?.id ?? name,
        settingsPath: [],
        declared: false,
      }])
      releaseAdapter = adapterHandle
      releaseDirectory = directoryHandle
    } catch (error) {
      try { adapterHandle?.() } catch { /* rollback best effort */ }
      if (error?.code === 'DUPLICATE_ADAPTER') {
        if (retryTimer === undefined) {
          ctx.logger.warn('dsh-qwenwork-guard: qwenwork is owned by another adapter; waiting for it to release the route')
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            tryRegister()
          }, 100)
        }
        return
      }
      ctx.logger.error('dsh-qwenwork-guard: provider registration failed: ' + (error && error.message ? error.message : String(error)))
    }
  }
  tryRegister()

  ctx.effect(() => () => {
    disposed = true
    if (retryTimer !== undefined) clearTimeout(retryTimer)
    retryTimer = undefined
    try { releaseAdapter?.() } finally { releaseDirectory?.() }
  })

  // Model discovery: the catalog is refreshed on demand, but a signed-out
  // account must not offer models it cannot serve, and a switched-off model is
  // never offered at all. The capability fields carry the user's overrides, so
  // the picker shows the same context window and modalities the request will use.
  ctx.llm.registerModelDiscovery(ctx.fiber?.entry?.options?.id ?? name, async (request) => {
    if (request && request.provider && request.provider !== PROVIDER) return []
    if (store.peek() === undefined) return []
    return catalog.listResolved().map((model) => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      maxTokens: Math.min(model.maxOutputTokens ?? 32768, 131072),
      inputModalities: model.vision ? ['text', 'image'] : ['text'],
    }))
  })

  // The settings panel's own routes. Registered even when provider activation
  // failed above, so a broken or signed-out install is still repairable from the
  // UI — which is exactly when a user needs it.
  ctx.inject(['webServer'], (child) => {
    const panel = createPanel({ store, catalog, modelState, runtimeProvider: getRuntime, signer: prepareQwenworkInfer, log })
    const refusal = makeFence()
    child.effect(() => () => panel.close(), 'dsh-qwenwork-guard: panel cleanup')

    for (const route of ROUTES) {
      const path = panel.paths[route.key]
      if (typeof path !== 'string') throw new Error('dsh-qwenwork-guard: no path for route ' + route.key)
      child.effect(
        () => child.webServer.register({
          kind: 'exact',
          path,
          auth: 'required',
          handler: routeHandler({ method: route.method, call: route.call, panel, refusal }),
        }),
        'dsh-qwenwork-guard: ' + route.key + ' route',
      )
    }
  })
}
