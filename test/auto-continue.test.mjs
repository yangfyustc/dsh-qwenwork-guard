import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTO_CONTINUE_SOURCE,
  AUTO_CONTINUE_TEXT,
  HUMAN_INPUT_SOURCE_KINDS,
  createAutoContinueController,
  isReasoningOnlyAssistant,
} from '../lib/auto-continue.mjs'

const MAX_TOKENS = Object.freeze({ kind: 'max-tokens' })
const COMPLETED = Object.freeze({ kind: 'completed' })

function reasoning(text = 'still thinking') {
  return { type: 'reasoning', text }
}

function assistantMessage(content, provider = 'qwenwork') {
  return {
    id: 'assistant-1',
    role: 'assistant',
    content,
    source: { kind: 'model', provider, model: 'deepseek-flash' },
  }
}

function reasoningOnly(provider) {
  return assistantMessage([reasoning()], provider)
}

function makeSession(overrides = {}) {
  return {
    id: 'session-1',
    header: { origin: 'main' },
    requestHeader: () => ({ config: { provider: 'qwenwork', model: 'deepseek-flash' } }),
    ...overrides,
  }
}

function makeAgent(options = {}) {
  const followups = []
  const agent = {
    status: options.status ?? 'running',
    inbox: { hasPending: options.pending ?? false },
    lifetimeSignal: { aborted: options.aborted ?? false },
    followups,
    followup(message) {
      if (options.failFollowup === true) throw new Error('inbox refused the message')
      followups.push(message)
      options.onFollowup?.(agent)
    },
  }
  return agent
}

function setup(options = {}) {
  const session = options.session ?? makeSession()
  const agent = options.agent ?? makeAgent()
  const agents = {
    current: agent,
    get(id) {
      return id === session.id ? agents.current : undefined
    },
  }
  const logs = []
  let nextId = 0
  const controller = createAutoContinueController({
    enabled: true,
    maxAttempts: 2,
    providerId: 'qwenwork',
    getAgents: () => agents,
    log: (line) => logs.push(line),
    makeUserMessage: (input) => ({ id: 'auto-' + (++nextId), role: 'user', ...input }),
    // Most tests make delivery synchronous so an assertion after `idle()` sees
    // the outcome. Passing `schedule: undefined` uses the real queueMicrotask.
    schedule: (task) => task(),
    ...options.controller,
  })
  return { session, agent, agents, logs, controller }
}

/**
 * Drive one model turn. `turn/end` only arms; no followup may happen here.
 */
function turn(controller, session, agent, message, reason = MAX_TOKENS) {
  agent.status = 'running'
  controller.observe(session, { type: 'turn/start', data: { turn: 1 } })
  if (message !== undefined) {
    controller.observe(session, { type: 'assistant/message', data: { turn: 1, step: 1, message } })
  }
  return controller.observe(session, { type: 'turn/end', data: { turn: 1, reason } })
}

/** Emit the driver's idle status after turn/end has returned. */
function idle(controller, agent) {
  agent.status = 'idle'
  return controller.observeStatus(agent, 'idle')
}

function continueOnce(controller, session, agent, message = reasoningOnly(), reason = MAX_TOKENS) {
  const armed = turn(controller, session, agent, message, reason)
  if (armed) assert.equal(idle(controller, agent), true, 'an armed continuation must be scheduled on idle')
  return armed
}

function observableSystemMessage(controller, session, sourceKind) {
  controller.observe(session, { type: 'user/message', data: { source: { kind: sourceKind } } })
}

test('only an assistant message with reasoning and no visible output qualifies', () => {
  assert.equal(isReasoningOnlyAssistant(reasoningOnly()), true)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([reasoning(), { type: 'text', text: '' }])), true)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([reasoning(), { type: 'text', text: '   \n\t' }])), true, 'whitespace text is not a deliverable')
  assert.equal(isReasoningOnlyAssistant(assistantMessage([reasoning(), { type: 'text', text: '已完成。' }])), false)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([reasoning(), { type: 'tool-call', id: 'call-1' }])), false)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([{ type: 'text', text: 'no reasoning here' }])), false)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([])), false)
  assert.equal(isReasoningOnlyAssistant(assistantMessage([reasoning(), { type: 'image', attachmentId: 'a' }])), false)
  assert.equal(isReasoningOnlyAssistant(undefined), false)
  assert.equal(isReasoningOnlyAssistant({ content: 'not-an-array' }), false)
})

