import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuthStore } from '../lib/store.mjs'
import { createCatalog } from '../lib/catalog-store.mjs'
import { createShim } from '../lib/shim.mjs'
import { getRuntime } from '../lib/runtime-config.mjs'
import { splitJsonValues, repairAggregatedToolCalls, createToolCallRepairStream } from '../lib/tool-call-repair.mjs'

const credentials = {
  type: 'oauth', access: 'test-access-secret', refresh: 'test-refresh-secret',
  uid: '42', machineId: 'test-device', email: 'test@example.invalid', name: 'Test', organizationId: '',
}

// The exact malformed payloads observed in session-e0b6e9ca (qwen4-max).
const BAD_TWO = '{"name": "dsh-doc"}{}'
const BAD_THREE = '{"name": "dsh-doc"}{}{"file_path": "C:\\\\Users\\\\029895\\\\.dsh\\\\skills\\\\material-to-ppt\\\\SKILL.md"}'

const frame = (body) => 'data: ' + JSON.stringify({ body: JSON.stringify(body) }) + '\n\n'
const done = 'data: {"body":"[DONE]"}\n\ndata: {"timing":25}\n\n'
const chunk = (delta, finish_reason = null) => ({
  id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1,
  choices: [{ index: 0, delta, finish_reason }],
})
const callDelta = (index, id, name, args) => ({
  tool_calls: [{ index, ...(id ? { id } : {}), type: 'function', function: { ...(name ? { name } : {}), ...(args !== undefined ? { arguments: args } : {}) } }],
})

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qwenwork-repair-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function shimWith(t, upstreamBody, { stream = true } = {}) {
  const dir = tempHome(t)
  const store = createAuthStore({ dshHome: dir, runtimeProvider: getRuntime })
  store.save({ ...credentials, expires: Date.now() + 3600_000 })
  const catalog = createCatalog({})
  const shim = createShim({
    store, catalog, runtimeProvider: getRuntime,
    async signer() {
      return { url: '/algo/api/v2/service/pro/sse/agent_chat_generation', headers: {}, body: 'signed-fixture' }
    },
    async fetchImpl() {
      return new Response(upstreamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  })
  await shim.ready
  t.after(() => shim.close())
  const response = await fetch(shim.baseUrl() + '/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + shim.secret(), 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen4-max', messages: [{ role: 'user', content: 'hi' }], stream }),
  })
  assert.equal(response.status, 200)
  return response
}

/** Aggregate an SSE response the way an OpenAI client would. */
async function aggregate(response) {
  const text = await response.text()
  const calls = []
  let content = ''
  let finish = null
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data === '[DONE]') continue
    const value = JSON.parse(data)
    for (const choice of value.choices ?? []) {
      const delta = choice.delta ?? {}
      if (typeof delta.content === 'string') content += delta.content
      for (const call of delta.tool_calls ?? []) {
        const index = call.index ?? 0
        calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }
        if (call.id) calls[index].id = call.id
        if (call.function?.name) calls[index].function.name += call.function.name
        if (call.function?.arguments) calls[index].function.arguments += call.function.arguments
      }
      if (choice.finish_reason != null) finish = choice.finish_reason
    }
  }
  return { calls: calls.filter(Boolean), content, finish }
}

// ---------- splitJsonValues ----------

test('splitJsonValues splits the observed concatenated payloads', () => {
  assert.deepEqual(splitJsonValues(BAD_TWO), ['{"name": "dsh-doc"}', '{}'])
  const three = splitJsonValues(BAD_THREE)
  assert.equal(three.length, 3)
  assert.equal(JSON.parse(three[0]).name, 'dsh-doc')
  assert.equal(JSON.parse(three[2]).file_path, 'C:\\Users\\029895\\.dsh\\skills\\material-to-ppt\\SKILL.md')
})

test('splitJsonValues keeps braces inside string literals intact', () => {
  const args = '{"code": "if (x) { y() }", "note": "a \\"quote\\" and }{"}{"second": 1}'
  const parts = splitJsonValues(args)
  assert.equal(parts.length, 2)
  assert.equal(JSON.parse(parts[0]).code, 'if (x) { y() }')
  assert.equal(JSON.parse(parts[1]).second, 1)
})

test('splitJsonValues refuses partial or non-JSON payloads', () => {
  assert.equal(splitJsonValues('{"a": 1'), null)
  assert.equal(splitJsonValues('not json at all'), null)
  assert.equal(splitJsonValues('{"a": 1} trailing garbage'), null)
  assert.equal(splitJsonValues(''), null)
  assert.equal(splitJsonValues('   '), null)
})

