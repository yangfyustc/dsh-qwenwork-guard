import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createNodeFetch, TransportTimeoutError } from '../lib/transport.mjs'
import {
  resolveGuardOptions,
  guardProfileFields,
  withHardenedFetch,
  DEFAULT_FIRST_OUTPUT_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_AUTO_CONTINUE_ENABLED,
  DEFAULT_AUTO_CONTINUE_MAX_ATTEMPTS,
  MAX_AUTO_CONTINUE_ATTEMPTS,
} from '../lib/resilience.mjs'
import { chatResponse } from '../lib/chat.mjs'
import {
  ProviderError,
  UpstreamWaitTimeoutError,
  normalizeUpstreamError,
} from '../lib/errors.mjs'
import { createShim } from '../lib/shim.mjs'
import { createCatalog } from '../lib/catalog-store.mjs'
import { FALLBACK_CATALOG } from '../lib/catalog.mjs'
import { GATEWAY } from '../lib/constants.mjs'

const runtime = { version: '2.1.0', releaseVersion: '2.1.0-26111906', wasmPath: 'unused-in-offline-test' }
const credentials = {
  type: 'oauth',
  access: 'offline-test-access-token',
  refresh: 'offline-test-refresh-token',
  uid: '42',
  machineId: 'offline-test-machine',
  name: 'Test',
  email: 'test@example.invalid',
  organizationId: '',
  expires: Date.now() + 3600_000,
}

const frame = (body) => 'data: ' + JSON.stringify({ body: JSON.stringify(body) }) + '\n\n'
const done = 'data: {"body":"[DONE]"}\n\ndata: {"timing":25}\n\n'
const chunk = (delta, finish_reason = null) => ({
  id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})
const encoder = new TextEncoder()
const stubSigner = async () => ({
  url: '/algo/api/v2/service/pro/sse/agent_chat_generation',
  headers: {},
  body: 'signed-offline-body',
})
const request = { model: 'deepseek-flash', messages: [{ role: 'user', content: '你好' }], max_tokens: 64, stream: true }
const selected = FALLBACK_CATALOG.get('deepseek-flash')

async function waitUntil(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition was not reached within ' + timeoutMs + 'ms')
    await delay(5)
  }
}

async function localServer(t, handler) {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  })
  return 'http://127.0.0.1:' + server.address().port
}

test('guard defaults keep 180 s early stops below DSH and both explicit transports', () => {
  const guard = resolveGuardOptions()
  assert.equal(DEFAULT_FIRST_OUTPUT_TIMEOUT_MS, 180_000)
  assert.equal(DEFAULT_STREAM_IDLE_TIMEOUT_MS, 180_000)
  assert.equal(guard.firstOutputTimeoutMs, 180_000)
  assert.equal(guard.streamIdleTimeoutMs, 180_000)
  assert.equal(guard.maxRetries, 5)
  assert.equal(guard.retryInitialDelayMs, 500)
  assert.equal(guard.retryMaxDelayMs, 10_000)
  assert.equal(guard.retryJitterRatio, 0.1)
  assert.equal(guard.telemetryEnabled, false, 'diagnostics are opt-in')
  assert.equal(DEFAULT_AUTO_CONTINUE_ENABLED, true, 'bounded auto-continue is on by default')
  assert.equal(DEFAULT_AUTO_CONTINUE_MAX_ATTEMPTS, 2)
  assert.equal(MAX_AUTO_CONTINUE_ATTEMPTS, 5)
  assert.equal(guard.autoContinueEnabled, true)
  assert.equal(guard.autoContinueMaxAttempts, 2)
  assert.equal(guard.inner.headersTimeoutMs, 210_000)
  assert.equal(guard.inner.bodyTimeoutMs, 210_000)
  assert.equal(guard.watchdogTimeoutMs, 240_000)
  assert.equal(guard.sdkTimeoutMs, 240_000)
  assert.equal(guard.outer.headersTimeoutMs, 300_000)
  assert.equal(guard.outer.bodyTimeoutMs, 300_000)
  assert.ok(guard.firstOutputTimeoutMs < guard.inner.headersTimeoutMs)
  assert.ok(guard.inner.headersTimeoutMs < guard.watchdogTimeoutMs)
  assert.ok(guard.watchdogTimeoutMs <= guard.outer.headersTimeoutMs)
  assert.deepEqual(guardProfileFields(guard), {
    streamIdleTimeoutMs: 240_000,
    timeoutMs: 240_000,
    retryPolicy: guard.retryPolicy,
  })
})

