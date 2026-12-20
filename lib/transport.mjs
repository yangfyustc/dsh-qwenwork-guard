/**
 * A small dependency-free Fetch implementation for the two qwenwork hops.
 *
 * Why not globalThis.fetch: Node's built-in fetch (undici) applies a hidden
 * 300 s headersTimeout and bodyTimeout.  The OpenAI SDK used by pi-ai calls
 * that global fetch without a custom dispatcher, so raising the adapter's own
 * timers did not change the first timer that fired.  Here every timer is
 * explicit and injected from lib/resilience.mjs; an abort signal reaches the
 * underlying node:http(s) request and destroys the socket.
 *
 * Only the Fetch surface this adapter needs is implemented: URL/string input,
 * plain request headers, string or byte body, abort signal, streaming
 * ReadableStream response body and Response metadata.  Redirects are not
 * followed (qwenwork chat already uses redirect: 'error' semantics).
 */
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'

/** Error shape undici calls its socket timers by; keeping the codes makes transport bugs recognizable. */
export class TransportTimeoutError extends Error {
  constructor(kind, timeoutMs) {
    super(kind === 'headers' ? 'Headers Timeout Error' : 'Body Timeout Error')
    this.name = kind === 'headers' ? 'HeadersTimeoutError' : 'BodyTimeoutError'
    this.code = kind === 'headers' ? 'UND_ERR_HEADERS_TIMEOUT' : 'UND_ERR_BODY_TIMEOUT'
    this.timeoutMs = timeoutMs
  }
}

/** The SDK and callers expect fetch rejections to be TypeError('fetch failed') with the socket error as cause. */
function fetchFailed(cause) {
  if (cause instanceof TypeError && cause.message === 'fetch failed') return cause
  return new TypeError('fetch failed', { cause })
}

function abortReason(signal) {
  if (signal.reason !== undefined) return signal.reason
  return new DOMException('This operation was aborted', 'AbortError')
}

function bodyBuffer(body) {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return Buffer.from(body)
  if (Buffer.isBuffer(body)) return body
  if (body instanceof URLSearchParams) return Buffer.from(body.toString())
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  throw new TypeError('qwenwork transport: unsupported request body type')
}

/**
 * Create an isolated Fetch implementation with its own keep-alive pools.
 *
 * headersTimeoutMs covers DNS/TCP/TLS and waiting for response headers.
 * bodyTimeoutMs is an inactivity timer while consuming a streaming body; each
 * received chunk resets it.  Neither is a total generation deadline.
 */
export function createNodeFetch(options) {
  const headersTimeoutMs = options?.headersTimeoutMs
  const bodyTimeoutMs = options?.bodyTimeoutMs
  for (const [name, value] of [['headersTimeoutMs', headersTimeoutMs], ['bodyTimeoutMs', bodyTimeoutMs]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError('qwenwork transport: ' + name + ' must be a positive integer')
  }

  const agents = {
    'http:': new http.Agent({ keepAlive: true }),
    'https:': new https.Agent({ keepAlive: true }),
  }
  let closed = false

  async function nodeFetch(input, init = {}) {
    if (closed) throw new TypeError('qwenwork transport is closed')
    const url = input instanceof URL ? input : new URL(String(input))
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new TypeError('qwenwork transport: unsupported protocol ' + url.protocol)
    }
    const method = String(init.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'POST') throw new TypeError('qwenwork transport: unsupported method ' + method)

    const signal = init.signal
    const headers = new Headers(init.headers ?? {})
    const payload = bodyBuffer(init.body)
    if (payload !== null && !headers.has('content-length')) headers.set('content-length', String(payload.byteLength))
    const outgoing = {}
    for (const [name, value] of headers) outgoing[name] = value

    if (signal?.aborted) throw abortReason(signal)

    const client = url.protocol === 'https:' ? https : http
    return new Promise((resolve, reject) => {
      let req
      let response = null
      let phase = 'headers'
      let headerTimer = null
      let bodyTimer = null

      const removeAbort = () => signal?.removeEventListener('abort', onAbort)
      const clearTimers = () => {
        if (headerTimer !== null) clearTimeout(headerTimer)
        if (bodyTimer !== null) clearTimeout(bodyTimer)
        headerTimer = null
        bodyTimer = null
      }
      const settleReject = (error) => {
        if (phase !== 'headers') return
        phase = 'settled'
        clearTimers()
        removeAbort()
        reject(error)
      }
      function onAbort() {
        const reason = abortReason(signal)
        if (phase === 'headers') {
          settleReject(reason)
          try { req?.destroy(reason) } catch { /* already closed */ }
        } else if (phase === 'body') {
          clearTimers()
          removeAbort()
          phase = 'settled'
          response?.destroy(reason)
        }
      }
      const armBodyTimer = () => {
        if (bodyTimer !== null) clearTimeout(bodyTimer)
        bodyTimer = setTimeout(() => {
          if (phase !== 'body') return
          phase = 'settled'
          clearTimers()
          removeAbort()
          response?.destroy(fetchFailed(new TransportTimeoutError('body', bodyTimeoutMs)))
        }, bodyTimeoutMs)
      }

      try {
        req = client.request(url, {
          method,
          headers: outgoing,
          agent: agents[url.protocol],
        })
      } catch (error) {
        settleReject(fetchFailed(error))
        return
      }

      headerTimer = setTimeout(() => {
        const error = fetchFailed(new TransportTimeoutError('headers', headersTimeoutMs))
        settleReject(error)
        try { req.destroy(error.cause) } catch { /* already closed */ }
      }, headersTimeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })

      req.on('response', (nodeResponse) => {
        if (phase !== 'headers') {
          nodeResponse.destroy()
          return
        }
        response = nodeResponse
        phase = 'body'
        if (headerTimer !== null) clearTimeout(headerTimer)
        headerTimer = null
        // `data` switches the readable to flowing mode; Readable.toWeb also
        // consumes it.  This listener only refreshes the inactivity timer.
        nodeResponse.on('data', armBodyTimer)
        nodeResponse.once('end', () => {
          clearTimers()
          removeAbort()
          phase = 'settled'
        })
        nodeResponse.once('close', () => {
          clearTimers()
          removeAbort()
          if (phase === 'body') phase = 'settled'
        })
        armBodyTimer()
        try {
          resolve(new Response(Readable.toWeb(nodeResponse), {
            status: nodeResponse.statusCode || 502,
            statusText: nodeResponse.statusMessage || '',
            headers: nodeResponse.headers,
          }))
        } catch (error) {
          phase = 'settled'
          clearTimers()
          removeAbort()
          nodeResponse.destroy()
          reject(fetchFailed(error))
        }
      })
      req.on('error', (error) => {
        if (phase === 'headers') {
          if (signal?.aborted) settleReject(abortReason(signal))
          else settleReject(fetchFailed(error))
        }
      })
      req.end(payload ?? undefined)
    })
  }

  nodeFetch.close = () => {
    closed = true
    agents['http:'].destroy()
    agents['https:'].destroy()
  }
  nodeFetch.headersTimeoutMs = headersTimeoutMs
  nodeFetch.bodyTimeoutMs = bodyTimeoutMs
  return nodeFetch
}
