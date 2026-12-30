import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createRecoveryTelemetry,
  errorClassOfFailureCode,
  observeRequestFinish,
  providerAttemptRecord,
  retryDecisionRecord,
} from '../lib/telemetry.mjs'
import { resolveGuardOptions } from '../lib/resilience.mjs'
import { ProviderError, UpstreamWaitTimeoutError, errorResponse, retryAfterSeconds, upstreamError } from '../lib/errors.mjs'
import { chatResponse } from '../lib/chat.mjs'
import { FALLBACK_CATALOG } from '../lib/catalog.mjs'
import { createCatalog } from '../lib/catalog-store.mjs'
import { createShim } from '../lib/shim.mjs'

const WHEN = new Date('2026-12-21T03:00:00.000Z')
const runtime = { version: '2.1.0', releaseVersion: '2.1.0-26111906', wasmPath: 'unused-in-offline-test' }
const credentials = {
  type: 'oauth', access: 'offline-test-access-token', refresh: 'offline-test-refresh-token',
  uid: '42', machineId: 'offline-test-machine', name: 'Test', email: 'test@example.invalid',
  organizationId: '', expires: Date.now() + 3600_000,
}
const request = { model: 'deepseek-flash', messages: [{ role: 'user', content: 'offline telemetry test' }], max_tokens: 64, stream: true }
const selected = FALLBACK_CATALOG.get('deepseek-flash')
const stubSigner = async () => ({
  url: '/algo/api/v2/service/pro/sse/agent_chat_generation', headers: {}, body: 'signed-offline-body',
})
const frame = (body) => 'data: ' + JSON.stringify({ body: JSON.stringify(body) }) + '\n\n'
const chunk = (delta, finish_reason = null) => ({
  id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})

function temporaryHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qwenwork-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('provider failures map to stable metadata classes and phases without their message', () => {
  const cases = [
    [new UpstreamWaitTimeoutError('first-output', 180_000), 'timeout', 'first-output', 504],
    [new UpstreamWaitTimeoutError('stream-idle', 180_000), 'timeout', 'stream-idle', 504],
    [new ProviderError('connection transport: socket reset', 502, 'upstream_transport_error'), 'transport', 'transport', 502],
    [new ProviderError('slow down', 429, 'rate_limited'), 'rate_limit', 'http', 429],
    [new ProviderError('quota spent', 429, 'insufficient_quota'), 'quota', 'http', 429],
    [new ProviderError('sign in again', 401, 'authentication_error'), 'auth', 'http', 401],
    [new ProviderError('bad request', 400, 'invalid_request_error'), 'invalid_request', 'http', 400],
    [new ProviderError('upstream 503', 503, 'upstream_error'), 'server', 'http', 503],
    [new ProviderError('cancelled', 499, 'request_cancelled'), 'cancelled', 'cancelled', 499],
  ]
  for (const [error, errorClass, phase, statusCode] of cases) {
    const record = providerAttemptRecord({ outcome: error.status === 499 ? 'cancelled' : 'failed', error, model: 'deepseek-flash', durationMs: 42 }, WHEN)
    assert.equal(record.errorClass, errorClass, error.code)
    assert.equal(record.phase, phase, error.code)
    assert.equal(record.statusCode, statusCode, error.code)
    assert.equal(record.attempt, 1)
    assert.equal(record.manualTakeover, null, 'only a DSH terminal decision counts a hand-off')
  }
  const success = providerAttemptRecord({ outcome: 'success', model: 'deepseek-flash', statusCode: 200, durationMs: 15 }, WHEN)
  assert.equal(success.errorClass, 'none')
  assert.equal(success.phase, 'completed')
  assert.equal(success.statusCode, 200)
  assert.equal(success.failureCode, null)
  for (const field of ['ts', 'phase', 'errorClass', 'statusCode', 'attempt', 'recovered', 'manualTakeover', 'nextRetryAt']) {
    assert.ok(Object.hasOwn(success, field), 'ledger record must expose ' + field)
  }
  assert.equal(errorClassOfFailureCode('TRANSPORT'), 'transport')
  assert.equal(errorClassOfFailureCode('TIMEOUT'), 'timeout')
  assert.equal(errorClassOfFailureCode('QUOTA'), 'quota')
  assert.equal(errorClassOfFailureCode('made-up'), 'unknown')
})