test('guard retry policy uses the resolved DSH shape with bounded normal-mode retries', () => {
  const { retryPolicy } = resolveGuardOptions()
  assert.deepEqual(retryPolicy, {
    mode: 'normal',
    maxRetries: 5,
    retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
    initialDelayMs: 500,
    maxDelayMs: 10_000,
    jitterRatio: 0.1,
  })
  assert.equal(resolveGuardOptions({ maxRetries: 2 }).retryPolicy.maxRetries, 2)
  for (const transient of ['TIMEOUT', 'TRANSPORT', 'SERVER', 'RATE_LIMIT', 'EMPTY_RESPONSE']) {
    assert.ok(resolveGuardOptions({ maxRetries: 2 }).retryPolicy.retryableCodes.includes(transient))
  }
  for (const terminal of ['AUTH', 'QUOTA', 'INVALID_REQUEST', 'ABORTED']) {
    assert.ok(!resolveGuardOptions({ maxRetries: 2 }).retryPolicy.retryableCodes.includes(terminal))
  }
  assert.equal(resolveGuardOptions({ maxRetries: 0 }).retryPolicy.maxRetries, 0, 'single-attempt mode remains opt-in')
  const tuned = resolveGuardOptions({ maxRetries: 3, retryInitialDelayMs: 1000, retryMaxDelayMs: 5000, retryJitterRatio: 0 })
  assert.deepEqual({ ...tuned.retryPolicy }, {
    mode: 'normal', maxRetries: 3,
    retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
    initialDelayMs: 1000, maxDelayMs: 5000, jitterRatio: 0,
  })
  assert.throws(() => resolveGuardOptions({ firstOutputTimeoutMs: 0 }), /positive integer/)
  assert.throws(() => resolveGuardOptions({ maxRetries: -1 }), /maxRetries/)
  assert.throws(() => resolveGuardOptions({ maxRetries: 11 }), /maxRetries/)
  assert.throws(() => resolveGuardOptions({ retryInitialDelayMs: 99 }), /retryInitialDelayMs/)
  assert.throws(() => resolveGuardOptions({ retryInitialDelayMs: 20_000, retryMaxDelayMs: 10_000 }), /must not exceed/)
  assert.throws(() => resolveGuardOptions({ retryMaxDelayMs: 999 }), /retryMaxDelayMs/)
  assert.throws(() => resolveGuardOptions({ retryJitterRatio: 0.6 }), /retryJitterRatio/)
  assert.throws(() => resolveGuardOptions({ telemetryEnabled: 'yes' }), /telemetryEnabled/)
  assert.throws(() => resolveGuardOptions({ telemetryMaxBytes: 1 }), /telemetryMaxBytes/)
  assert.throws(() => resolveGuardOptions({ autoContinueEnabled: 'yes' }), /autoContinueEnabled/)
  assert.throws(() => resolveGuardOptions({ autoContinueMaxAttempts: -1 }), /autoContinueMaxAttempts/)
  assert.throws(() => resolveGuardOptions({ autoContinueMaxAttempts: 6 }), /autoContinueMaxAttempts/)
  assert.throws(() => resolveGuardOptions({ autoContinueMaxAttempts: 1.5 }), /autoContinueMaxAttempts/)
  assert.deepEqual(
    {
      enabled: resolveGuardOptions({ autoContinueEnabled: false }).autoContinueEnabled,
      attempts: resolveGuardOptions({ autoContinueMaxAttempts: 0 }).autoContinueMaxAttempts,
    },
    { enabled: false, attempts: 0 },
    'both disabling spellings are accepted',
  )
  assert.throws(() => resolveGuardOptions({ watchdogTimeoutMs: 180_000 }), /greater than/)
})