test('splitJsonValues handles whitespace between values and single values', () => {
  assert.deepEqual(splitJsonValues(' {"a":1}\n{} '), ['{"a":1}', '{}'])
  assert.deepEqual(splitJsonValues('{"a":1}'), ['{"a":1}'])
})

// ---------- repairAggregatedToolCalls ----------

test('aggregated repair splits concatenated arguments into separate calls', () => {
  const input = [{ id: 'toolu_1', type: 'function', function: { name: 'skill', arguments: BAD_THREE } }]
  const { calls, repaired } = repairAggregatedToolCalls(input)
  assert.equal(repaired, true)
  assert.equal(calls.length, 3)
  assert.equal(calls[0].id, 'toolu_1')
  assert.equal(calls[0].function.arguments, '{"name": "dsh-doc"}')
  for (const call of calls) {
    assert.equal(call.function.name, 'skill')
    assert.ok(call.id)
    JSON.parse(call.function.arguments)
  }
  assert.equal(new Set(calls.map((c) => c.id)).size, 3, 'ids must be unique')
})

test('aggregated repair leaves valid and unrepairable calls untouched', () => {
  const good = [{ id: 'a', type: 'function', function: { name: 'read', arguments: '{"file_path":"x"}' } }]
  assert.equal(repairAggregatedToolCalls(good).repaired, false)
  assert.equal(repairAggregatedToolCalls(good).calls, good)
  const broken = [{ id: 'b', type: 'function', function: { name: 'read', arguments: '{"file_path":' } }]
  assert.equal(repairAggregatedToolCalls(broken).repaired, false)
  assert.equal(repairAggregatedToolCalls(broken).calls, broken)
  const empty = [{ id: 'c', type: 'function', function: { name: 'noop', arguments: '' } }]
  assert.equal(repairAggregatedToolCalls(empty).repaired, false)
})

// ---------- streaming state machine ----------

test('streaming repair buffers tool-call deltas and splits them on finish', () => {
  const repair = createToolCallRepairStream()
  const out = []
  out.push(...repair.push(chunk({ role: 'assistant' })))
  out.push(...repair.push(chunk(callDelta(0, 'toolu_1', 'skill', '{"name": "dsh-'))))
  out.push(...repair.push(chunk(callDelta(0, undefined, undefined, 'doc"}{}'))))
  out.push(...repair.push(chunk({}, 'tool_calls')))
  out.push(...repair.flush())
  const merged = { calls: [] }
  for (const value of out) {
    for (const choice of value.choices ?? []) {
      for (const call of choice.delta.tool_calls ?? []) {
        const index = call.index ?? 0
        merged.calls[index] ??= { id: '', function: { name: '', arguments: '' } }
        if (call.id) merged.calls[index].id = call.id
        if (call.function?.name) merged.calls[index].function.name += call.function.name
        if (call.function?.arguments) merged.calls[index].function.arguments += call.function.arguments
      }
    }
  }
  assert.equal(merged.calls.length, 2)
  assert.equal(merged.calls[0].function.arguments, '{"name": "dsh-doc"}')
  assert.equal(merged.calls[1].function.arguments, '{}')
  assert.ok(out.some((v) => v.choices?.[0]?.finish_reason === 'tool_calls'), 'finish reason must survive')
})

test('streaming repair passes a single valid call through with its id', () => {
  const repair = createToolCallRepairStream()
  const out = [
    ...repair.push(chunk(callDelta(0, 'toolu_9', 'read', '{"file_path":"a"}'))),
    ...repair.push(chunk({}, 'tool_calls')),
    ...repair.flush(),
  ]
  const callChunks = out.flatMap((v) => v.choices ?? []).flatMap((c) => c.delta.tool_calls ?? [])
  assert.equal(callChunks.length, 1)
  assert.equal(callChunks[0].id, 'toolu_9')
  assert.equal(callChunks[0].function.name, 'read')
  assert.equal(callChunks[0].function.arguments, '{"file_path":"a"}')
})

test('streaming repair keeps text, reasoning, usage and role-only chunks', () => {
  const repair = createToolCallRepairStream()
  const roleOnly = { id: 'x', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }
  assert.deepEqual(repair.push(roleOnly), [roleOnly])
  const usageOnly = { id: 'x', choices: [], usage: { total_tokens: 5 } }
  assert.deepEqual(repair.push(usageOnly), [usageOnly])
  const text = chunk({ content: '你好' })
  assert.deepEqual(repair.push(text), [text])
  const reasoning = chunk({ reasoning_content: 'thinking' })
  assert.deepEqual(repair.push(reasoning), [reasoning])
})