test('a reasoning-only max-tokens turn arms a continuation and queues it only after idle', () => {
  // A real followup can synchronously wake the driver into the next turn. The
  // controller must not require the agent to still be idle after followup().
  const { session, agent, controller, logs } = setup({
    agent: makeAgent({ onFollowup: (current) => { current.status = 'running' } }),
  })
  const armed = turn(controller, session, agent, reasoningOnly())

  assert.equal(armed, true, 'turn/end arms the continuation')
  assert.equal(agent.followups.length, 0, 'turn/end must not call followup while the append is open')
  assert.equal(controller.snapshot(session.id).pending, true)
  assert.equal(controller.snapshot(session.id).attempts, 0)
  assert.equal(logs.length, 0)

  assert.equal(idle(controller, agent), true)
  assert.equal(agent.followups.length, 1)
  assert.equal(agent.status, 'running', 'the followup may start the next turn synchronously')
  const [message] = agent.followups
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, AUTO_CONTINUE_SOURCE)
  assert.deepEqual(message.content, [{ type: 'text', text: AUTO_CONTINUE_TEXT }])
  assert.match(message.content[0].text, /最小步骤/)
  assert.match(message.content[0].text, /工具/)
  assert.equal(controller.snapshot(session.id).attempts, 1)
  assert.equal(controller.snapshot(session.id).hasAssistant, false)
  assert.equal(controller.snapshot(session.id).pending, false)
  assert.match(logs[0], /auto-continue 1\/2 queued/)
})

test('the per-session consecutive budget is enforced and the limit warning is logged once', () => {
  const { session, agent, controller, logs } = setup()
  assert.equal(continueOnce(controller, session, agent), true)
  assert.equal(continueOnce(controller, session, agent), true)
  assert.equal(continueOnce(controller, session, agent), false)

  assert.equal(agent.followups.length, 2)
  assert.equal(controller.snapshot(session.id).attempts, 2)
  assert.equal(logs.filter((line) => line.includes('auto-continue limit reached')).length, 1)
  assert.match(logs.at(-1), /2\/2/)

  assert.equal(turn(controller, session, agent, reasoningOnly()), false)
  assert.equal(agent.followups.length, 2)
  assert.equal(logs.filter((line) => line.includes('auto-continue limit reached')).length, 1, 'repeated stalls at the limit do not repeat the warning')
})

test('a completed turn and a human message both reset the budget; runtime messages do not', () => {
  const completed = setup()
  continueOnce(completed.controller, completed.session, completed.agent)
  continueOnce(completed.controller, completed.session, completed.agent)
  assert.equal(turn(completed.controller, completed.session, completed.agent, reasoningOnly(), COMPLETED), false)
  assert.equal(completed.controller.snapshot(completed.session.id), undefined)
  assert.equal(continueOnce(completed.controller, completed.session, completed.agent), true)
  assert.equal(completed.agent.followups.length, 3)
  assert.equal(completed.controller.snapshot(completed.session.id).attempts, 1)

  const runtime = setup()
  continueOnce(runtime.controller, runtime.session, runtime.agent)
  continueOnce(runtime.controller, runtime.session, runtime.agent)
  observableSystemMessage(runtime.controller, runtime.session, 'compact-checkpoint')
  assert.equal(turn(runtime.controller, runtime.session, runtime.agent, reasoningOnly()), false)
  assert.equal(runtime.agent.followups.length, 2, 'a compaction checkpoint must not unlock another auto-continue')
  assert.equal(runtime.controller.snapshot(runtime.session.id).attempts, 2)

  for (const kind of HUMAN_INPUT_SOURCE_KINDS) {
    const human = setup()
    continueOnce(human.controller, human.session, human.agent)
    continueOnce(human.controller, human.session, human.agent)
    human.controller.observe(human.session, { type: 'user/message', data: { source: { kind } } })
    assert.equal(continueOnce(human.controller, human.session, human.agent), true, `${kind} must reset the budget`)
    assert.equal(human.agent.followups.length, 3, `${kind} must allow a fresh auto-continue`)
    assert.equal(human.controller.snapshot(human.session.id).attempts, 1)
  }

  const synthetic = setup()
  continueOnce(synthetic.controller, synthetic.session, synthetic.agent)
  continueOnce(synthetic.controller, synthetic.session, synthetic.agent)
  synthetic.controller.observe(synthetic.session, {
    type: 'user/message',
    data: { source: { kind: AUTO_CONTINUE_SOURCE } },
  })
  assert.equal(turn(synthetic.controller, synthetic.session, synthetic.agent, reasoningOnly()), false)
  assert.equal(synthetic.agent.followups.length, 2, 'the continuation message itself must not reset the bound')
})