test('the bundle patch only configures the guard and leaves diagnostics and compaction alone', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  // Remove comments before asserting what the bundle actually configures.
  const active = patch.split('\n').map((line) => line.replace(/#.*$/, '')).filter((line) => line.trim() !== '').join('\n')
  for (const expected of [
    'firstOutputTimeoutMs: 180000',
    'streamIdleTimeoutMs: 180000',
    'maxRetries: 5',
    'retryInitialDelayMs: 500',
    'retryMaxDelayMs: 10000',
    'retryJitterRatio: 0.1',
    'autoContinueEnabled: true',
    'autoContinueMaxAttempts: 2',
  ]) assert.ok(active.includes(expected), 'bundle patch must contain ' + expected)
  assert.match(active, /- insert:\n\s+- id: dsh-qwenwork-guard\n\s+name: dsh-qwenwork-guard/)
  // 0.7.1 still deliberately leaves policy for DSH's own subsystems alone:
  // diagnostics are opt-in and compaction is applied from the settings card.
  for (const removed of [
    'telemetryEnabled',
    'telemetryMaxBytes',
    'compaction-basic',
    'modelPolicies',
    'command-compact',
    'thresholdRatio',
    'retainRatio',
    'summarizationModel',
  ]) assert.ok(!active.includes(removed), 'bundle patch must not configure ' + removed)
})

test('the wrapped pi-ai api injects the owned fetch into both stream entry points only', () => {
  const calls = []
  const base = {
    unrelated: 'kept',
    stream(model, context, options) { calls.push(['stream', model.id, options]); return 'stream-result' },
    streamSimple(model, context, options) { calls.push(['streamSimple', model.id, options]); return 'simple-result' },
  }
  const ownedFetch = () => {}
  const wrapped = withHardenedFetch(base, ownedFetch)
  assert.equal(wrapped.unrelated, 'kept')
  assert.equal(base.stream === wrapped.stream, false, 'the base api must not be mutated')
  assert.notEqual(wrapped, base)
  const originalSignal = new AbortController().signal
  assert.equal(wrapped.stream({ id: 'm' }, {}, { signal: originalSignal, maxRetries: 0 }), 'stream-result')
  assert.equal(wrapped.streamSimple({ id: 'm' }, {}, { signal: originalSignal }), 'simple-result')
  assert.equal(calls[0][0], 'stream')
  assert.equal(calls[1][0], 'streamSimple')
  for (const [, id, options] of calls) {
    assert.equal(id, 'm')
    assert.equal(options.fetch, ownedFetch)
    assert.equal(options.signal, originalSignal)
  }
  assert.equal(calls[0][2].maxRetries, 0, 'existing pi-ai request options must survive wrapping')
  assert.equal(withHardenedFetch(base, undefined), base, 'non-hardened callers keep the standard pi-ai api')
})

test('normalizeUpstreamError turns both undici timer codes into a clear manual-takeover failure', () => {
  const headers = normalizeUpstreamError(Object.assign(new TypeError('fetch failed'), {
    cause: new TransportTimeoutError('headers', 210_000),
  }), { firstOutputTimeoutMs: 180_000, streamIdleTimeoutMs: 180_000 })
  assert.ok(headers instanceof UpstreamWaitTimeoutError)
  assert.equal(headers.status, 504)
  assert.equal(headers.code, 'upstream_first_output_timeout')
  assert.match(headers.message, /180 秒/)
  assert.match(headers.message, /timeout/)
  assert.match(headers.message, /自动重试/)
  assert.match(headers.message, /人工接管/)

  const body = normalizeUpstreamError(Object.assign(new TypeError('fetch failed'), {
    cause: new TransportTimeoutError('body', 210_000),
  }), { firstOutputTimeoutMs: 180_000, streamIdleTimeoutMs: 180_000 })
  assert.equal(body.code, 'upstream_stream_idle_timeout')
  assert.match(body.message, /人工接管/)

  const network = normalizeUpstreamError(Object.assign(new TypeError('fetch failed', {
    cause: Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
  })))
  assert.equal(network.code, 'upstream_transport_error')
  assert.equal(network.status, 502)
  assert.match(network.message, /ECONNRESET/)
  assert.match(network.message, /connection transport/)
  assert.match(network.message, /自动重试/)
})

test('nodeFetch streams HTTP responses with explicit timers and no dependency on global fetch', async (t) => {
  const base = await localServer(t, (req, res) => {
    let body = ''
    req.on('data', (data) => { body += data })
    req.on('end', () => {
      assert.equal(req.method, 'POST')
      assert.equal(body, '{"hello":"world"}')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: first\n\n')
      setTimeout(() => res.end('data: second\n\n'), 15)
    })
  })
  const nodeFetch = createNodeFetch({ headersTimeoutMs: 1000, bodyTimeoutMs: 1000 })
  t.after(() => nodeFetch.close())
  const response = await nodeFetch(base + '/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"hello":"world"}',
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  assert.equal(await response.text(), 'data: first\n\ndata: second\n\n')
})

test('chatResponse streams through the real nodeFetch transport and normalizes its transport timeout', async (t) => {
  let stalledSocketClosed = false
  const base = await localServer(t, (req, res) => {
    if (req.url === '/ok') {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(frame(chunk({ role: 'assistant', content: 'ok' })))
        setTimeout(() => res.end(frame(chunk({}, 'stop')) + done), 15)
      })
      return
    }
    res.on('close', () => { if (!res.writableEnded) stalledSocketClosed = true })
  })
  const okTransport = createNodeFetch({ headersTimeoutMs: 1000, bodyTimeoutMs: 1000 })
  const shortHeaders = createNodeFetch({ headersTimeoutMs: 40, bodyTimeoutMs: 1000 })
  t.after(() => { okTransport.close(); shortHeaders.close() })
  const ok = await chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: (url, init) => okTransport(base + '/ok', init),
    firstOutputTimeoutMs: 500,
    streamIdleTimeoutMs: 500,
  })
  assert.equal(ok.status, 200)
  assert.match(await ok.text(), /"content":"ok"/)

  await assert.rejects(chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: (url, init) => shortHeaders(base + '/stalled', init),
    firstOutputTimeoutMs: 500,
    streamIdleTimeoutMs: 500,
  }), (error) => {
    assert.ok(error instanceof UpstreamWaitTimeoutError)
    assert.equal(error.code, 'upstream_first_output_timeout')
    assert.doesNotMatch(error.message, /UND_ERR_HEADERS_TIMEOUT/)
    return true
  })
  await waitUntil(() => stalledSocketClosed)
})

