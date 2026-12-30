/**
 * Optional, explicit auto-compaction for qwenwork models.
 *
 * DSH ships one profile-level `compaction-basic` plugin. This module never
 * writes the user's profile patch file directly and never turns compaction on
 * by default. When the user explicitly applies the setting from the panel it:
 *
 *   1. reads the live `compaction-basic` entry through the host's configEditor;
 *   2. adds or updates modelPolicies only for the enabled qwenwork models,
 *      preserving every other model policy and every other top-level key;
 *   3. enables the row only when the row was disabled, and remembers that it
 *      did so;
 *   4. on disable, restores the qwenwork policies it wrote (or removes the
 *      ones that did not exist before) and switches the row back off only when
 *      this plugin was the one that switched it on.
 *
 * The state file is plugin-owned bookkeeping, not DSH configuration. It is the
 * only way an explicit disable can know which policies were ours and what they
 * replaced, so it lives next to the other qwenwork state in $DSH_HOME.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { outputTokenLimit } from './catalog-store.mjs'
import { DEFAULT_OUTPUT_TOKENS } from './constants.mjs'

export const COMPACTION_ROW_ID = 'compaction-basic'
export const COMPACTION_STATE_FILENAME = '.qwenwork-compaction.json'
export const DEFAULT_COMPACTION_THRESHOLD_RATIO = 0.16
export const DEFAULT_COMPACTION_RETAIN_RATIO = 0.03
export const MIN_COMPACTION_THRESHOLD_RATIO = 0.01
export const MAX_COMPACTION_THRESHOLD_RATIO = 0.9
export const MAX_COMPACTION_RETAIN_RATIO = 0.5
/** DSH's default headroom for the pressure trigger, used only for the UI estimate. */
export const COMPACTION_HEADROOM_TOKENS = 32_768

export function compactionStatePath(dshHome) {
  return join(dshHome, COMPACTION_STATE_FILENAME)
}

/** The settings a fresh installation starts with: entirely off. */
export function defaultCompactionSettings() {
  return {
    enabled: false,
    thresholdRatio: DEFAULT_COMPACTION_THRESHOLD_RATIO,
    retainRatio: DEFAULT_COMPACTION_RETAIN_RATIO,
    summaryModel: '',
  }
}

const isRatio = (value, max) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max
const isRetainRatio = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_COMPACTION_RETAIN_RATIO

/**
 * Strict validation for a user-applied setting. `summaryModel: ''` means
 * "follow the current conversation model"; a non-empty value must be a string
 * (catalog membership is checked by the controller, which can fall back when
 * that model is currently switched off).
 */
export function validateCompactionSettings(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('未应用：压缩设置必须是对象')
  }
  if (typeof input.enabled !== 'boolean') throw new Error('未应用：启用自动压缩必须是布尔值')
  const thresholdRatio = input.thresholdRatio
  if (!isRatio(thresholdRatio, MAX_COMPACTION_THRESHOLD_RATIO)) {
    throw new Error('未应用：阈值比例必须在 ' + Math.round(MIN_COMPACTION_THRESHOLD_RATIO * 100) + '% 到 ' + Math.round(MAX_COMPACTION_THRESHOLD_RATIO * 100) + '% 之间')
  }
  if (thresholdRatio < MIN_COMPACTION_THRESHOLD_RATIO) {
    throw new Error('未应用：阈值比例必须在 ' + Math.round(MIN_COMPACTION_THRESHOLD_RATIO * 100) + '% 到 ' + Math.round(MAX_COMPACTION_THRESHOLD_RATIO * 100) + '% 之间')
  }
  const retainRatio = input.retainRatio
  if (!isRetainRatio(retainRatio)) {
    throw new Error('未应用：保留近期原文比例必须在 0% 到 ' + Math.round(MAX_COMPACTION_RETAIN_RATIO * 100) + '% 之间')
  }
  if (retainRatio >= thresholdRatio) {
    throw new Error('未应用：保留近期原文比例必须小于阈值比例')
  }
  if (typeof input.summaryModel !== 'string') throw new Error('未应用：摘要模型必须是字符串')
  const summaryModel = input.summaryModel.trim()
  return { enabled: input.enabled, thresholdRatio, retainRatio, summaryModel }
}