test('plain 429 stays retryable rate limiting while an explicit quota signal remains permanent', () => {
  const limited = upstreamError('{"error":{"message":"too many requests"}}', 429)
  assert.equal(limited.status, 429)
  assert.equal(limited.code, 'rate_limited')
  const quota = upstreamError('{"error":{"message":"积分已用尽"}}', 429)
  assert.equal(quota.status, 429)
  assert.equal(quota.code, 'insufficient_quota')
})

test('the restored policy hands DSH six total attempts with a 50 second retry-wait ceiling', () => {
  const { retryPolicy } = resolveGuardOptions()
  assert.equal(retryPolicy.mode, 'normal')
  assert.equal(retryPolicy.maxRetries + 1, 6, 'one initial attempt plus five retries')
  assert.equal(retryPolicy.maxRetries * retryPolicy.maxDelayMs, 50_000, 'every possible retry delay is capped')
  const nominalBaseDelays = Array.from({ length: retryPolicy.maxRetries }, (_, index) =>
    Math.min(retryPolicy.maxDelayMs, retryPolicy.initialDelayMs * 2 ** index))
  assert.deepEqual(nominalBaseDelays, [500, 1000, 2000, 4000, 8000])
  assert.equal(nominalBaseDelays.reduce((a, b) => a + b, 0), 15_500, 'without a larger valid provider Retry-After')
  for (const code of ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']) {
    assert.ok(retryPolicy.retryableCodes.includes(code))
  }
  for (const code of ['AUTH', 'QUOTA', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'ABORTED']) {
    assert.ok(!retryPolicy.retryableCodes.includes(code))
  }
})

test('whitelisted ledger records drop secrets, prompts, messages and unsafe identifiers', () => {
  const canary = 'Bearer top-secret-token USER_PROMPT_SECRET sk-live-do-not-store'
  const unsafe = new ProviderError(canary, 502, canary)
  const attempt = providerAttemptRecord({ outcome: 'failed', error: unsafe, model: canary, durationMs: -1 }, WHEN)
  const retry = retryDecisionRecord({
    failure: { code: 'SERVER', status: 502, message: canary, requestId: canary },
    action: { kind: 'retry', message: canary }, signal: new AbortController().signal,
  }, WHEN)
  for (const record of [attempt, retry]) {
    const serialized = JSON.stringify(record)
    assert.ok(!serialized.includes('top-secret-token'))
    assert.ok(!serialized.includes('USER_PROMPT_SECRET'))
    assert.ok(!serialized.includes('sk-live'))
    assert.equal(record.attempt, record.event === 'provider_attempt' ? 1 : null)
  }
  assert.equal(attempt.model, null)
  assert.equal(attempt.failureCode, null)
  assert.equal(attempt.durationMs, null)
  assert.equal(retry.providerRequestId, null)
  assert.equal(retry.outcome, 'retry')
  assert.equal(retry.manualTakeover, false)
  assert.equal(retry.recovered, false)
})

test('only a terminal DSH decision is a manual-takeover hand-off; retry and cancellation are not', () => {
  const failure = { code: 'SERVER', status: 504, message: 'must not be copied' }
  const retry = retryDecisionRecord({ failure, action: { kind: 'retry' } }, WHEN)
  assert.equal(retry.outcome, 'retry')
  assert.equal(retry.manualTakeover, false)
  const terminal = retryDecisionRecord({ failure, action: undefined }, WHEN)
  assert.equal(terminal.outcome, 'terminal')
  assert.equal(terminal.manualTakeover, true)
  assert.equal(terminal.errorClass, 'server')
  assert.equal(terminal.statusCode, 504)
  assert.equal(terminal.nextRetryAt, null)
  const abortedController = new AbortController()
  abortedController.abort()
  const cancelled = retryDecisionRecord({ failure, action: undefined, signal: abortedController.signal }, WHEN)
  assert.equal(cancelled.outcome, 'cancelled')
  assert.equal(cancelled.manualTakeover, false)
  assert.equal(retryDecisionRecord({ failure: { code: 'ABORTED' }, action: undefined }, WHEN).outcome, 'cancelled')
})