test('nodeFetch exposes the undici-shaped headers timeout and destroys the socket', async (t) => {
  let closedBeforeEnd = false
  const base = await localServer(t, (req, res) => {
    res.on('close', () => { if (!res.writableEnded) closedBeforeEnd = true })
    // Deliberately never send headers.
  })
  const nodeFetch = createNodeFetch({ headersTimeoutMs: 50, bodyTimeoutMs: 1000 })
  t.after(() => nodeFetch.close())
  await assert.rejects(nodeFetch(base + '/never-headers', { method: 'POST', body: 'x' }), (error) => {
    assert.equal(error.name, 'TypeError')
    assert.equal(error.message, 'fetch failed')
    assert.equal(error.cause.code, 'UND_ERR_HEADERS_TIMEOUT')
    assert.ok(error.cause instanceof TransportTimeoutError)
    return true
  })
  await waitUntil(() => closedBeforeEnd)
})

test('nodeFetch body timeout is an inactivity timer after headers, not a total response deadline', async (t) => {
  const base = await localServer(t, (req, res) => {
    if (req.url === '/healthy') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('a')
      setTimeout(() => res.write('b'), 30)
      setTimeout(() => res.end('c'), 60)
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.write('hello')
    // Never finish the body.
  })
  const healthy = createNodeFetch({ headersTimeoutMs: 500, bodyTimeoutMs: 80 })
  const stalled = createNodeFetch({ headersTimeoutMs: 500, bodyTimeoutMs: 60 })
  t.after(() => { healthy.close(); stalled.close() })
  assert.equal(await (await healthy(base + '/healthy')).text(), 'abc')
  const response = await stalled(base + '/stalled')
  assert.equal(response.status, 200)
  await assert.rejects(response.text(), (error) => {
    assert.equal(error.name, 'TypeError')
    assert.equal(error.message, 'fetch failed')
    assert.equal(error.cause.code, 'UND_ERR_BODY_TIMEOUT')
    return true
  })
})