/** Tolerant load of our own state file: a corrupt or absent file means "off". */
export function parseStoredCompactionState(raw) {
  const base = {
    ...defaultCompactionSettings(),
    openedRow: false,
    ownedModels: [],
    previousPolicies: {},
    previousAuto: null,
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return base
  const settings = { ...base }
  if (raw.enabled === true) settings.enabled = true
  if (typeof raw.thresholdRatio === 'number' && isRatio(raw.thresholdRatio, MAX_COMPACTION_THRESHOLD_RATIO) && raw.thresholdRatio >= MIN_COMPACTION_THRESHOLD_RATIO) {
    settings.thresholdRatio = raw.thresholdRatio
  }
  if (isRetainRatio(raw.retainRatio) && raw.retainRatio < settings.thresholdRatio) settings.retainRatio = raw.retainRatio
  if (typeof raw.summaryModel === 'string') settings.summaryModel = raw.summaryModel.trim()
  settings.openedRow = raw.openedRow === true
  settings.ownedModels = Array.isArray(raw.ownedModels)
    ? [...new Set(raw.ownedModels.filter((model) => typeof model === 'string' && model.length > 0))]
    : []
  if (raw.previousPolicies !== null && typeof raw.previousPolicies === 'object' && !Array.isArray(raw.previousPolicies)) {
    for (const [model, policy] of Object.entries(raw.previousPolicies)) {
      if (typeof model !== 'string' || model.length === 0) continue
      if (policy === null) settings.previousPolicies[model] = null
      else if (typeof policy === 'object' && !Array.isArray(policy)) settings.previousPolicies[model] = clone(policy)
    }
  }
  const auto = raw.previousAuto
  if (auto !== null && typeof auto === 'object' && typeof auto.present === 'boolean') {
    settings.previousAuto = { present: auto.present, ...(auto.present ? { value: auto.value } : {}) }
  }
  return settings
}

/** The pressure-trigger token estimate the panel shows; it never affects DSH itself. */
export function estimateCompactionBudgets({ contextWindow, thresholdRatio, retainRatio, reservedOutputTokens = DEFAULT_OUTPUT_TOKENS, headroomTokens = COMPACTION_HEADROOM_TOKENS }) {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return { thresholdTokens: 0, retainTokens: 0 }
  const thresholdTokens = Math.max(0, Math.floor(Math.min(contextWindow * thresholdRatio, contextWindow - headroomTokens)))
  const messageBudget = Math.max(0, contextWindow - reservedOutputTokens)
  const retainTokens = retainRatio > 0 ? Math.floor(messageBudget * retainRatio) : 0
  return { thresholdTokens, retainTokens }
}

/**
 * The exact override fields this plugin owns in one qwenwork model policy.
 * Other keys that already belong to the user's policy are preserved by the
 * merge in planCompactionPolicies. An empty summary pair is DSH's documented
 * "follow the conversation's route" spelling.
 */
export function ownedCompactionPolicyFields(settings, model) {
  const fields = {
    provider: 'qwenwork',
    model,
    thresholdRatio: settings.thresholdRatio,
    retainTail: settings.retainRatio > 0,
    summarizationProvider: settings.summaryModel === '' ? '' : 'qwenwork',
    summarizationModel: settings.summaryModel,
  }
  if (settings.retainRatio > 0) fields.retainRatio = settings.retainRatio
  return fields
}

function mergePolicy(previous, settings, model) {
  const next = { ...clone(previous ?? {}), ...ownedCompactionPolicyFields(settings, model) }
  if (settings.retainRatio > 0) {
    // retainRatio and retainTokens are mutually exclusive in DSH.
    delete next.retainTokens
  } else {
    delete next.retainRatio
    delete next.retainTokens
  }
  return next
}

const isQwenworkPolicy = (policy) => policy !== null && typeof policy === 'object'
  && policy.provider === 'qwenwork' && typeof policy.model === 'string'

/**
 * Compute the next modelPolicies array and the ownership bookkeeping for one
 * apply/disable operation. Pure: no file or service access.
 *
 * - Policies for other providers and for qwenwork models we never owned are
 *   copied through untouched.
 * - The first time we touch a model, its previous policy (or null when it had
 *   none) is recorded so a later disable can restore it exactly.
 * - Models that were owned but are no longer desired are restored and dropped
 *   from ownership.
 */
export function planCompactionPolicies({ currentPolicies, desiredModels, settings, ownedModels, previousPolicies }) {
  if (currentPolicies !== undefined && !Array.isArray(currentPolicies)) {
    throw new Error('未应用：compaction-basic 的 modelPolicies 不是数组，未改动配置')
  }
  const existing = Array.isArray(currentPolicies) ? currentPolicies : []
  const owned = new Set(Array.isArray(ownedModels) ? ownedModels : [])
  const previous = {}
  if (previousPolicies !== null && typeof previousPolicies === 'object' && !Array.isArray(previousPolicies)) {
    for (const [model, policy] of Object.entries(previousPolicies)) {
      if (policy === null) previous[model] = null
      else if (policy !== undefined) previous[model] = clone(policy)
    }
  }
  const desired = new Set(Array.isArray(desiredModels) ? desiredModels : [])
  const nextPolicies = []
  const nextOwned = new Set()
  const handled = new Set()

  for (const policy of existing) {
    if (!isQwenworkPolicy(policy)) {
      nextPolicies.push(clone(policy))
      continue
    }
    const model = policy.model
    if (!desired.has(model) && !owned.has(model)) {
      nextPolicies.push(clone(policy))
      continue
    }
    handled.add(model)
    if (desired.has(model)) {
      if (!owned.has(model) && !Object.hasOwn(previous, model)) previous[model] = clone(policy)
      nextOwned.add(model)
      nextPolicies.push(mergePolicy(Object.hasOwn(previous, model) ? previous[model] : policy, settings, model))
    } else {
      // We owned this one, but the model is no longer desired (disabled or the
      // user removed it): restore whatever existed before our first touch.
      if (Object.hasOwn(previous, model)) {
        if (previous[model] !== null) nextPolicies.push(clone(previous[model]))
        delete previous[model]
      }
      // Without a recorded snapshot, an owned policy is still ours to remove.
    }
  }

  for (const model of desired) {
    if (handled.has(model)) continue
    if (!Object.hasOwn(previous, model)) previous[model] = null
    nextOwned.add(model)
    nextPolicies.push(mergePolicy(null, settings, model))
  }

  return {
    modelPolicies: nextPolicies,
    ownedModels: [...nextOwned],
    previousPolicies: previous,
  }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function messageOf(error) {
  return error && typeof error.message === 'string' ? error.message : String(error)
}

function interpretChange(result) {
  if (result === undefined || result === null) return { ok: true, needsRestart: false }
  if (result.application === 'failed') {
    const failure = result.error || {}
    return { ok: false, reason: failure.diagnostic || failure.code || '宿主的插件管理操作失败' }
  }
  if (result.application === 'cancelled') return { ok: false, reason: '宿主的插件管理操作已取消' }
  if (result.application === 'overridden') return { ok: false, reason: '被更高优先级的配置覆盖' }
  if (result.application === 'restart-required') return { ok: true, needsRestart: true }
  return { ok: true, needsRestart: false }
}

/**
 * Host-side controller for the optional compaction setting.
 *
 * Services are resolved lazily on each call so a missing or later-installed
 * DSH service cannot prevent the provider itself from loading, and so the
 * panel can report the actual reason instead of pretending the write worked.
 */
export function createCompactionController(options = {}) {
  const file = options.file
  if (typeof file !== 'string' || file.length === 0) throw new TypeError('compaction controller needs a state file path')
  const catalog = options.catalog
  if (catalog === undefined) throw new TypeError('compaction controller needs the model catalog')
  const log = options.log ?? (() => {})
  const getEditor = typeof options.getEditor === 'function' ? options.getEditor : () => options.editor
  const getPluginManager = typeof options.getPluginManager === 'function' ? options.getPluginManager : () => options.pluginManager

  let state = loadState()
  let lastError
  let lastNotice

  function loadState() {
    try {
      return parseStoredCompactionState(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return parseStoredCompactionState(undefined)
    }
  }

  function persist(next) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, ...next }, null, 2), { mode: 0o600 })
  }

  function enabledModels() {
    return catalog.listResolved().map((model) => ({
      id: model.id,
      name: model.name || model.id,
      contextWindow: model.contextWindow,
      reservedOutputTokens: outputTokenLimit(model),
    }))
  }

  function summaryWarningFor(models) {
    if (!state.enabled) return undefined
    if (state.summaryModel === '') return undefined
    if (models.some((model) => model.id === state.summaryModel)) return undefined
    if (catalog.get(state.summaryModel) === undefined) {
      return '已保存的摘要模型「' + state.summaryModel + '」不在当前目录中；重新应用会回退为跟随当前对话模型。'
    }
    return '已保存的摘要模型「' + state.summaryModel + '」当前已关闭；重新应用会回退为跟随当前对话模型。'
  }

  function targetsFor(models, settings) {
    return models
      .filter((model) => Number.isFinite(model.contextWindow) && model.contextWindow > 0)
      .map((model) => {
        const budget = estimateCompactionBudgets({
          contextWindow: model.contextWindow,
          thresholdRatio: settings.thresholdRatio,
          retainRatio: settings.retainRatio,
          reservedOutputTokens: model.reservedOutputTokens,
        })
        return {
          model: model.id,
          name: model.name,
          contextWindow: model.contextWindow,
          thresholdTokens: budget.thresholdTokens,
          retainTokens: budget.retainTokens,
        }
      })
  }

  async function hostFacts() {
    const editor = getEditor()
    const manager = getPluginManager()
    const facts = {
      rows: [],
      entry: undefined,
      editor: editor !== undefined && editor !== null && typeof editor.entries === 'function' && typeof editor.editRow === 'function' ? editor : undefined,
      manager: manager !== undefined && manager !== null && typeof manager.listPlugins === 'function' ? manager : undefined,
      rowInfo: undefined,
      rowEnabled: false,
      rowActive: false,
      rowConfig: {},
      error: undefined,
    }
    if (facts.editor === undefined) {
      facts.error = '当前 DSH 没有提供 configEditor 服务'
      return facts
    }
    try {
      facts.rows = facts.editor.entries()
      facts.entry = facts.rows.find((entry) => entry?.options?.id === COMPACTION_ROW_ID)
    } catch (error) {
      facts.error = '读取 compaction-basic 配置行失败：' + messageOf(error)
      return facts
    }
    if (facts.manager !== undefined) {
      try {
        const rows = await facts.manager.listPlugins()
        facts.rowInfo = Array.isArray(rows)
          ? rows.find((row) => row?.patchId === COMPACTION_ROW_ID || row?.rowId === COMPACTION_ROW_ID)
          : undefined
      } catch (error) {
        facts.error = '读取插件行状态失败：' + messageOf(error)
      }
    }
    facts.rowActive = facts.entry?.fiber !== undefined
    facts.rowEnabled = facts.rowInfo !== undefined ? facts.rowInfo.enabled === true : facts.rowActive
    facts.rowConfig = facts.entry?.options?.config !== null && typeof facts.entry?.options?.config === 'object'
      ? facts.entry.options.config
      : {}
    return facts
  }

  async function status() {
    const models = enabledModels()
    const targets = targetsFor(models, state)
    const facts = await hostFacts()
    const rowConfig = facts.rowConfig || {}
    const policies = Array.isArray(rowConfig.modelPolicies) ? rowConfig.modelPolicies : []
    const ownedPresent = state.ownedModels.filter((model) => policies.some((policy) => policy?.provider === 'qwenwork' && policy.model === model))
    const rowAuto = rowConfig.auto === true
    const rowFound = facts.entry !== undefined
    const hasEditor = facts.editor !== undefined
    const hasManager = facts.manager !== undefined
    const rowAddressable = facts.rowInfo !== undefined
      && typeof facts.rowInfo.entryId === 'string'
      && facts.rowInfo.entryId.length > 0
      && typeof facts.rowInfo.readOnlyReason !== 'string'
    const canEnable = hasEditor && rowFound && (facts.rowEnabled || (hasManager && rowAddressable))
    const applied = state.enabled && rowFound && facts.rowActive && rowAuto
      && state.ownedModels.length > 0 && ownedPresent.length === state.ownedModels.length
    let reason
    if (state.enabled) {
      if (!hasEditor) reason = '未应用：当前 DSH 没有提供 configEditor 服务'
      else if (!rowFound) reason = '未应用：未找到 compaction-basic 配置行'
      else if (!facts.rowActive) {
        reason = facts.rowEnabled
          ? '已写入，但 compaction-basic 尚未运行；请稍后刷新，若仍未生效请重启宿主或重新应用'
          : facts.error
            ? '未应用：' + facts.error
            : '未应用：compaction-basic 行处于禁用状态，请重新应用'
      } else if (!rowAuto) reason = '未应用：compaction-basic 的 auto 未开启，请重新应用'
      else if (ownedPresent.length !== state.ownedModels.length) reason = '未应用：部分 qwenwork 压缩策略缺失，请重新应用'
    } else if (!hasEditor) {
      reason = '未应用：当前 DSH 没有提供 configEditor 服务，无法写入自动压缩设置'
    } else if (!rowFound) {
      reason = '未应用：未找到 compaction-basic 配置行，无法写入自动压缩设置'
    } else if (!canEnable) {
      if (!facts.rowEnabled && !hasManager) {
        reason = '未应用：当前 DSH 没有提供 pluginManager 服务，无法启用处于禁用状态的 compaction-basic 行'
      } else if (!facts.rowEnabled && facts.rowInfo === undefined) {
        reason = '未应用：插件管理器没有列出 compaction-basic 行，无法启用它'
      } else if (!facts.rowEnabled && typeof facts.rowInfo?.readOnlyReason === 'string') {
        reason = '未应用：compaction-basic 行不可由本插件管理（' + facts.rowInfo.readOnlyReason + '）'
      } else {
        reason = '未应用：当前无法写入 compaction-basic 配置行'
      }
    }
    const summaryWarning = summaryWarningFor(models)
    const notice = lastNotice || (state.enabled && summaryWarning !== undefined ? summaryWarning : undefined)
    return {
      enabled: state.enabled,
      thresholdRatio: state.thresholdRatio,
      retainRatio: state.retainRatio,
      summaryModel: state.summaryModel,
      openedRow: state.openedRow,
      ownedModels: [...state.ownedModels],
      targets,
      estimate: targets.length === 0
        ? undefined
        : {
            minThreshold: Math.min(...targets.map((target) => target.thresholdTokens)),
            maxThreshold: Math.max(...targets.map((target) => target.thresholdTokens)),
            minRetain: Math.min(...targets.map((target) => target.retainTokens)),
            maxRetain: Math.max(...targets.map((target) => target.retainTokens)),
          },
      applied,
      rowFound,
      rowEnabled: facts.rowEnabled,
      rowActive: facts.rowActive,
      rowAuto,
      available: hasEditor && rowFound,
      canApply: state.enabled ? hasEditor && rowFound : canEnable,
      host: {
        configEditor: hasEditor,
        pluginManager: hasManager,
        rowFound,
        rowEnabled: facts.rowEnabled,
        rowActive: facts.rowActive,
      },
      reason,
      notice,
      summaryWarning,
      error: lastError,
    }
  }

  /** Interpret a plugin-manager result, treating only failed/cancelled/overridden as failures. */
  function failureFor(result, action) {
    const outcome = interpretChange(result)
    if (outcome.ok) return undefined
    return '未应用：' + action + '失败：' + outcome.reason
  }

  async function apply(body) {
    lastError = undefined
    lastNotice = undefined
    let previousState = state
    let editor
    let entry
    let manager
    let rowInfo
    let beforeConfig
    let rowEnabled = false
    let needEnable = false
    let needDisable = false
    let changedRow = false
    try {
      const settings = validateCompactionSettings({ ...state, ...(body && typeof body === 'object' ? body : {}) })
      const models = enabledModels()
      if (settings.enabled && models.length === 0) {
        throw new Error('未应用：没有已启用的 qwenwork 模型，无法写入压缩策略')
      }
      if (settings.enabled && settings.summaryModel !== '') {
        if (catalog.get(settings.summaryModel) === undefined) {
          throw new Error('未应用：摘要模型不在当前目录中：' + settings.summaryModel)
        }
        if (!models.some((model) => model.id === settings.summaryModel)) {
          lastNotice = '所选摘要模型「' + settings.summaryModel + '」当前已关闭，已回退为跟随当前对话模型。'
          settings.summaryModel = ''
        }
      }

      // Nothing to change on the host when compaction is off, was already off
      // and nothing of ours remains there: remember the preference without
      // touching compaction-basic at all.
      if (!settings.enabled && !state.enabled && state.ownedModels.length === 0 && state.openedRow === false) {
        persist({
          ...settings,
          openedRow: false,
          ownedModels: [],
          previousPolicies: {},
          previousAuto: null,
        })
        state = { ...settings, openedRow: false, ownedModels: [], previousPolicies: {}, previousAuto: null }
        return { ok: true, compaction: await status(), notice: undefined, needsRestart: false }
      }

      editor = getEditor()
      if (editor === undefined || editor === null || typeof editor.entries !== 'function' || typeof editor.editRow !== 'function') {
        throw new Error('未应用：当前 DSH 没有提供 configEditor 服务，无法写入自动压缩设置')
      }
      entry = editor.entries().find((candidate) => candidate?.options?.id === COMPACTION_ROW_ID)
      if (entry === undefined) {
        throw new Error('未应用：未找到 compaction-basic 配置行，无法写入自动压缩设置')
      }
      beforeConfig = clone(entry.options?.config ?? {})
      if (beforeConfig.modelPolicies !== undefined && !Array.isArray(beforeConfig.modelPolicies)) {
        throw new Error('未应用：compaction-basic 的 modelPolicies 不是数组，未改动配置')
      }

      manager = getPluginManager()
      if (manager !== undefined && manager !== null && typeof manager.listPlugins === 'function') {
        const rows = await manager.listPlugins()
        rowInfo = Array.isArray(rows)
          ? rows.find((row) => row?.patchId === COMPACTION_ROW_ID || row?.rowId === COMPACTION_ROW_ID)
          : undefined
      }
      const rowActive = entry.fiber !== undefined
      rowEnabled = rowInfo !== undefined ? rowInfo.enabled === true : rowActive
      needEnable = settings.enabled && !rowEnabled
      needDisable = !settings.enabled && state.openedRow === true && rowEnabled

      const managerReady = manager !== undefined && manager !== null
        && typeof manager.setPluginEnabled === 'function' && typeof manager.listPlugins === 'function'
      if ((needEnable || needDisable) && !managerReady) {
        throw new Error('未应用：当前 DSH 没有提供 pluginManager 服务，无法' + (needEnable ? '启用' : '恢复禁用') + ' compaction-basic 行')
      }
      if (needEnable || needDisable) {
        if (rowInfo === undefined || typeof rowInfo.entryId !== 'string' || rowInfo.entryId.length === 0) {
          throw new Error('未应用：无法定位 compaction-basic 的插件行，未改动配置')
        }
        if (typeof rowInfo.readOnlyReason === 'string') {
          throw new Error('未应用：compaction-basic 行不可由本插件管理（' + rowInfo.readOnlyReason + '）')
        }
      }

      const desiredModels = settings.enabled ? models.map((model) => model.id) : []
      const plan = planCompactionPolicies({
        currentPolicies: beforeConfig.modelPolicies,
        desiredModels,
        settings,
        ownedModels: state.ownedModels,
        previousPolicies: state.previousPolicies,
      })

      let nextConfig
      let nextPreviousAuto = null
      if (settings.enabled) {
        nextPreviousAuto = state.enabled && state.previousAuto !== null
          ? state.previousAuto
          : { present: Object.hasOwn(beforeConfig, 'auto'), ...(Object.hasOwn(beforeConfig, 'auto') ? { value: beforeConfig.auto } : {}) }
        nextConfig = { ...clone(beforeConfig), auto: true, modelPolicies: plan.modelPolicies }
      } else {
        nextConfig = { ...clone(beforeConfig), modelPolicies: plan.modelPolicies }
        if (state.previousAuto !== null) {
          if (state.previousAuto.present) nextConfig.auto = state.previousAuto.value
          else delete nextConfig.auto
        }
      }

      // Let DSH validate and reconcile; on rejection editRow restores the file.
      try {
        await editor.editRow(entry, () => clone(nextConfig))
        changedRow = true
      } catch (error) {
        throw new Error('未应用：写入 compaction-basic 失败：' + messageOf(error))
      }

      let needsRestart = false
      if (needEnable) {
        const result = await manager.setPluginEnabled(rowInfo.entryId, true)
        const failure = failureFor(result, '启用 compaction-basic ')
        if (failure !== undefined) {
          await rollbackRow(editor, entry, beforeConfig)
          await restoreEnabled(manager, rowInfo, false)
          throw new Error(failure)
        }
        needsRestart = interpretChange(result).needsRestart
        if (needsRestart) lastNotice = '压缩策略已写入；宿主将在重启后启用 compaction-basic。'
      } else if (needDisable) {
        const result = await manager.setPluginEnabled(rowInfo.entryId, false)
        const failure = failureFor(result, '恢复 compaction-basic 的禁用状态')
        if (failure !== undefined) {
          await rollbackRow(editor, entry, beforeConfig)
          await restoreEnabled(manager, rowInfo, true)
          throw new Error(failure)
        }
        needsRestart = interpretChange(result).needsRestart
        if (needsRestart) lastNotice = '压缩策略已撤销；宿主将在重启后恢复 compaction-basic 的禁用状态。'
      }

      const nextState = {
        enabled: settings.enabled,
        thresholdRatio: settings.thresholdRatio,
        retainRatio: settings.retainRatio,
        summaryModel: settings.summaryModel,
        openedRow: settings.enabled ? state.openedRow || (needEnable && rowInfo !== undefined) : false,
        ownedModels: settings.enabled ? plan.ownedModels : [],
        previousPolicies: settings.enabled ? plan.previousPolicies : {},
        previousAuto: settings.enabled ? nextPreviousAuto : null,
      }
      try {
        persist(nextState)
      } catch (error) {
        // The host write happened but our bookkeeping cannot be stored; undo
        // the host side so the panel does not report a half-applied state.
        await rollbackRow(editor, entry, beforeConfig)
        if (needEnable) await restoreEnabled(manager, rowInfo, false)
        if (needDisable) await restoreEnabled(manager, rowInfo, true)
        throw new Error('未应用：无法保存压缩设置状态：' + messageOf(error))
      }
      state = nextState
      log('compaction: ' + (settings.enabled ? 'enabled for ' + plan.ownedModels.join(', ') : 'disabled'))
      return { ok: true, compaction: await status(), notice: lastNotice, needsRestart }
    } catch (error) {
      const message = error && messageOf(error).startsWith('未应用：') ? messageOf(error) : '未应用：' + messageOf(error)
      lastError = message
      lastNotice = undefined
      state = previousState
      log('compaction: ' + message)
      throw new Error(message)
    }
  }

  async function rollbackRow(editor, entry, beforeConfig) {
    try {
      await editor.editRow(entry, () => clone(beforeConfig))
      return true
    } catch (error) {
      log('compaction: rollback of compaction-basic failed: ' + messageOf(error))
      return false
    }
  }

  async function restoreEnabled(manager, rowInfo, enabled) {
    if (manager === undefined || manager === null || typeof manager.setPluginEnabled !== 'function' || rowInfo === undefined) return
    try {
      await manager.setPluginEnabled(rowInfo.entryId, enabled)
    } catch (error) {
      log('compaction: best-effort plugin enablement restore failed: ' + messageOf(error))
    }
  }

  return { status, apply }
}
