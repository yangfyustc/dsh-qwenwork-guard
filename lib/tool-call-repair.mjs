/**
 * Repair malformed tool-call streams from QwenWork models.
 *
 * Observed failure (session-e0b6e9ca, qwen4-max): the model emits several tool
 * calls but the gateway streams them all under ONE tool-call index, so the
 * concatenated `function.arguments` becomes `{"name":"dsh-doc"}{}{...}` and
 * DSH rejects the whole turn with INVALID_TOOL_ARGUMENTS. The reasoning and
 * the intended calls are fine; only the wire framing is broken.
 *
 * The repair runs on the aggregated call, after the upstream stream is fully
 * consumed and before anything is handed to DSH:
 *   1. arguments that already parse as one JSON value pass through untouched;
 *   2. otherwise the string is split into consecutive top-level JSON values
 *      (string/escape aware, so braces inside string literals never split);
 *   3. each extra value becomes its own tool call with a fresh id, keeping the
 *      original function name — the observed defect concatenates calls to the
 *      same tool, and a name cannot be recovered for a different tool anyway;
 *   4. anything that does not split into complete JSON values is left exactly
 *      as it was, so DSH's normal INVALID_TOOL_ARGUMENTS retry still applies.
 *
 * Streaming: tool-call argument deltas are buffered per call; the first
 * non-tool-call progress (text/reasoning/finish) or end-of-stream flushes the
 * buffer through the same repair. Content and reasoning deltas are forwarded
 * untouched and in order, so first-token latency is unchanged.
 */
import { randomUUID } from 'node:crypto'

/**
 * Split a string into consecutive top-level JSON values, ignoring whitespace
 * between them. Returns null when any segment is not a complete JSON value —
 * a partial or non-JSON payload must not be "repaired" into something else.
 */
export function splitJsonValues(text) {
  if (typeof text !== 'string') return null
  const values = []
  let i = 0
  const skipWs = () => { while (i < text.length && /\s/.test(text[i])) i++ }
  while (true) {
    skipWs()
    if (i >= text.length) break
    const start = i
    const end = scanValue(text, i)
    if (end === null) return null
    const segment = text.slice(start, end)
    try { JSON.parse(segment) } catch { return null }
    values.push(segment)
    i = end
  }
  return values.length ? values : null
}