test('aborting nodeFetch destroys the underlying request and rejects with the caller reason', async (t) => {
  let closedBeforeEnd = false
  const base = await localServer(t, (req, res) => {
    res.on('close', () => { if (!res.writableEnded) closedBeforeEnd = true })
  })
  const nodeFetch = createNodeFetch({ headersTimeoutMs: 5000, bodyTimeoutMs: 5000 })
  t.after(() => nodeFetch.close())
  const controller = new AbortController()
  const reason = new Error('offline manual cancel')
  const pending = nodeFetch(base + '/abort', { signal: controller.signal })
  setTimeout(() => controller.abort(reason), 25)
  await assert.rejects(pending, (error) => error === reason)
  await waitUntil(() => closedBeforeEnd)
})

test('chatResponse first-output timeout aborts the upstream and names the phase', async () => {
  let upstreamAbortReason
  const neverAnswers = (url, init) => new Promise((resolve, reject) => {
    const abort = () => { upstreamAbortReason = init.signal.reason; reject(init.signal.reason) }
    if (init.signal.aborted) abort()
    else init.signal.addEventListener('abort', abort, { once: true })
  })
  await assert.rejects(chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: neverAnswers,
    firstOutputTimeoutMs: 60,
    streamIdleTimeoutMs: 500,
  }), (error) => {
    assert.ok(error instanceof UpstreamWaitTimeoutError)
    assert.equal(error.phase, 'first-output')
    assert.equal(error.status, 504)
    assert.equal(error.code, 'upstream_first_output_timeout')
    assert.match(error.message, /人工接管/)
    return true
  })
  assert.ok(upstreamAbortReason instanceof UpstreamWaitTimeoutError)
})