test('visible text or a tool call on a max-tokens turn is left for the user and resets the count', () => {
  const visible = setup()
  assert.equal(continueOnce(visible.controller, visible.session, visible.agent), true)
  assert.equal(
    turn(visible.controller, visible.session, visible.agent, assistantMessage([reasoning(), { type: 'text', text: '部分正文' }])),
    false,
  )
  assert.equal(visible.agent.followups.length, 1)
  assert.equal(continueOnce(visible.controller, visible.session, visible.agent), true, 'a later reasoning-only stall gets a fresh budget')
  assert.equal(visible.controller.snapshot(visible.session.id).attempts, 1)

  const tool = setup()
  assert.equal(turn(tool.controller, tool.session, tool.agent, assistantMessage([reasoning(), { type: 'tool-call', id: 'c' }])), false)
  assert.equal(tool.agent.followups.length, 0)
  assert.equal(tool.controller.snapshot(tool.session.id), undefined)
})

test('the plugin only continues the provider route it owns', () => {
  const other = setup()
  assert.equal(turn(other.controller, other.session, other.agent, reasoningOnly('deepseek-account')), false)
  assert.equal(other.agent.followups.length, 0)
  assert.equal(other.controller.snapshot(other.session.id), undefined)

  const yes = setup({ session: makeSession({ requestHeader: () => ({ config: { provider: 'qwenwork' } }) }) })
  assert.equal(continueOnce(yes.controller, yes.session, yes.agent, assistantMessage([reasoning()], 'qwenwork')), true)
  assert.equal(yes.agent.followups.length, 1)

  const answering = setup({ session: makeSession({ requestHeader: () => ({ config: { provider: 'deepseek-account' } }) }) })
  assert.equal(
    continueOnce(answering.controller, answering.session, answering.agent, assistantMessage([reasoning()], 'qwenwork')),
    true,
    'the answering provider is authoritative when present',
  )
  assert.equal(answering.agent.followups.length, 1)

  const noProvider = setup()
  const message = assistantMessage([reasoning()])
  delete message.source.provider
  assert.equal(continueOnce(noProvider.controller, noProvider.session, noProvider.agent, message), true, 'fall back to the routed request header when the message has no provider')
  assert.equal(noProvider.agent.followups.length, 1)
})

test('pending user work, an idle agent and a missing assistant message never arm', () => {
  const pending = setup({ agent: makeAgent({ pending: true }) })
  assert.equal(turn(pending.controller, pending.session, pending.agent, reasoningOnly()), false)
  assert.equal(pending.agent.followups.length, 0)
  assert.equal(pending.controller.snapshot(pending.session.id), undefined)
  pending.agent.inbox.hasPending = false
  assert.equal(continueOnce(pending.controller, pending.session, pending.agent), true)
  assert.equal(pending.controller.snapshot(pending.session.id).attempts, 1)

  const idle = setup({ agent: makeAgent({ status: 'idle' }) })
  idle.controller.observe(idle.session, { type: 'turn/start', data: { turn: 1 } })
  idle.controller.observe(idle.session, { type: 'assistant/message', data: { turn: 1, step: 1, message: reasoningOnly() } })
  assert.equal(
    idle.controller.observe(idle.session, { type: 'turn/end', data: { turn: 1, reason: MAX_TOKENS } }),
    false,
    'an already-idle agent cannot arm a continuation from turn/end',
  )
  assert.equal(idle.agent.followups.length, 0)
  assert.equal(idle.controller.snapshot(idle.session.id), undefined)
  assert.equal(continueOnce(idle.controller, idle.session, idle.agent), true)
  assert.equal(idle.agent.followups.length, 1)

  const missing = setup()
  missing.agents.get = () => undefined
  assert.equal(turn(missing.controller, missing.session, missing.agent, reasoningOnly()), false)

  const empty = setup()
  assert.equal(turn(empty.controller, empty.session, empty.agent, undefined), false)
  assert.equal(empty.agent.followups.length, 0)
})

test('disabled and zero-attempt configurations are no-ops', () => {
  const disabled = setup({ controller: { enabled: false } })
  assert.equal(turn(disabled.controller, disabled.session, disabled.agent, reasoningOnly()), false)
  assert.equal(idle(disabled.controller, disabled.agent), false)
  assert.equal(disabled.agent.followups.length, 0)
  assert.equal(disabled.controller.snapshot(disabled.session.id), undefined)

  const zero = setup({ controller: { maxAttempts: 0 } })
  assert.equal(turn(zero.controller, zero.session, zero.agent, reasoningOnly()), false)
  assert.equal(idle(zero.controller, zero.agent), false)
  assert.equal(zero.agent.followups.length, 0)
})

