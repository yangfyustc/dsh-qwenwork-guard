/**
 * Local, metadata-only recovery ledger for the qwenwork route.
 *
 * DSH owns retry scheduling and stores the authoritative `llm/retry` events in
 * the session log. This file is deliberately smaller: one JSONL record per
 * provider HTTP attempt plus one per observed agent retry decision. It never
 * stores prompts, completions, tool arguments, headers, credentials or error
 * messages. The whole ledger rotates at a bounded size and telemetry failures
 * never fail a model request.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export const RECOVERY_LOG_FILENAME = '.qwenwork-recovery.jsonl'
export const RECOVERY_LEDGER_VERSION = 1
export const DEFAULT_RECOVERY_LOG_MAX_BYTES = 1024 * 1024

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const PROVIDER_ATTEMPT_OUTCOMES = new Set(['success', 'failed', 'cancelled'])
const AGENT_DECISION_OUTCOMES = new Set(['retry', 'terminal', 'cancelled'])

function token(value, fallback = 'unknown') {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : fallback
}

function statusCode(value) {
  return Number.isSafeInteger(value) && value >= 100 && value <= 599 ? value : null
}

function duration(value) {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function iso(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

/** Translate a DSH failure code into a stable, non-content-bearing class. */
export function errorClassOfFailureCode(code) {
  switch (code) {
    case 'TIMEOUT': return 'timeout'
    case 'TRANSPORT':
    case 'STREAM_CLOSED': return 'transport'
    case 'RATE_LIMIT': return 'rate_limit'
    case 'SERVER': return 'server'
    case 'QUOTA': return 'quota'
    case 'AUTH': return 'auth'
    case 'INVALID_REQUEST': return 'invalid_request'
    case 'EMPTY_RESPONSE': return 'empty_response'
    case 'INVALID_TOOL_ARGUMENTS': return 'invalid_tool_arguments'
    case 'MALFORMED_RESPONSE': return 'malformed_response'
    case 'ABORTED': return 'cancelled'
    default: return 'unknown'
  }
}

/** Classify an error thrown inside the provider without retaining its text. */
export function errorClassOfProviderError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const status = statusCode(error?.status)
  if (code === 'request_cancelled' || status === 499) return 'cancelled'
  if (error?.name === 'UpstreamWaitTimeoutError' || error?.phase === 'first-output' || error?.phase === 'stream-idle'
    || /(?:^|_)timeout(?:_|$)/.test(code)) return 'timeout'
  if (code === 'upstream_transport_error' || code === 'ECONNRESET' || code === 'UND_ERR_BODY_TIMEOUT') return 'transport'
  if (status === 401 || status === 403 || code === 'authentication_error') return 'auth'
  if (code === 'insufficient_quota') return 'quota'
  if (status === 429 || code === 'rate_limited') return 'rate_limit'
  if (status !== null && status >= 500) return 'server'
  if (status !== null && status >= 400) return 'invalid_request'
  return 'unknown'
}

/** The recovery phase is useful on its own; it is never derived from free text. */
export function phaseOfProviderFailure(error, outcome) {
  if (outcome === 'success') return 'completed'
  if (outcome === 'cancelled') return 'cancelled'
  if (error?.phase === 'first-output' || error?.phase === 'stream-idle') return error.phase
  const status = statusCode(error?.status)
  if (error?.code === 'upstream_transport_error') return 'transport'
  return status === null ? 'transport' : 'http'
}

/** Build the whitelisted shape for one provider HTTP attempt. */
export function providerAttemptRecord(input, now = new Date()) {
  const outcome = PROVIDER_ATTEMPT_OUTCOMES.has(input?.outcome) ? input.outcome : 'failed'
  const errorClass = outcome === 'success' ? 'none' : errorClassOfProviderError(input?.error)
  return {
    v: RECOVERY_LEDGER_VERSION,
    ts: iso(now),
    event: 'provider_attempt',
    phase: phaseOfProviderFailure(input?.error, outcome),
    outcome,
    errorClass,
    failureCode: outcome === 'success' ? null : token(input?.error?.code, null),
    statusCode: outcome === 'success' ? 200 : statusCode(input?.statusCode ?? input?.error?.status),
    attempt: 1,
    recovered: null,
    manualTakeover: null,
    nextRetryAt: null,
    model: token(input?.model, null),
    durationMs: duration(input?.durationMs),
  }
}