test('empty transport envelopes are not progress and do not reset the first-output deadline', async () => {
  let closedByCancel = false
  const fetchImpl = async () => new Response(new ReadableStream({
    start(controller) {
      const timer = setInterval(() => {
        try { controller.enqueue(encoder.encode('data: {"body":"{}"}\n\n')) } catch { clearInterval(timer) }
      }, 10)
      this.timer = timer
    },
    cancel() { clearInterval(this.timer); closedByCancel = true },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  await assert.rejects(chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl,
    firstOutputTimeoutMs: 70,
    streamIdleTimeoutMs: 500,
  }), (error) => error.code === 'upstream_first_output_timeout')
  await waitUntil(() => closedByCancel)
})

test('once output starts, semantic progress resets the idle timer and a stall becomes an SSE takeover error', async () => {
  const startedAt = Date.now()
  const progressing = async () => new Response(new ReadableStream({
    async start(controller) {
      for (const [delayMs, text] of [[25, 'a'], [25, 'b'], [25, 'c']]) {
        await delay(delayMs)
        controller.enqueue(encoder.encode(frame(chunk({ role: 'assistant', content: text }))))
      }
      controller.enqueue(encoder.encode(frame(chunk({}, 'stop')) + done))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const good = await chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: progressing,
    firstOutputTimeoutMs: 80,
    streamIdleTimeoutMs: 70,
  })
  const goodText = await good.text()
  assert.ok(Date.now() - startedAt > 70, 'the complete stream took longer than its per-chunk idle budget')
  for (const text of ['"content":"a"', '"content":"b"', '"content":"c"', '[DONE]']) assert.ok(goodText.includes(text))

  let cancelReason
  const stalling = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame(chunk({ role: 'assistant', content: 'partial' }))))
      // A role-only/empty delta is transport noise, not new model progress.
      this.noise = setInterval(() => {
        try { controller.enqueue(encoder.encode(frame(chunk({ role: 'assistant', content: '' })))) } catch { /* closed */ }
      }, 15)
    },
    cancel(reason) { clearInterval(this.noise); cancelReason = reason },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const bad = await chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: stalling,
    firstOutputTimeoutMs: 500,
    streamIdleTimeoutMs: 60,
  })
  const badText = await bad.text()
  assert.match(badText, /upstream_stream_idle_timeout/)
  assert.match(badText, /人工接管/)
  assert.ok(!badText.includes(credentials.access), 'error feedback must not echo the account credential')
  await waitUntil(() => cancelReason instanceof UpstreamWaitTimeoutError)
})

function shimHarness(fetchImpl, overrides = {}) {
  const catalog = createCatalog({})
  const store = { async resolve() { return credentials } }
  return createShim({
    store,
    catalog,
    runtimeProvider: () => runtime,
    signer: stubSigner,
    fetchImpl,
    ...overrides,
  })
}

async function postToShim(shim, signal) {
  return fetch(shim.baseUrl() + '/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + shim.secret(), 'content-type': 'application/json' },
    body: JSON.stringify(request),
    ...(signal ? { signal } : {}),
  })
}

test('the shim returns a clear HTTP 504 takeover error before headers instead of raw UND_ERR', async (t) => {
  let upstreamSignal
  const shim = shimHarness((url, init) => new Promise((resolve, reject) => {
    upstreamSignal = init.signal
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
  }), { firstOutputTimeoutMs: 60, streamIdleTimeoutMs: 500 })
  await shim.ready
  t.after(() => shim.close())
  const response = await postToShim(shim)
  assert.equal(response.status, 504)
  const text = await response.text()
  assert.match(text, /upstream_first_output_timeout/)
  assert.match(text, /人工接管/)
  assert.doesNotMatch(text, /UND_ERR_HEADERS_TIMEOUT/)
  assert.ok(upstreamSignal.aborted)
})

test('closing the local client propagates to the signed upstream request', async (t) => {
  let upstreamSignal
  const shim = shimHarness((url, init) => new Promise((resolve, reject) => {
    upstreamSignal = init.signal
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
  }), { firstOutputTimeoutMs: 5000, streamIdleTimeoutMs: 5000 })
  await shim.ready
  t.after(() => shim.close())
  const controller = new AbortController()
  const pending = postToShim(shim, controller.signal).then((response) => response.text())
  await waitUntil(() => upstreamSignal !== undefined)
  controller.abort()
  await assert.rejects(pending)
  await waitUntil(() => upstreamSignal.aborted)
})

test('existing provider errors still retain their status and code through chatResponse', async () => {
  const unauthorized = async () => new Response(JSON.stringify({ message: 'unauthorized' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  })
  await assert.rejects(chatResponse(request, credentials, runtime, {
    selected,
    signer: stubSigner,
    fetchImpl: unauthorized,
    firstOutputTimeoutMs: 500,
    streamIdleTimeoutMs: 500,
  }), (error) => error instanceof ProviderError && error.status === 401 && error.code === 'authentication_error')
})