test('streaming repair flushes buffered calls before later text, in order', () => {
  const repair = createToolCallRepairStream()
  repair.push(chunk(callDelta(0, 'toolu_1', 'skill', '{"name":"a"}{}')))
  const out = repair.push(chunk({ content: 'after' }))
  assert.equal(out.length, 2)
  assert.ok(out[0].choices[0].delta.tool_calls, 'repaired calls come first')
  assert.equal(out[1].choices[0].delta.content, 'after')
})

test('streaming repair holds a finish_reason that arrives with tool-call deltas', () => {
  const repair = createToolCallRepairStream()
  const combined = {
    id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1,
    choices: [{ index: 0, delta: callDelta(0, 'toolu_1', 'skill', '{"name":"a"}{}'), finish_reason: 'tool_calls' }],
  }
  const out = [...repair.push(combined), ...repair.flush()]
  assert.equal(out.length, 1)
  const calls = out[0].choices[0].delta.tool_calls
  assert.equal(calls.length, 2)
  assert.equal(out[0].choices[0].finish_reason, 'tool_calls')
})

// ---------- end-to-end through the shim ----------

test('end-to-end: the observed qwen4-max defect arrives at DSH as valid separate calls', async (t) => {
  const response = await shimWith(t,
    frame(chunk({ role: 'assistant' })) +
    frame(chunk(callDelta(0, 'toolu_e8f4', 'skill', '{"name": '))) +
    frame(chunk(callDelta(0, undefined, undefined, '"dsh-doc"}{}'))) +
    frame(chunk({}, 'tool_calls')) +
    done)
  const { calls, finish } = await aggregate(response)
  assert.equal(finish, 'tool_calls')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].id, 'toolu_e8f4')
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { name: 'dsh-doc' })
  assert.deepEqual(JSON.parse(calls[1].function.arguments), {})
  assert.ok(calls[1].id)
})

test('end-to-end: the three-object payload splits into three parseable calls', async (t) => {
  const response = await shimWith(t,
    frame(chunk(callDelta(0, 'toolu_x', 'skill', BAD_THREE))) +
    frame(chunk({}, 'tool_calls')) +
    done)
  const { calls } = await aggregate(response)
  assert.equal(calls.length, 3)
  for (const call of calls) JSON.parse(call.function.arguments)
  assert.equal(JSON.parse(calls[2].function.arguments).file_path, 'C:\\Users\\029895\\.dsh\\skills\\material-to-ppt\\SKILL.md')
})

test('end-to-end: a well-formed single call and plain text are unchanged', async (t) => {
  const response = await shimWith(t,
    frame(chunk({ role: 'assistant', content: '你好' })) +
    frame(chunk(callDelta(0, 'toolu_ok', 'read', '{"file_path":"a.txt"}'))) +
    frame(chunk({}, 'tool_calls')) +
    done)
  const { calls, content } = await aggregate(response)
  assert.equal(content, '你好')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, 'toolu_ok')
  assert.equal(calls[0].function.arguments, '{"file_path":"a.txt"}')
})

test('end-to-end: truly broken arguments still fail as INVALID_TOOL_ARGUMENTS material', async (t) => {
  const response = await shimWith(t,
    frame(chunk(callDelta(0, 'toolu_bad', 'read', '{"file_path":'))) +
    frame(chunk({}, 'tool_calls')) +
    done)
  const { calls } = await aggregate(response)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].function.arguments, '{"file_path":')
  assert.throws(() => JSON.parse(calls[0].function.arguments))
})

test('end-to-end: non-streaming collect repairs the aggregated message too', async (t) => {
  const dir = tempHome(t)
  const store = createAuthStore({ dshHome: dir, runtimeProvider: getRuntime })
  store.save({ ...credentials, expires: Date.now() + 3600_000 })
  const catalog = createCatalog({})
  const { chatResponse } = await import('../lib/chat.mjs')
  const response = await chatResponse(
    { model: 'qwen4-max', messages: [{ role: 'user', content: 'hi' }], stream: false },
    credentials,
    getRuntime(),
    {
      selected: catalog.resolved('qwen4-max'),
      async signer() {
        return { url: '/algo/api/v2/service/pro/sse/agent_chat_generation', headers: {}, body: 'signed-fixture' }
      },
      async fetchImpl() {
        return new Response(
          frame(chunk(callDelta(0, 'toolu_1', 'skill', BAD_TWO))) +
          frame(chunk({}, 'tool_calls')) + done,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      },
    },
  )
  const completion = await response.json()
  const calls = completion.choices[0].message.tool_calls
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { name: 'dsh-doc' })
  assert.deepEqual(JSON.parse(calls[1].function.arguments), {})
})
