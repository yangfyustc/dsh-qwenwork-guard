/**
 * Explicit, testable time budgets for the qwenwork route.
 *
 * The original adapter effectively had two hidden 300 s limits from Node's
 * built-in undici fetch.  Both were shorter than the 600 s limits the plugin
 * thought it had configured.  Keep every layer here, in milliseconds, and make
 * the order deliberate:
 *
 *   upstream attempt deadline < transport inactivity guards
 *     < DSH stream watchdog < outer transport guard
 *
 * The guard only covers failure policy.  It does not change the qwenwork wire
 * protocol, model catalog, credential storage or settings UI.
 */

export const MILLISECOND = 1
export const SECOND = 1000

/** Stop waiting for the first useful model chunk. */
export const DEFAULT_FIRST_OUTPUT_TIMEOUT_MS = 180 * SECOND
/** Stop a stream that produces no decoded progress for this long after it starts. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 180 * SECOND
/** Deliver the failure to DSH rather than silently retrying another upstream call. */
export const DEFAULT_MAX_RETRIES = 0

/** Custom transports expire after the guard they protect, leaving time to return its error. */
export const TRANSPORT_GRACE_MS = 30 * SECOND
/** DSH's semantic stream watchdog sits above the plugin's own early-stop deadline. */
export const WATCHDOG_GRACE_MS = 60 * SECOND
/** The OpenAI SDK's request timeout sits at this watchdog; the outer transport sits above it. */
export const OUTER_TRANSPORT_GRACE_MS = 60 * SECOND

const MAX_BUDGET_MS = 60 * 60 * SECOND

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_BUDGET_MS) {
    throw new TypeError(name + ' must be a positive integer no greater than ' + MAX_BUDGET_MS)
  }
  return value
}

/**
 * Normalize the small config surface and derive every dependent budget.
 * Pure and exported so offline tests can verify the ordering without loading DSH.
 */
export function resolveGuardOptions(config = {}) {
  const firstOutputTimeoutMs = positiveInteger(config.firstOutputTimeoutMs, DEFAULT_FIRST_OUTPUT_TIMEOUT_MS, 'firstOutputTimeoutMs')
  const streamIdleTimeoutMs = positiveInteger(config.streamIdleTimeoutMs, DEFAULT_STREAM_IDLE_TIMEOUT_MS, 'streamIdleTimeoutMs')
  const maxRetries = config.maxRetries === undefined ? DEFAULT_MAX_RETRIES : config.maxRetries
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) {
    throw new TypeError('maxRetries must be an integer from 0 through 10')
  }

  const pluginDeadlineMs = Math.max(firstOutputTimeoutMs, streamIdleTimeoutMs)
  const watchdogTimeoutMs = positiveInteger(config.watchdogTimeoutMs, pluginDeadlineMs + WATCHDOG_GRACE_MS, 'watchdogTimeoutMs')
  if (watchdogTimeoutMs <= pluginDeadlineMs) {
    throw new TypeError('watchdogTimeoutMs must be greater than both qwenwork early-stop deadlines')
  }

  const innerHeadersTimeoutMs = firstOutputTimeoutMs + TRANSPORT_GRACE_MS
  const innerBodyTimeoutMs = streamIdleTimeoutMs + TRANSPORT_GRACE_MS
  const outerHeadersTimeoutMs = watchdogTimeoutMs + OUTER_TRANSPORT_GRACE_MS
  const outerBodyTimeoutMs = watchdogTimeoutMs + OUTER_TRANSPORT_GRACE_MS

  return Object.freeze({
    firstOutputTimeoutMs,
    streamIdleTimeoutMs,
    watchdogTimeoutMs,
    sdkTimeoutMs: watchdogTimeoutMs,
    maxRetries,
    inner: Object.freeze({ headersTimeoutMs: innerHeadersTimeoutMs, bodyTimeoutMs: innerBodyTimeoutMs }),
    outer: Object.freeze({ headersTimeoutMs: outerHeadersTimeoutMs, bodyTimeoutMs: outerBodyTimeoutMs }),
    /**
     * This is already in the resolved shape DSH's llm-retry executor consumes
     * (the flattened policy, not the nested config spelling).
     *
     * `maxRetries: 0` is what turns a slow qwenwork request into a visible
     * failure for human takeover.  retryableCodes stays non-empty because the
     * public DSH retry schema requires at least one code; with zero retries it
     * does not retry anything.  Keeping only RATE_LIMIT here also means that
     * raising maxRetries later will never silently retry TIMEOUT/SERVER/TRANSPORT.
     */
    retryPolicy: Object.freeze({
      mode: 'normal',
      maxRetries,
      retryableCodes: Object.freeze(['RATE_LIMIT']),
      initialDelayMs: 500,
      maxDelayMs: 10_000,
      jitterRatio: 0.1,
    }),
  })
}

/** Fields the hand-built PiAiAdapter profile needs from the resolved guard policy. */
export function guardProfileFields(guard) {
  return {
    streamIdleTimeoutMs: guard.watchdogTimeoutMs,
    timeoutMs: guard.sdkTimeoutMs,
    retryPolicy: guard.retryPolicy,
  }
}

/**
 * Inject the plugin-owned Fetch into pi-ai's OpenAI-completions implementation.
 *
 * DSH's PiAiAdapter copies timeoutMs/signal into pi-ai, but does not pass a
 * profile fetch function. Wrapping the api object here keeps the override
 * local to this provider: no global dispatcher, no impact on DeepSeek or any
 * other route. Both entry points are wrapped because pi-ai's streamSimple
 * delegates to its local stream implementation rather than this object.
 */
export function withHardenedFetch(api, fetchImpl) {
  if (typeof fetchImpl !== 'function') return api
  const wrapped = Object.create(api)
  Object.defineProperties(wrapped, {
    stream: {
      enumerable: true,
      value: (model, context, options) => api.stream.call(api, model, context, { ...options, fetch: fetchImpl }),
    },
    streamSimple: {
      enumerable: true,
      value: (model, context, options) => api.streamSimple.call(api, model, context, { ...options, fetch: fetchImpl }),
    },
  })
  return wrapped
}

/** Human-facing deadline label used in errors and logs. */
export function describeSeconds(milliseconds) {
  const seconds = milliseconds / SECOND
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
}