test('agent/request-finish observer records only failed qwenwork attempts', () => {
  const recorded = []
  const telemetry = { retryDecision: (input) => { recorded.push(input); return input } }
  const failure = { code: 'SERVER', status: 504, message: 'must not be copied' }
  const base = {
    config: { provider: 'qwenwork', model: 'deepseek-flash' },
    signal: new AbortController().signal,
  }

  assert.equal(observeRequestFinish(telemetry, { ...base, reason: { kind: 'stop' } }, undefined), false)
  assert.equal(observeRequestFinish(telemetry, { ...base, reason: { kind: 'tool-calls' } }, undefined), false)
  assert.equal(observeRequestFinish(telemetry, { ...base, reason: { kind: 'max-tokens', maxTokens: 32 } }, undefined), false)
  assert.equal(observeRequestFinish(telemetry, {
    ...base,
    config: { provider: 'deepseek', model: 'deepseek-chat' },
    reason: { kind: 'error', failure },
  }, undefined), false)
  assert.equal(recorded.length, 0, 'successful attempts and other providers never reach the ledger')

  assert.equal(observeRequestFinish(telemetry, {
    ...base,
    reason: { kind: 'error', failure },
  }, { kind: 'retry' }), true)
  assert.equal(recorded[0].failure, failure)
  assert.deepEqual(recorded[0].action, { kind: 'retry' })
  assert.equal(recorded[0].signal, base.signal)
  const retry = retryDecisionRecord(recorded[0], WHEN)
  assert.equal(retry.outcome, 'retry')
  assert.equal(retry.phase, 'agent-request-finish')
  assert.equal(retry.manualTakeover, false)

  assert.equal(observeRequestFinish(telemetry, {
    ...base,
    reason: { kind: 'error', failure },
  }, undefined), true)
  assert.equal(retryDecisionRecord(recorded[1], WHEN).outcome, 'terminal')
  assert.equal(retryDecisionRecord(recorded[1], WHEN).manualTakeover, true)

  const aborted = new AbortController()
  aborted.abort()
  assert.equal(observeRequestFinish(telemetry, {
    ...base,
    signal: aborted.signal,
    reason: { kind: 'aborted', failure: { code: 'ABORTED' } },
  }, undefined), true)
  assert.equal(retryDecisionRecord(recorded[2], WHEN).outcome, 'cancelled')
  assert.equal(retryDecisionRecord(recorded[2], WHEN).manualTakeover, false)

  assert.equal(observeRequestFinish({
    retryDecision() { throw new Error('ledger construction must never escape') },
  }, { ...base, reason: { kind: 'error', failure } }, { kind: 'retry' }), false)
})

