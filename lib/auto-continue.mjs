/**
 * Bounded auto-continue for qwenwork turns that stop at max-tokens while still
 * reasoning.
 *
 * DSH's llm-retry only retries transport/step errors and the max-tokens finish
 * carries no `reason.maxTokens`, so the official overflow-compaction path does
 * not treat a reasoning-only length stop as recoverable. When the model has
 * already committed reasoning and produced no text or tool call, this module
 * appends one normal user message and lets DSH's own agent loop start the next
 * turn. It never edits provider requests, never switches models and never
 * retries inside the shim.
 *
 * A `turn/end` listener must not call `agent.followup()` directly: DSH publishes
 * session events while `Session.append()` is still open, and a reentrant append
 * is rejected ("session append cannot reenter while another append is being
 * published"). The controller therefore arms a pending continuation at
 * `turn/end` and queues it only after the driver has gone idle, observed
 * through `agent/status`. A `turn/start`, a user message, or any other work
 * that takes over the next turn cancels the pending continuation first.
 *
 * The budget is consecutive auto-continues per session. A human message or any
 * turn that ends for a reason other than max-tokens resets it. A pending inbox
 * (for example a message the user typed while the turn was running) always
 * wins: auto-continue is skipped rather than queued behind or beside it.
 */

/** Source tag of the synthetic continuation message; persisted with the message. */
export const AUTO_CONTINUE_SOURCE = 'qwenwork-auto-continue'

/**
 * User-role sources that represent a person or an incoming human conversation.
 * Only these reset the consecutive budget; system/runtime/agent messages and
 * our own continuation keep it intact. `user-question-reply` is a person's
 * answer to a DSH question; `im` is input from an IM channel.
 */
export const HUMAN_INPUT_SOURCE_KINDS = Object.freeze(['user', 'user-question-reply', 'im'])

/**
 * The continuation instruction. Keep it short: it consumes part of the next
 * request's context and should steer the model toward a visible next step, not
 * toward another long derivation.
 */
export const AUTO_CONTINUE_TEXT =
  '上一次输出在思考阶段用尽了单次输出预算，尚未产生任何正文或工具调用。请不要从头复述或重新推导已经得到的结论，直接基于当前上下文执行下一个最小步骤：需要查证就调用工具，已经可以回答就给出结论或继续原有回答。如果仍需思考，请明显缩短思考过程，优先产出可交付的正文或工具调用。'

/**
 * Whether an assistant message contains reasoning only.
 *
 * Empty/whitespace text blocks do not count as visible output. Any other block
 * (text with content, tool-call, image, file, ...) means the user already has
 * something to act on, so auto-continue stays out of the way.
 *
 * @param message - assistant message, with `content` blocks.
 * @returns true only when there is at least one reasoning block and no block
 *   that carries visible output or a tool call.
 */
export function isReasoningOnlyAssistant(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks) || blocks.length === 0) return false
  let hasReasoning = false
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') return false
    if (block.type === 'reasoning') {
      hasReasoning = true
      continue
    }
    if (block.type === 'text') {
      if (typeof block.text === 'string' && block.text.trim().length > 0) return false
      continue
    }
    return false
  }
  return hasReasoning
}

/**
 * Create the session-event and agent-status observer. It is deliberately free
 * of DSH imports so the decision logic can be tested offline; the host passes
 * in `createUserMessage` from `@deepseek-ai/dsh-llm`.
 *
 * @param options.enabled - whether automatic continuation is allowed.
 * @param options.maxAttempts - consecutive auto-continue limit (0 disables).
 * @param options.providerId - provider route this plugin owns.
 * @param options.makeUserMessage - DSH message factory.
 * @param options.getAgents - returns the live `ctx.agents` registry.
 * @param options.log - warning-level logger.
 * @param options.schedule - optional microtask scheduler (defaults to
 *   `queueMicrotask`); used to deliver only after the idle event dispatch ends.
 */