/** End index (exclusive) of one complete JSON value starting at `start`, or null. */
function scanValue(text, start) {
  const c = text[start]
  if (c === '{' || c === '[') {
    const stack = [c]
    let inString = false
    let escaped = false
    for (let i = start + 1; i < text.length; i++) {
      const ch = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{' || ch === '[') stack.push(ch)
      else if (ch === '}' || ch === ']') {
        const open = stack.pop()
        if ((ch === '}' && open !== '{') || (ch === ']' && open !== '[')) return null
        if (stack.length === 0) return i + 1
      }
    }
    return null
  }
  if (c === '"') {
    let escaped = false
    for (let i = start + 1; i < text.length; i++) {
      const ch = text[i]
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') return i + 1
    }
    return null
  }
  // number / true / false / null: run to the next structural delimiter or ws
  let i = start
  while (i < text.length && !/[\s{}\[\],:"]/.test(text[i])) i++
  return i > start ? i : null
}

/** Whether aggregated arguments are one valid JSON value already. */
function parsesAsSingleJson(text) {
  try { JSON.parse(text); return true } catch { return false }
}

/**
 * Repair one aggregated message's tool_calls array (non-streaming `collect`).
 * Returns { calls, repaired } — `calls` is a new array only when a repair
 * happened; otherwise the original array is returned untouched.
 */
export function repairAggregatedToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return { calls: toolCalls, repaired: false }
  const out = []
  let repaired = false
  for (const call of toolCalls) {
    const args = call?.function?.arguments
    if (typeof args !== 'string' || !args.trim() || parsesAsSingleJson(args)) {
      out.push(call)
      continue
    }
    const segments = splitJsonValues(args)
    if (segments === null || segments.length < 2) {
      out.push(call)
      continue
    }
    repaired = true
    segments.forEach((segment, index) => {
      out.push({
        id: index === 0 && call.id ? call.id : `call_repaired_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
        type: 'function',
        function: { name: call.function.name, arguments: segment },
      })
    })
  }
  return { calls: repaired ? out : toolCalls, repaired }
}

/**
 * Per-response streaming state machine.
 *
 * `push(chunk)` returns an array of chunks to forward (possibly empty while
 * tool-call deltas are buffered). `flush()` releases any buffered calls at
 * end-of-stream. Both run the same repair as the non-streaming path.
 */
export function createToolCallRepairStream() {
  // key: `${choiceIndex}:${callIndex}` → accumulated call
  const pending = new Map()
  // A finish_reason that arrived in the same chunk as tool-call deltas must
  // wait until the buffered calls have been emitted.
  const pendingFinish = new Map()

  const hasToolCallDeltas = (chunk) =>
    (chunk.choices ?? []).some((choice) => (choice.delta?.tool_calls ?? []).length > 0)

  const flushChoice = (choiceIndex) => {
    const calls = []
    for (const [key, call] of pending) {
      if (call.choiceIndex !== choiceIndex) continue
      pending.delete(key)
      calls.push(call)
    }
    if (calls.length === 0) return []
    const aggregated = calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.args },
    }))
    const { calls: repairedCalls, repaired } = repairAggregatedToolCalls(aggregated)
    const list = repaired ? repairedCalls : aggregated
    const finishReason = pendingFinish.get(choiceIndex) ?? null
    pendingFinish.delete(choiceIndex)
    return [{
      choices: [{
        index: choiceIndex,
        delta: {
          tool_calls: list.map((call, index) => ({
            index,
            id: call.id || `call_repaired_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
            type: 'function',
            function: { name: call.function.name, arguments: call.function.arguments },
          })),
        },
        finish_reason: finishReason,
      }],
    }]
  }

  const flushAll = () => {
    const indices = [...new Set([...pending.values()].map((call) => call.choiceIndex))]
    return indices.flatMap(flushChoice)
  }

  // A chunk that carries neither choices nor usage (e.g. a role-only prelude)
  // must pass through untouched: it is what releases the shim's first-output
  // deadline, and dropping it would stall the response.
  const isPassthrough = (chunk) =>
    (!Array.isArray(chunk.choices) || chunk.choices.length === 0) && chunk.usage === undefined

  return {
    push(chunk) {
      if (isPassthrough(chunk)) return [chunk]
      if (hasToolCallDeltas(chunk)) {
        // Buffer every tool-call delta; strip them from the forwarded chunk so
        // DSH never sees the raw (possibly concatenated) argument stream.
        const forwardedChoices = []
        for (const choice of chunk.choices ?? []) {
          const delta = choice.delta ?? {}
          const calls = delta.tool_calls ?? []
          const choiceIndex = choice.index ?? 0
          if (calls.length === 0) {
            forwardedChoices.push(choice)
            continue
          }
          for (const call of calls) {
            const key = `${choiceIndex}:${call.index ?? 0}`
            let entry = pending.get(key)
            if (entry === undefined) {
              entry = { choiceIndex, id: '', name: '', args: '' }
              pending.set(key, entry)
            }
            if (call.id && !entry.id) entry.id = call.id
            if (call.function?.name) entry.name += call.function.name
            if (call.function?.arguments) entry.args += call.function.arguments
          }
          if (choice.finish_reason != null) pendingFinish.set(choiceIndex, choice.finish_reason)
          const { tool_calls: _dropped, ...rest } = delta
          const hasRest = Object.keys(rest).some((k) => rest[k] !== undefined && rest[k] !== null && rest[k] !== '')
          if (hasRest) {
            forwardedChoices.push({ ...choice, delta: rest })
          }
        }
        const { choices: _c, ...restChunk } = chunk
        // Keep usage-only chunks: DSH's token meter reads them.
        if (forwardedChoices.length === 0 && chunk.usage === undefined) return []
        return [{ ...restChunk, choices: forwardedChoices }]
      }
      // Non-tool-call progress: release buffered calls first, in order.
      const flushed = flushAll()
      return [...flushed, chunk]
    },
    flush() {
      return flushAll()
    },
  }
}