test('the local JSONL ledger is append-only, metadata-only, bounded and fail-open', (t) => {
  const dir = temporaryHome(t)
  const file = join(dir, '.qwenwork-recovery.jsonl')
  const telemetry = createRecoveryTelemetry({ file, enabled: true, maxBytes: 650, now: () => WHEN })
  const secret = new ProviderError('Bearer must-not-land-in-ledger', 504, 'upstream_first_output_timeout')
  assert.ok(telemetry.providerAttempt({ outcome: 'failed', error: secret, model: 'deepseek-flash', durationMs: 100 }))
  assert.ok(telemetry.retryDecision({ failure: { code: 'SERVER', status: 504, message: 'secret body' }, action: { kind: 'retry' } }))
  assert.ok(telemetry.providerAttempt({ outcome: 'success', model: 'deepseek-flash', durationMs: 80 }))
  assert.ok(telemetry.retryDecision({ failure: { code: 'SERVER', status: 504, message: 'secret body' }, action: undefined }))
  const rotated = file + '.1'
  assert.ok(existsSync(rotated), 'at least one old segment is kept after crossing the cap')
  assert.ok(statSync(file).size <= 650)
  assert.ok(statSync(rotated).size <= 650)
  const records = [rotated, file].flatMap((path) => readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse))
  assert.ok(records.length >= 2 && records.length <= 4, 'only the current and one previous bounded segment remain')
  assert.equal(existsSync(file + '.2'), false, 'rotation never creates an unbounded chain of segments')
  assert.equal(records.filter((record) => record.manualTakeover === true).length, 1)
  for (const record of records) {
    assert.equal(record.v, 1)
    assert.equal(record.ts, WHEN.toISOString())
    assert.ok(!JSON.stringify(record).includes('must-not-land'))
    assert.ok(!JSON.stringify(record).includes('secret body'))
    for (const key of ['event', 'phase', 'errorClass', 'statusCode', 'attempt', 'recovered', 'manualTakeover', 'nextRetryAt']) {
      assert.ok(Object.hasOwn(record, key))
    }
  }
  const disabledFile = join(dir, 'disabled.jsonl')
  const disabled = createRecoveryTelemetry({ file: disabledFile, enabled: false })
  assert.equal(disabled.providerAttempt({ outcome: 'success', model: 'deepseek-flash' }), null)
  assert.equal(existsSync(disabledFile), false)
  const blockedFile = join(dir, 'not-a-file')
  mkdirSync(blockedFile)
  assert.equal(createRecoveryTelemetry({ file: blockedFile, enabled: true }).providerAttempt({ outcome: 'success' }), null, 'a ledger fault never throws')
})

test('Retry-After is capped to the configured DSH backoff bound and forwarded by the shim', async (t) => {
  const limited = new ProviderError('slow down', 429, 'rate_limited')
  assert.equal(retryAfterSeconds(10_000), 10)
  assert.equal(errorResponse(limited, { maxDelayMs: 1_000 }).headers.get('retry-after'), '1')
  assert.ok(Number(errorResponse(limited).headers.get('retry-after')) * 1000 <= 10_000)

  const shim = createShim({
    store: { async resolve() { return credentials } },
    catalog: createCatalog({}),
    runtimeProvider: () => runtime,
    signer: stubSigner,
    retryMaxDelayMs: 1_000,
    firstOutputTimeoutMs: 5_000,
    streamIdleTimeoutMs: 5_000,
    fetchImpl: async () => new Response('{"message":"too many requests"}', {
      status: 429, headers: { 'content-type': 'application/json' },
    }),
  })
  await shim.ready
  t.after(() => shim.close())
  const response = await fetch(shim.baseUrl() + '/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + shim.secret(), 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), '1')
  const payload = await response.json()
  assert.equal(payload.error.code, 'rate_limited')
})

test('chatResponse records one failed timed-out provider attempt without starting an in-call retry', async () => {
  let calls = 0
  const events = []
  const fetchImpl = (url, init) => {
    calls++
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    })
  }
  await assert.rejects(chatResponse(request, credentials, runtime, {
    selected, signer: stubSigner, fetchImpl, firstOutputTimeoutMs: 50, streamIdleTimeoutMs: 500,
    telemetry: { providerAttempt: (input) => events.push(providerAttemptRecord(input, WHEN)) },
  }), (error) => error.code === 'upstream_first_output_timeout')
  assert.equal(calls, 1, 'provider policy is for DSH llm-retry; the shim must not retry underneath it')
  assert.equal(events.length, 1)
  assert.equal(events[0].outcome, 'failed')
  assert.equal(events[0].errorClass, 'timeout')
  assert.equal(events[0].statusCode, 504)
  assert.equal(events[0].phase, 'first-output')
  assert.equal(events[0].model, 'deepseek-flash')
})