/**
 * Build the record for DSH's final retry decision on a qwenwork request.
 * `terminal` means DSH returned control instead of scheduling another try;
 * that is the one hand-off counted as a manual-takeover terminal event.
 */
export function retryDecisionRecord(input, now = new Date()) {
  const failure = input?.failure ?? {}
  const failureClass = errorClassOfFailureCode(token(failure.code, 'unknown'))
  const aborted = input?.signal?.aborted === true || failure.code === 'ABORTED' || failureClass === 'cancelled'
  let outcome
  if (aborted) outcome = 'cancelled'
  else if (input?.action?.kind === 'retry') outcome = 'retry'
  else outcome = 'terminal'
  if (!AGENT_DECISION_OUTCOMES.has(outcome)) throw new TypeError('unsupported recovery outcome')
  return {
    v: RECOVERY_LEDGER_VERSION,
    ts: iso(now),
    event: 'retry_decision',
    phase: 'agent-request-finish',
    outcome,
    errorClass: failureClass,
    failureCode: token(failure.code, 'unknown'),
    statusCode: statusCode(failure.status),
    attempt: null,
    recovered: outcome === 'retry' ? false : null,
    manualTakeover: outcome === 'terminal',
    nextRetryAt: null,
    providerRequestId: token(failure.requestId, null),
  }
}

/**
 * Observe one finished model-request attempt from DSH's `agent/request-finish`
 * waterfall and hand failed qwenwork attempts to the metadata-only ledger.
 *
 * `agent/request-finish` fires for every attempt, including successful ones.
 * A decision is meaningful only for the `error` and `aborted` finish reasons;
 * the `failure` facts live on `payload.reason.failure` and the route on
 * `payload.config.provider`. The action is DSH's final decision (already
 * resolved by downstream listeners such as `llm-retry`).
 *
 * @returns {boolean} whether a decision record was handed to the ledger.
 */
export function observeRequestFinish(telemetry, payload, action, provider = 'qwenwork') {
  const reason = payload?.reason
  if (payload?.config?.provider !== provider) return false
  if (reason?.kind !== 'error' && reason?.kind !== 'aborted') return false
  try {
    telemetry.retryDecision({
      failure: reason.failure,
      action,
      signal: payload.signal,
    })
    return true
  } catch {
    return false
  }
}

/**
 * Append-only metadata sink with one rotated sibling. Every public method
 * returns the written record or null; filesystem faults are swallowed so a
 * read-only home directory cannot turn a retryable provider failure into a
 * second, unrelated error.
 */
export function createRecoveryTelemetry(options = {}) {
  const {
    file,
    enabled = false,
    maxBytes = DEFAULT_RECOVERY_LOG_MAX_BYTES,
    now = () => new Date(),
  } = options
  if (typeof file !== 'string' || file.length === 0) throw new TypeError('recovery telemetry needs a file path')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 512) throw new TypeError('recovery telemetry maxBytes must be an integer of at least 512')
  const stamp = () => {
    const value = now()
    return value instanceof Date ? value : new Date(value)
  }
  const append = (record) => {
    if (!enabled) return null
    const line = JSON.stringify(record) + '\n'
    try {
      mkdirSync(dirname(file), { recursive: true })
      let size = 0
      try { size = statSync(file).size } catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
        const rotated = file + '.1'
        rmSync(rotated, { force: true })
        renameSync(file, rotated)
      }
      appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 })
      return record
    } catch {
      return null
    }
  }
  return {
    file,
    enabled,
    maxBytes,
    providerAttempt(input) {
      return append(providerAttemptRecord(input, stamp()))
    },
    retryDecision(input) {
      return append(retryDecisionRecord(input, stamp()))
    },
  }
}
