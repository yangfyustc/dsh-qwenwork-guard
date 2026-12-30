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
 * The guard covers timeouts, early stopping and the provider-owned retry
 * policy. DSH's built-in llm-retry executor owns the actual retries. The guard
 * does not change the qwenwork wire protocol, model catalog, credential
 * storage or settings UI.
 */

export const MILLISECOND = 1
export const SECOND = 1000

/** Stop waiting for the first useful model chunk. */
export const DEFAULT_FIRST_OUTPUT_TIMEOUT_MS = 180 * SECOND
/** Stop a stream that produces no decoded progress for this long after it starts. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 180 * SECOND
/**
 * Retry budget handed to DSH's step-level llm-retry executor. A value of five
 * retries means at most six provider attempts for one failed model step; a
 * zero value deliberately restores the old single-attempt behaviour.
 */
export const DEFAULT_MAX_RETRIES = 5
export const DEFAULT_RETRY_INITIAL_DELAY_MS = 500
export const DEFAULT_RETRY_MAX_DELAY_MS = 10_000
export const DEFAULT_RETRY_JITTER_RATIO = 0.1
export const MAX_RETRIES_LIMIT = 10

/**
 * Bounded continuation for a max-tokens turn that produced reasoning only.
 * It is on by default because the 131,072 output budget is still finite and a
 * stalled reasoning-only turn otherwise ends without any deliverable. Every
 * auto-continue is a freshly billed provider request, so the limit is small
 * and the resume message is the only extra input the plugin adds.
 */
export const DEFAULT_AUTO_CONTINUE_ENABLED = true
export const DEFAULT_AUTO_CONTINUE_MAX_ATTEMPTS = 2
export const MAX_AUTO_CONTINUE_ATTEMPTS = 5

/**
 * DSH's built-in normal-mode default. Every code here is transient; auth,
 * quota, malformed requests and context exhaustion stay terminal.
 */
export const DEFAULT_RETRYABLE_CODES = Object.freeze([
  'EMPTY_RESPONSE',
  'INVALID_TOOL_ARGUMENTS',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
])

/** Custom transports expire after the guard they protect, leaving time to return its error. */
export const TRANSPORT_GRACE_MS = 30 * SECOND
/** DSH's semantic stream watchdog sits above the plugin's own early-stop deadline. */
export const WATCHDOG_GRACE_MS = 60 * SECOND
/** The OpenAI SDK's request timeout sits at this watchdog; the outer transport sits above it. */
export const OUTER_TRANSPORT_GRACE_MS = 60 * SECOND

const MAX_BUDGET_MS = 60 * 60 * SECOND
const MAX_RETRY_DELAY_MS = 5 * 60 * SECOND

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
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES_LIMIT) {
    throw new TypeError('maxRetries must be an integer from 0 through ' + MAX_RETRIES_LIMIT)
  }
  const retryInitialDelayMs = config.retryInitialDelayMs === undefined
    ? DEFAULT_RETRY_INITIAL_DELAY_MS
    : config.retryInitialDelayMs
  if (!Number.isSafeInteger(retryInitialDelayMs) || retryInitialDelayMs < 100 || retryInitialDelayMs > 60 * SECOND) {
    throw new TypeError('retryInitialDelayMs must be an integer from 100 through 60000')
  }
  const retryMaxDelayMs = config.retryMaxDelayMs === undefined
    ? DEFAULT_RETRY_MAX_DELAY_MS
    : config.retryMaxDelayMs
  if (!Number.isSafeInteger(retryMaxDelayMs) || retryMaxDelayMs < SECOND || retryMaxDelayMs > MAX_RETRY_DELAY_MS) {
    throw new TypeError('retryMaxDelayMs must be an integer from 1000 through ' + MAX_RETRY_DELAY_MS)
  }
  if (retryInitialDelayMs > retryMaxDelayMs) {
    throw new TypeError('retryInitialDelayMs must not exceed retryMaxDelayMs')
  }
  const retryJitterRatio = config.retryJitterRatio === undefined
    ? DEFAULT_RETRY_JITTER_RATIO
    : config.retryJitterRatio
  if (typeof retryJitterRatio !== 'number' || !Number.isFinite(retryJitterRatio) || retryJitterRatio < 0 || retryJitterRatio > 0.5) {
    throw new TypeError('retryJitterRatio must be a number from 0 through 0.5')
  }
  // Diagnostics are opt-in. When omitted or false the plugin registers no
  // request-finish listener and creates no ledger file.
  const telemetryEnabled = config.telemetryEnabled === undefined ? false : config.telemetryEnabled
  if (typeof telemetryEnabled !== 'boolean') throw new TypeError('telemetryEnabled must be a boolean')
  const telemetryMaxBytes = config.telemetryMaxBytes === undefined ? 1024 * 1024 : config.telemetryMaxBytes
  if (!Number.isSafeInteger(telemetryMaxBytes) || telemetryMaxBytes < 512 || telemetryMaxBytes > 64 * 1024 * 1024) {
    throw new TypeError('telemetryMaxBytes must be an integer from 512 through 67108864')
  }
  const autoContinueEnabled = config.autoContinueEnabled === undefined
    ? DEFAULT_AUTO_CONTINUE_ENABLED
    : config.autoContinueEnabled
  if (typeof autoContinueEnabled !== 'boolean') throw new TypeError('autoContinueEnabled must be a boolean')
  const autoContinueMaxAttempts = config.autoContinueMaxAttempts === undefined
    ? DEFAULT_AUTO_CONTINUE_MAX_ATTEMPTS
    : config.autoContinueMaxAttempts
  if (!Number.isSafeInteger(autoContinueMaxAttempts) || autoContinueMaxAttempts < 0 || autoContinueMaxAttempts > MAX_AUTO_CONTINUE_ATTEMPTS) {
    throw new TypeError('autoContinueMaxAttempts must be an integer from 0 through ' + MAX_AUTO_CONTINUE_ATTEMPTS)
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
    retryInitialDelayMs,
    retryMaxDelayMs,
    retryJitterRatio,
    telemetryEnabled,
    telemetryMaxBytes,
    autoContinueEnabled,
    autoContinueMaxAttempts,
    inner: Object.freeze({ headersTimeoutMs: innerHeadersTimeoutMs, bodyTimeoutMs: innerBodyTimeoutMs }),
    outer: Object.freeze({ headersTimeoutMs: outerHeadersTimeoutMs, bodyTimeoutMs: outerBodyTimeoutMs }),
    /**
     * This is already in the resolved shape DSH's llm-retry executor consumes
     * (the flattened policy, not the nested config spelling).
     *
     * DSH retries the failed persisted step, not this HTTP attempt: the shim
     * still makes exactly one upstream call. A retry is another billed
     * provider request, and only transient codes are eligible. Any delay is
     * at most maxDelayMs; Retry-After is capped to that same bound so normal
     * mode never discards a retry solely because the server asked for longer.
     * The bounded retry-wait ceiling is maxRetries * maxDelayMs.
     */
    retryPolicy: Object.freeze({
      mode: 'normal',
      maxRetries,
      retryableCodes: DEFAULT_RETRYABLE_CODES,
      initialDelayMs: retryInitialDelayMs,
      maxDelayMs: retryMaxDelayMs,
      jitterRatio: retryJitterRatio,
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