test('a failed message factory, scheduler or followup does not consume the budget or throw', () => {
  const factory = setup({
    controller: {
      makeUserMessage() {
        throw new Error('factory failed')
      },
    },
  })
  assert.equal(turn(factory.controller, factory.session, factory.agent, reasoningOnly()), false)
  assert.equal(factory.agent.followups.length, 0)
  assert.equal(factory.controller.snapshot(factory.session.id).attempts, 0)
  assert.match(factory.logs.at(-1), /could not build its message/)

  const schedule = setup({
    controller: {
      schedule() {
        throw new Error('scheduler refused')
      },
    },
  })
  assert.equal(turn(schedule.controller, schedule.session, schedule.agent, reasoningOnly()), true)
  assert.equal(idle(schedule.controller, schedule.agent), false)
  assert.equal(schedule.agent.followups.length, 0)
  assert.equal(schedule.controller.snapshot(schedule.session.id).attempts, 0)
  assert.equal(schedule.controller.snapshot(schedule.session.id).pending, false)
  assert.match(schedule.logs.at(-1), /could not be scheduled/)

  const followup = setup({ agent: makeAgent({ failFollowup: true }) })
  assert.equal(turn(followup.controller, followup.session, followup.agent, reasoningOnly()), true)
  assert.equal(idle(followup.controller, followup.agent), true, 'scheduling succeeded; the delivery attempt is what failed')
  assert.equal(followup.agent.followups.length, 0)
  assert.equal(followup.controller.snapshot(followup.session.id).attempts, 0)
  assert.equal(followup.controller.snapshot(followup.session.id).pending, false)
  assert.match(followup.logs.at(-1), /could not queue its message/)
  const count = followup.logs.length
  assert.equal(followup.controller.observeStatus(followup.agent, 'idle'), false)
  assert.equal(followup.logs.length, count, 'a failed delivery is not retried or re-logged on repeated idle')
})

test('unrelated session events are ignored without creating session state', () => {
  const { session, controller, agent } = setup()
  for (const event of [
    { type: 'tool/result', data: {} },
    { type: 'session/title', data: { title: 'x' } },
    { type: 'turn/end', data: { reason: { kind: 'error' } } },
  ]) {
    assert.equal(controller.observe(session, event), false)
  }
  assert.equal(agent.followups.length, 0)
  assert.equal(controller.snapshot(session.id), undefined)
  assert.equal(controller.observe(undefined, { type: 'turn/end' }), false)
  assert.equal(controller.observe({ id: 's' }, null), false)
  assert.equal(controller.observeStatus(null, 'idle'), false)
  assert.equal(controller.observeStatus(agent, 'idle'), false)
})