export function createAutoContinueController(options = {}) {
  const enabled = options.enabled === true
  const maxAttempts = Number.isSafeInteger(options.maxAttempts) ? Math.max(0, options.maxAttempts) : 2
  const providerId = typeof options.providerId === 'string' && options.providerId.length > 0
    ? options.providerId
    : 'qwenwork'
  const makeUserMessage = options.makeUserMessage
  const getAgents = typeof options.getAgents === 'function' ? options.getAgents : () => undefined
  const log = typeof options.log === 'function' ? options.log : () => {}
  const schedule = typeof options.schedule === 'function'
    ? options.schedule
    : (task) => { queueMicrotask(task) }

  /** @type {Map<string, { attempts: number, limitNotified: boolean, lastAssistant: unknown, pendingAgent: object | undefined, pendingMessage: object | undefined }>} */
  const sessions = new Map()
  /** @type {Map<object, string>} */
  const pendingByAgent = new Map()

  const stateOf = (sessionId) => {
    let state = sessions.get(sessionId)
    if (state === undefined) {
      state = { attempts: 0, limitNotified: false, lastAssistant: undefined, pendingAgent: undefined, pendingMessage: undefined }
      sessions.set(sessionId, state)
    }
    return state
  }

  /** Disarm any continuation waiting for this session's next idle boundary. */
  function clearPending(state) {
    if (state === undefined || state.pendingAgent === undefined) return
    pendingByAgent.delete(state.pendingAgent)
    state.pendingAgent = undefined
    state.pendingMessage = undefined
  }

  function dropState(sessionId) {
    const state = sessions.get(sessionId)
    if (state !== undefined) clearPending(state)
    sessions.delete(sessionId)
  }

  /**
   * Deliver one armed continuation after the agent has gone idle and after the
   * idle event dispatch has finished. `followup()` appends to the Session, so it
   * must never run inside `turn/end`: DSH's Session store holds its append guard
   * during that publication and would reject the append (session append cannot
   * reenter while another append is being published). Re-checks the live state
   * because a user message or another driver may have taken over.
   * @returns true only when the continuation was actually handed to the agent.
   */
  function deliver(agent, sessionId, message) {
    const state = sessions.get(sessionId)
    if (state === undefined || state.pendingAgent !== agent || state.pendingMessage !== message) return false
    // Consume the pending slot before followup(): its wake may start the next
    // turn synchronously, and that new turn must not cancel itself.
    clearPending(state)
    if (!enabled || maxAttempts <= 0) return false
    if (agent === null || typeof agent !== 'object') return false
    if (typeof agent.followup !== 'function') return false
    if (agent.status !== 'idle') return false
    if (agent.lifetimeSignal?.aborted === true) {
      sessions.delete(sessionId)
      return false
    }
    if (getAgents()?.get?.(sessionId) !== agent) {
      // The live agent was replaced (or the session was closed) after we armed
      // the continuation. Never deliver into a stale agent.
      sessions.delete(sessionId)
      return false
    }
    if (agent.inbox?.hasPending === true) return false
    if (state.attempts >= maxAttempts) {
      if (!state.limitNotified) {
        state.limitNotified = true
        log(`auto-continue limit reached (${state.attempts}/${maxAttempts}) for session ${sessionId}; stopping until user input or a completed turn`)
      }
      return false
    }
    try {
      agent.followup(message)
    } catch (error) {
      log(`auto-continue could not queue its message for session ${sessionId}: ${error?.message ?? String(error)}`)
      return false
    }
    state.attempts += 1
    state.limitNotified = false
    log(`auto-continue ${state.attempts}/${maxAttempts} queued for session ${sessionId} after a reasoning-only max-tokens turn`)
    return true
  }

  /**
   * Observe one `session/event`.
   * @returns true only when this call armed a pending continuation. The actual
   *   `followup()` happens later, on the agent's idle status transition.
   */
  function observe(session, event) {
    if (!enabled || maxAttempts <= 0) return false
    const sessionId = session?.id
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false
    if (event === null || typeof event !== 'object' || typeof event.type !== 'string') return false

    if (event.type === 'turn/start') {
      const state = stateOf(sessionId)
      clearPending(state)
      state.lastAssistant = undefined
      return false
    }

    if (event.type === 'assistant/message') {
      const state = stateOf(sessionId)
      clearPending(state)
      const message = event.data?.message ?? event.data
      if (message !== undefined && message !== null) state.lastAssistant = message
      return false
    }

    if (event.type === 'user/message') {
      const message = event.data?.message ?? event.data
      const state = sessions.get(sessionId)
      if (state !== undefined) {
        // Any user-role message cancels a waiting continuation: it means new
        // input is being admitted. Only real human input resets the budget;
        // runtime context, skill invocations, compaction checkpoints, retry or
        // resume messages and our own continuation must not reset the bound.
        clearPending(state)
        if (HUMAN_INPUT_SOURCE_KINDS.includes(message?.source?.kind)) {
          state.attempts = 0
          state.limitNotified = false
        }
      }
      return false
    }

    if (event.type !== 'turn/end') return false

    const state = sessions.get(sessionId)
    // Every turn end clears an armed-but-not-yet-delivered continuation. A
    // non-qualifying turn end also drops the state; a qualifying one re-arms it.
    clearPending(state)
    const reason = event.data?.reason
    if (reason?.kind !== 'max-tokens') {
      // A normal completion or any abort/error ends the stall streak.
      dropState(sessionId)
      return false
    }

    const lastAssistant = state?.lastAssistant
    if (state !== undefined) state.lastAssistant = undefined

    if (!isReasoningOnlyAssistant(lastAssistant)) {
      // Visible text or a tool call means the turn made progress; a later
      // reasoning-only stall starts with a fresh budget.
      dropState(sessionId)
      return false
    }

    const provider = lastAssistant?.source?.provider ?? session.requestHeader?.()?.config?.provider
    if (provider !== providerId) {
      dropState(sessionId)
      return false
    }

    const agent = getAgents()?.get?.(sessionId)
    if (agent === undefined || agent === null || typeof agent.followup !== 'function') {
      dropState(sessionId)
      return false
    }
    // `turn/end` is published while the driver still owns a running phase. An
    // already-idle/disposed agent must not be woken here.
    if (agent.status !== 'running') {
      dropState(sessionId)
      return false
    }
    if (agent.inbox?.hasPending === true) {
      // Queued user work owns the next turn; do not compete with it or count
      // this skipped attempt against the budget. The attempt count is kept so
      // a non-human pending message cannot silently refresh it.
      if (state.attempts === 0) dropState(sessionId)
      else clearPending(state)
      return false
    }

    if (state === undefined) return false
    if (state.attempts >= maxAttempts) {
      if (!state.limitNotified) {
        state.limitNotified = true
        log(`auto-continue limit reached (${state.attempts}/${maxAttempts}) for session ${sessionId}; stopping until user input or a completed turn`)
      }
      return false
    }
    if (typeof makeUserMessage !== 'function') {
      log(`auto-continue skipped for session ${sessionId}: user-message factory is unavailable`)
      return false
    }

    let message
    try {
      message = makeUserMessage({
        content: [{ type: 'text', text: AUTO_CONTINUE_TEXT }],
        source: { kind: AUTO_CONTINUE_SOURCE },
      })
    } catch (error) {
      log(`auto-continue could not build its message for session ${sessionId}: ${error?.message ?? String(error)}`)
      return false
    }

    clearPending(state)
    state.pendingAgent = agent
    state.pendingMessage = message
    pendingByAgent.set(agent, sessionId)
    return true
  }

  /**
   * Observe one `agent/status` payload. On idle, schedule the delivery of any
   * continuation armed for that agent. On running, cancel it because some
   * other driver took over before we could queue.
   * @returns true only when this call scheduled a pending delivery.
   */
  function observeStatus(agent, status) {
    if (!enabled || maxAttempts <= 0) return false
    if (agent === null || typeof agent !== 'object') return false
    if (status !== 'idle') {
      if (status === 'running') {
        const sessionId = pendingByAgent.get(agent)
        if (sessionId !== undefined) {
          const state = sessions.get(sessionId)
          if (state !== undefined) clearPending(state)
        }
      }
      return false
    }
    const sessionId = pendingByAgent.get(agent)
    if (sessionId === undefined) return false
    const state = sessions.get(sessionId)
    if (state === undefined || state.pendingAgent !== agent || state.pendingMessage === undefined) return false
    if (agent.status !== 'idle') {
      // Another idle listener may already have woken the agent (or queued input)
      // during the same dispatch; do not compete with that work.
      clearPending(state)
      return false
    }
    if (agent.lifetimeSignal?.aborted === true) {
      dropState(sessionId)
      return false
    }
    if (getAgents()?.get?.(sessionId) !== agent) {
      dropState(sessionId)
      return false
    }
    if (agent.inbox?.hasPending === true) {
      // A user message won the next turn; keep the attempt count so a non-human
      // pending message cannot silently refresh the bound.
      clearPending(state)
      return false
    }
    if (state.attempts >= maxAttempts) {
      clearPending(state)
      return false
    }
    const message = state.pendingMessage
    try {
      schedule(() => { deliver(agent, sessionId, message) })
    } catch (error) {
      clearPending(state)
      log(`auto-continue could not be scheduled for session ${sessionId}: ${error?.message ?? String(error)}`)
      return false
    }
    return true
  }

  return {
    observe,
    observeStatus,
    /** Read-only view for diagnostics and tests. */
    snapshot(sessionId) {
      const state = sessions.get(sessionId)
      return state === undefined
        ? undefined
        : {
          attempts: state.attempts,
          hasAssistant: state.lastAssistant !== undefined,
          pending: state.pendingAgent !== undefined,
          limitNotified: state.limitNotified,
        }
    },
  }
}