test('chatResponse records success only after a complete stream and records caller cancellation', async (t) => {
  let calls = 0
  const completedEvents = []
  const completing = async () => {
    calls++
    return new Response(
      frame(chunk({ role: 'assistant', content: 'hello' })) + frame(chunk({}, 'stop')) + 'data: {"body":"[DONE]"}\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )
  }
  const response = await chatResponse(request, credentials, runtime, {
    selected, signer: stubSigner, fetchImpl: completing, firstOutputTimeoutMs: 500, streamIdleTimeoutMs: 500,
    telemetry: { providerAttempt: (input) => completedEvents.push(providerAttemptRecord(input, WHEN)) },
  })
  assert.equal(completedEvents.length, 0, 'headers alone are not a completed attempt')
  assert.match(await response.text(), /hello/)
  assert.equal(calls, 1)
  assert.equal(completedEvents.length, 1)
  assert.equal(completedEvents[0].outcome, 'success')
  assert.equal(completedEvents[0].phase, 'completed')
  assert.equal(completedEvents[0].statusCode, 200)

  const cancelledEvents = []
  let upstreamSignal
  const controller = new AbortController()
  const pending = chatResponse(request, credentials, runtime, {
    selected, signer: stubSigner, signal: controller.signal, firstOutputTimeoutMs: 5_000, streamIdleTimeoutMs: 5_000,
    telemetry: { providerAttempt: (input) => cancelledEvents.push(providerAttemptRecord(input, WHEN)) },
    fetchImpl: (url, init) => {
      upstreamSignal = init.signal
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
    },
  })
  await delay(15)
  controller.abort(new Error('offline caller cancelled'))
  await assert.rejects(pending)
  assert.equal(upstreamSignal.aborted, true, 'the caller signal reaches the upstream fetch')
  assert.equal(cancelledEvents.length, 1)
  assert.equal(cancelledEvents[0].outcome, 'cancelled')
  assert.equal(cancelledEvents[0].errorClass, 'cancelled')
  assert.equal(cancelledEvents[0].statusCode, 499)
})

test('an error after partial streaming output is reported once and never replay-launched by chatResponse', async () => {
  let calls = 0
  const events = []
  const fetchImpl = async () => {
    calls++
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame(chunk({ role: 'assistant', content: 'partial ' }))))
        setTimeout(() => controller.error(new Error('offline connection reset after commit')), 15)
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const response = await chatResponse(request, credentials, runtime, {
    selected, signer: stubSigner, fetchImpl, firstOutputTimeoutMs: 500, streamIdleTimeoutMs: 500,
    telemetry: { providerAttempt: (input) => events.push(providerAttemptRecord(input, WHEN)) },
  })
  const text = await response.text()
  assert.match(text, /partial /)
  assert.match(text, /upstream_transport_error/)
  assert.equal(calls, 1)
  assert.equal(events.length, 1)
  assert.equal(events[0].outcome, 'failed')
  assert.equal(events[0].errorClass, 'transport')
})

test('diagnostics default to off: no listener work, no file and no directory', (t) => {
  const dir = temporaryHome(t)
  const file = join(dir, 'nested', '.qwenwork-recovery.jsonl')
  const telemetry = createRecoveryTelemetry({ file })
  assert.equal(telemetry.enabled, false, 'omitting telemetryEnabled keeps diagnostics off')
  assert.equal(telemetry.retryDecision({
    failure: { code: 'SERVER', status: 502, message: 'offline' },
    action: { kind: 'terminal' },
    signal: new AbortController().signal,
  }), null)
  assert.equal(telemetry.providerAttempt({ outcome: 'success', model: 'deepseek-flash', statusCode: 200, durationMs: 5 }), null)
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(join(dir, 'nested')), false, 'no ledger directory may be created while diagnostics are off')

  const enabled = createRecoveryTelemetry({ file, enabled: true })
  assert.ok(enabled.retryDecision({
    failure: { code: 'SERVER', status: 502, message: 'offline' },
    action: { kind: 'terminal' },
    signal: new AbortController().signal,
  }) !== null)
  assert.equal(existsSync(file), true)
})