test('delivery is deferred past turn/end so followup never re-enters a session append', async () => {
  // Use the real queueMicrotask schedule for this timing test.
  const { session, agent, controller, logs } = setup({ controller: { schedule: undefined } })
  let inAppend = false
  const baseFollowup = agent.followup
  agent.followup = (message) => {
    if (inAppend) throw new Error('session append cannot reenter while another append is being published')
    baseFollowup.call(agent, message)
  }
  controller.observe(session, { type: 'turn/start', data: { turn: 1 } })
  controller.observe(session, { type: 'assistant/message', data: { turn: 1, step: 1, message: reasoningOnly() } })
  let armed
  inAppend = true
  try {
    armed = controller.observe(session, { type: 'turn/end', data: { turn: 1, reason: MAX_TOKENS } })
  } finally {
    inAppend = false
  }
  assert.equal(armed, true, 'turn/end arms without queueing')
  assert.equal(agent.followups.length, 0)
  assert.equal(controller.snapshot(session.id).pending, true)
  assert.equal(logs.length, 0)

  agent.status = 'idle'
  assert.equal(controller.observeStatus(agent, 'idle'), true)
  assert.equal(agent.followups.length, 0, 'followup runs in a microtask, not inside the idle dispatch')
  assert.equal(controller.snapshot(session.id).pending, true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(agent.followups.length, 1)
  assert.equal(controller.snapshot(session.id).attempts, 1)
  assert.equal(controller.snapshot(session.id).pending, false)
  assert.match(logs[0], /auto-continue 1\/2 queued/)
})

test('a pending continuation is disarmed by a new turn, human input or queued inbox work', () => {
  const turnStart = setup()
  assert.equal(continueOnce(turnStart.controller, turnStart.session, turnStart.agent), true)
  assert.equal(turn(turnStart.controller, turnStart.session, turnStart.agent, reasoningOnly()), true)
  turnStart.controller.observe(turnStart.session, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(turnStart.controller.snapshot(turnStart.session.id).pending, false)
  assert.equal(idle(turnStart.controller, turnStart.agent), false)
  assert.equal(turnStart.agent.followups.length, 1)
  assert.equal(turnStart.controller.snapshot(turnStart.session.id).attempts, 1, 'a new turn does not reset the budget')

  const human = setup()
  assert.equal(continueOnce(human.controller, human.session, human.agent), true)
  assert.equal(turn(human.controller, human.session, human.agent, reasoningOnly()), true)
  human.controller.observe(human.session, { type: 'user/message', data: { source: { kind: 'user' } } })
  assert.equal(human.controller.snapshot(human.session.id).pending, false)
  assert.equal(idle(human.controller, human.agent), false)
  assert.equal(human.agent.followups.length, 1)
  assert.equal(human.controller.snapshot(human.session.id).attempts, 0)
  assert.equal(continueOnce(human.controller, human.session, human.agent), true)
  assert.equal(human.agent.followups.length, 2)

  const runtime = setup()
  assert.equal(continueOnce(runtime.controller, runtime.session, runtime.agent), true)
  assert.equal(turn(runtime.controller, runtime.session, runtime.agent, reasoningOnly()), true)
  observableSystemMessage(runtime.controller, runtime.session, 'compact-checkpoint')
  assert.equal(runtime.controller.snapshot(runtime.session.id).pending, false)
  assert.equal(idle(runtime.controller, runtime.agent), false)
  assert.equal(runtime.agent.followups.length, 1)
  assert.equal(runtime.controller.snapshot(runtime.session.id).attempts, 1, 'a system message must not refresh the budget')

  const queued = setup()
  assert.equal(continueOnce(queued.controller, queued.session, queued.agent), true)
  assert.equal(turn(queued.controller, queued.session, queued.agent, reasoningOnly()), true)
  queued.agent.inbox.hasPending = true
  assert.equal(idle(queued.controller, queued.agent), false)
  assert.equal(queued.agent.followups.length, 1)
  assert.equal(queued.controller.snapshot(queued.session.id).pending, false)
  assert.equal(queued.controller.snapshot(queued.session.id).attempts, 1, 'queued work wins without consuming or resetting the budget')
  queued.agent.inbox.hasPending = false
  assert.equal(continueOnce(queued.controller, queued.session, queued.agent), true)
  assert.equal(queued.agent.followups.length, 2)
})

test('idle delivery re-checks the live agent and is idempotent', async () => {
  const repeated = setup({ controller: { schedule: undefined } })
  assert.equal(turn(repeated.controller, repeated.session, repeated.agent, reasoningOnly()), true)
  repeated.agent.status = 'idle'
  assert.equal(repeated.controller.observeStatus(repeated.agent, 'idle'), true)
  assert.equal(repeated.controller.observeStatus(repeated.agent, 'idle'), true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(repeated.agent.followups.length, 1, 'two idle emissions yield at most one followup')
  assert.equal(repeated.logs.filter((line) => line.includes('queued')).length, 1)
  assert.equal(repeated.controller.observeStatus(repeated.agent, 'idle'), false)
  assert.equal(repeated.agent.followups.length, 1)
  assert.equal(repeated.controller.snapshot(repeated.session.id).attempts, 1)

  // A listener registered before ours woke the agent during the same idle dispatch.
  const woken = setup()
  assert.equal(turn(woken.controller, woken.session, woken.agent, reasoningOnly()), true)
  woken.agent.status = 'running'
  assert.equal(woken.controller.observeStatus(woken.agent, 'idle'), false)
  assert.equal(woken.controller.snapshot(woken.session.id).pending, false)
  assert.equal(woken.agent.followups.length, 0)
  assert.equal(woken.controller.snapshot(woken.session.id).attempts, 0)

  const aborted = setup()
  assert.equal(turn(aborted.controller, aborted.session, aborted.agent, reasoningOnly()), true)
  aborted.agent.lifetimeSignal.aborted = true
  assert.equal(idle(aborted.controller, aborted.agent), false)
  assert.equal(aborted.controller.snapshot(aborted.session.id), undefined)
  assert.equal(aborted.agent.followups.length, 0)

  const replaced = setup()
  assert.equal(turn(replaced.controller, replaced.session, replaced.agent, reasoningOnly()), true)
  const replacement = makeAgent({ status: 'idle' })
  replaced.agents.current = replacement
  assert.equal(idle(replaced.controller, replaced.agent), false)
  assert.equal(replaced.controller.snapshot(replaced.session.id), undefined)
  assert.equal(replaced.agent.followups.length, 0)
  assert.equal(replacement.followups.length, 0)
})
