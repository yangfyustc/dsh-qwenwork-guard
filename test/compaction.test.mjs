import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  COMPACTION_ROW_ID,
  createCompactionController,
  defaultCompactionSettings,
  estimateCompactionBudgets,
  ownedCompactionPolicyFields,
  parseStoredCompactionState,
  planCompactionPolicies,
  validateCompactionSettings,
} from '../lib/compaction.mjs'

const ENABLE = { enabled: true, thresholdRatio: 0.16, retainRatio: 0.03, summaryModel: '' }
const clone = (value) => JSON.parse(JSON.stringify(value))

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qwenwork-compaction-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeCatalog(models = [
  { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1_000_000 },
  { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', contextWindow: 500_000 },
]) {
  const rows = models.map((model) => ({
    id: model.id,
    key: model.id,
    name: model.name || model.id,
    contextWindow: model.contextWindow ?? 1_000_000,
    ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
    disabled: model.disabled === true,
  }))
  return {
    rows,
    listResolved() {
      return rows.filter((row) => !row.disabled).map((row) => ({ ...row }))
    },
    get(id) {
      const row = rows.find((candidate) => candidate.id === id)
      return row === undefined ? undefined : { ...row }
    },
    setDisabled(id, disabled) {
      const row = rows.find((candidate) => candidate.id === id)
      assert.ok(row, 'unknown fake model ' + id)
      row.disabled = disabled
    },
  }
}

function makeHost(options = {}) {
  const config = {}
  if (options.hasAuto !== false) config.auto = options.auto ?? true
  if (options.modelPolicies !== undefined) config.modelPolicies = clone(options.modelPolicies)
  const entry = {
    options: { id: COMPACTION_ROW_ID, config },
    ...(options.rowEnabled !== false ? { fiber: {} } : {}),
  }
  let enabled = options.rowEnabled !== false
  const edits = []
  const toggles = []
  const editor = {
    entries() {
      return [entry]
    },
    async editRow(target, change) {
      assert.equal(target, entry)
      const next = change(clone(target.options.config))
      edits.push(clone(next))
      target.options.config = next
    },
  }
  const manager = {
    async listPlugins() {
      if (options.omitRowInfo) return []
      return [{
        patchId: COMPACTION_ROW_ID,
        entryId: 'row-1',
        enabled,
        ...(options.readOnlyReason ? { readOnlyReason: options.readOnlyReason } : {}),
      }]
    },
    async setPluginEnabled(entryId, next) {
      toggles.push({ entryId, enabled: next })
      const result = typeof options.setResult === 'function' ? options.setResult(next) : options.setResult
      if (result && result.application === 'failed') return result
      enabled = next
      if (result && result.application === 'restart-required') {
        return { application: 'restart-required', target: entryId, enabled: next, changed: true, restartReason: 'reload required' }
      }
      if (next) entry.fiber = {}
      else delete entry.fiber
      return { application: 'applied', target: entryId, enabled: next, changed: true }
    },
  }
  return {
    entry,
    editor,
    manager,
    edits,
    toggles,
    get config() { return entry.options.config },
    get enabled() { return enabled },
    get active() { return entry.fiber !== undefined },
  }
}

function makeController(t, host, catalog) {
  const dir = tempDir(t)
  const file = join(dir, '.qwenwork-compaction.json')
  const controller = createCompactionController({
    file,
    catalog,
    getEditor: () => host.editor,
    getPluginManager: () => host.manager,
    log: () => {},
  })
  return { controller, file, dir }
}

test('compaction defaults are off and the documented 1M estimate stays at 160k / 29k', () => {
  assert.deepEqual(defaultCompactionSettings(), {
    enabled: false,
    thresholdRatio: 0.16,
    retainRatio: 0.03,
    summaryModel: '',
  })
  assert.deepEqual(estimateCompactionBudgets({
    contextWindow: 1_000_000,
    thresholdRatio: 0.16,
    retainRatio: 0.03,
    reservedOutputTokens: 32_768,
  }), { thresholdTokens: 160_000, retainTokens: 29_016 })
  assert.equal(estimateCompactionBudgets({
    contextWindow: 200_000,
    thresholdRatio: 0.9,
    retainRatio: 0.03,
    reservedOutputTokens: 32_768,
  }).thresholdTokens, 167_232, 'headroom caps the 90% ratio on a 200K window')
  assert.equal(estimateCompactionBudgets({
    contextWindow: 500_000,
    thresholdRatio: 0.16,
    retainRatio: 0,
    reservedOutputTokens: 32_768,
  }).retainTokens, 0)
  assert.deepEqual(parseStoredCompactionState({ enabled: true, thresholdRatio: 0.16, retainRatio: 0.03 }), {
    enabled: true,
    thresholdRatio: 0.16,
    retainRatio: 0.03,
    summaryModel: '',
    openedRow: false,
    ownedModels: [],
    previousPolicies: {},
    previousAuto: null,
  })
  assert.equal(parseStoredCompactionState({ enabled: true, thresholdRatio: 0.9, retainRatio: 0.03 }).enabled, true)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, enabled: 'yes' }), /启用自动压缩必须是布尔值/)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, thresholdRatio: 0.95 }), /阈值比例/)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, thresholdRatio: 0 }), /阈值比例/)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, retainRatio: -0.01 }), /保留近期原文比例/)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, retainRatio: 0.16 }), /必须小于阈值比例/)
  assert.throws(() => validateCompactionSettings({ ...ENABLE, summaryModel: 42 }), /摘要模型必须是字符串/)
  assert.deepEqual(validateCompactionSettings({ ...ENABLE, summaryModel: '  deepseek-flash  ' }).summaryModel, 'deepseek-flash')
})

test('policy fields always keep summarization as a valid pair and retainRatio/retainTokens exclusive', () => {
  assert.deepEqual(ownedCompactionPolicyFields(ENABLE, 'deepseek-flash'), {
    provider: 'qwenwork',
    model: 'deepseek-flash',
    thresholdRatio: 0.16,
    retainTail: true,
    summarizationProvider: '',
    summarizationModel: '',
    retainRatio: 0.03,
  })
  assert.deepEqual(ownedCompactionPolicyFields({ ...ENABLE, summaryModel: 'qwen3.8-flash' }, 'deepseek-flash'), {
    provider: 'qwenwork',
    model: 'deepseek-flash',
    thresholdRatio: 0.16,
    retainTail: true,
    summarizationProvider: 'qwenwork',
    summarizationModel: 'qwen3.8-flash',
    retainRatio: 0.03,
  })
  const noRetain = ownedCompactionPolicyFields({ ...ENABLE, retainRatio: 0 }, 'deepseek-flash')
  assert.equal(noRetain.retainTail, false)
  assert.equal(Object.hasOwn(noRetain, 'retainRatio'), false)
})

test('plan only touches qwenwork models it owns, snapshots their old policy and restores it exactly', () => {
  const existing = [
    { provider: 'qwenwork', model: 'deepseek-flash', thresholdRatio: 0.7, retainTokens: 12_000, quoteRatio: 0.2 },
    { provider: 'deepseek', model: 'deepseek-chat', thresholdRatio: 0.8 },
    { provider: 'qwenwork', model: 'unrelated-model', thresholdRatio: 0.2 },
  ]
  const snapshot = clone(existing)
  const enabled = planCompactionPolicies({
    currentPolicies: existing,
    desiredModels: ['deepseek-flash', 'qwen3.8-flash'],
    settings: { ...ENABLE, summaryModel: 'qwen3.8-flash' },
    ownedModels: [],
    previousPolicies: {},
  })
  assert.deepEqual(existing, snapshot, 'pure planner must not mutate current policies')
  assert.deepEqual(enabled.ownedModels, ['deepseek-flash', 'qwen3.8-flash'])
  assert.deepEqual(enabled.previousPolicies['deepseek-flash'], snapshot[0])
  assert.equal(enabled.previousPolicies['qwen3.8-flash'], null)
  assert.deepEqual(enabled.modelPolicies[1], snapshot[1], 'other provider policy is copied untouched')
  assert.deepEqual(enabled.modelPolicies[2], snapshot[2], 'unowned qwenwork policy is copied untouched')
  const merged = enabled.modelPolicies.find((policy) => policy.provider === 'qwenwork' && policy.model === 'deepseek-flash')
  assert.deepEqual(merged, {
    provider: 'qwenwork',
    model: 'deepseek-flash',
    thresholdRatio: 0.16,
    retainTail: true,
    summarizationProvider: 'qwenwork',
    summarizationModel: 'qwen3.8-flash',
    retainRatio: 0.03,
    quoteRatio: 0.2,
  }, 'existing user keys survive, retainTokens is removed when retainRatio is written')
  assert.equal(enabled.modelPolicies.filter((policy) => policy.provider === 'qwenwork' && policy.model === 'deepseek-flash').length, 1)
  assert.equal(Object.hasOwn(merged, 'retainTokens'), false)

  const disabled = planCompactionPolicies({
    currentPolicies: enabled.modelPolicies,
    desiredModels: [],
    settings: ENABLE,
    ownedModels: enabled.ownedModels,
    previousPolicies: enabled.previousPolicies,
  })
  assert.deepEqual(disabled.ownedModels, [])
  assert.deepEqual(disabled.previousPolicies, {})
  assert.deepEqual(disabled.modelPolicies, snapshot, 'disable restores the exact pre-plugin policies and drops qwen3.8-flash')
})

test('re-applying after a model is switched off drops its qwenwork policy and keeps the rest', () => {
  const existing = [{ provider: 'deepseek', model: 'deepseek-chat', thresholdRatio: 0.8 }]
  const first = planCompactionPolicies({
    currentPolicies: existing,
    desiredModels: ['deepseek-flash', 'qwen3.8-flash'],
    settings: ENABLE,
    ownedModels: [],
    previousPolicies: {},
  })
  const second = planCompactionPolicies({
    currentPolicies: first.modelPolicies,
    desiredModels: ['deepseek-flash'],
    settings: ENABLE,
    ownedModels: first.ownedModels,
    previousPolicies: first.previousPolicies,
  })
  assert.deepEqual(second.ownedModels, ['deepseek-flash'])
  assert.equal(second.modelPolicies.some((policy) => policy.provider === 'qwenwork' && policy.model === 'qwen3.8-flash'), false)
  assert.equal(second.modelPolicies.filter((policy) => policy.provider === 'qwenwork').length, 1)
  assert.equal(second.modelPolicies.some((policy) => policy.provider === 'deepseek'), true)
  assert.equal(second.previousPolicies['qwen3.8-flash'], undefined)
  assert.deepEqual(second.previousPolicies['deepseek-flash'], null)
})

test('controller enables a disabled row, writes only qwenwork policies and restores disabled state on disable', async (t) => {
  const host = makeHost({
    rowEnabled: false,
    hasAuto: false,
    modelPolicies: [{ provider: 'deepseek', model: 'deepseek-chat', thresholdRatio: 0.9 }],
  })
  const catalog = makeCatalog()
  const { controller, file } = makeController(t, host, catalog)
  const before = clone(host.config)

  const initial = await controller.status()
  assert.equal(initial.enabled, false)
  assert.equal(initial.applied, false)
  assert.equal(initial.canApply, true)
  assert.equal(initial.rowEnabled, false)
  assert.equal(initial.targets.length, 2)
  assert.deepEqual(initial.targets[0], {
    model: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 1_000_000,
    thresholdTokens: 160_000,
    retainTokens: 26_067,
  })
  assert.equal(existsSync(file), false, 'status alone must not create the state file')

  const enabled = await controller.apply(ENABLE)
  assert.equal(enabled.ok, true)
  assert.equal(enabled.compaction.applied, true)
  assert.equal(enabled.compaction.enabled, true)
  assert.equal(enabled.compaction.openedRow, true)
  assert.deepEqual(enabled.compaction.ownedModels, ['deepseek-flash', 'qwen3.8-flash'])
  assert.equal(enabled.compaction.targets[0].thresholdTokens, 160_000)
  assert.equal(host.config.auto, true)
  assert.deepEqual(host.toggles, [{ entryId: 'row-1', enabled: true }])
  assert.equal(host.active, true)
  assert.equal(host.config.modelPolicies[0].provider, 'deepseek')
  assert.deepEqual(host.config.modelPolicies[0], before.modelPolicies[0])
  const firstPolicy = host.config.modelPolicies.find((policy) => policy.provider === 'qwenwork' && policy.model === 'deepseek-flash')
  assert.deepEqual(firstPolicy, {
    provider: 'qwenwork',
    model: 'deepseek-flash',
    thresholdRatio: 0.16,
    retainTail: true,
    summarizationProvider: '',
    summarizationModel: '',
    retainRatio: 0.03,
  })
  assert.equal(host.config.modelPolicies.filter((policy) => policy.provider === 'qwenwork' && policy.model === 'qwen3.8-flash').length, 1)
  assert.equal(existsSync(file), true)
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.version, 1)
  assert.equal(stored.enabled, true)
  assert.equal(stored.openedRow, true)
  assert.deepEqual(stored.ownedModels, ['deepseek-flash', 'qwen3.8-flash'])
  assert.deepEqual(stored.previousAuto, { present: false })

  const disabled = await controller.apply({ enabled: false })
  assert.equal(disabled.ok, true)
  assert.equal(disabled.compaction.enabled, false)
  assert.equal(disabled.compaction.applied, false)
  assert.equal(disabled.compaction.openedRow, false)
  assert.deepEqual(disabled.compaction.ownedModels, [])
  assert.equal(host.enabled, false)
  assert.equal(host.active, false)
  assert.deepEqual(host.toggles, [{ entryId: 'row-1', enabled: true }, { entryId: 'row-1', enabled: false }])
  assert.deepEqual(host.config, before, 'disable removes our policies, restores absent auto and keeps other providers')
  const storedAfter = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(storedAfter.enabled, false)
  assert.equal(storedAfter.openedRow, false)
  assert.deepEqual(storedAfter.ownedModels, [])
  assert.deepEqual(storedAfter.previousPolicies, {})
})

test('controller leaves a row the user enabled alone when disabling, removing only our policies', async (t) => {
  const existing = [{ provider: 'qwenwork', model: 'deepseek-flash', thresholdRatio: 0.8 }]
  const host = makeHost({ rowEnabled: true, auto: true, modelPolicies: existing })
  const catalog = makeCatalog()
  const { controller } = makeController(t, host, catalog)
  const enabled = await controller.apply(ENABLE)
  assert.equal(enabled.compaction.openedRow, false)
  assert.deepEqual(host.toggles, [], 'already enabled row is not toggled')
  assert.equal(host.config.modelPolicies[0].thresholdRatio, 0.16)
  assert.deepEqual(JSON.parse(JSON.stringify(host.config.modelPolicies[0])), {
    provider: 'qwenwork',
    model: 'deepseek-flash',
    thresholdRatio: 0.16,
    retainTail: true,
    summarizationProvider: '',
    summarizationModel: '',
    retainRatio: 0.03,
  })
  const disabled = await controller.apply({ enabled: false })
  assert.equal(disabled.ok, true)
  assert.equal(host.enabled, true, 'the row was already enabled before this plugin, so it stays enabled')
  assert.equal(host.active, true)
  assert.deepEqual(host.toggles, [])
  assert.deepEqual(host.config.modelPolicies, existing, 'the user policy this plugin touched is restored')
  assert.equal(host.config.auto, true)
})

test('summary model follows the conversation by default and falls back visibly when switched off', async (t) => {
  const host = makeHost({ rowEnabled: false, hasAuto: false })
  const catalog = makeCatalog([
    { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1_000_000 },
    { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', contextWindow: 500_000 },
  ])
  const { controller } = makeController(t, host, catalog)
  const withSummary = await controller.apply({ ...ENABLE, summaryModel: 'qwen3.8-flash' })
  assert.equal(withSummary.ok, true)
  assert.equal(withSummary.compaction.summaryModel, 'qwen3.8-flash')
  let policy = host.config.modelPolicies.find((row) => row.model === 'deepseek-flash')
  assert.equal(policy.summarizationProvider, 'qwenwork')
  assert.equal(policy.summarizationModel, 'qwen3.8-flash')

  catalog.setDisabled('qwen3.8-flash', true)
  const warning = await controller.status()
  assert.match(warning.summaryWarning, /当前已关闭/)
  assert.equal(warning.enabled, true)
  assert.equal(warning.applied, true, 'existing policy remains applied until the user re-applies')

  const fallback = await controller.apply({ ...ENABLE, summaryModel: 'qwen3.8-flash' })
  assert.match(fallback.notice, /已回退为跟随当前对话模型/)
  assert.equal(fallback.compaction.summaryModel, '')
  assert.equal(fallback.compaction.summaryWarning, undefined)
  policy = host.config.modelPolicies.find((row) => row.model === 'deepseek-flash')
  assert.equal(policy.summarizationProvider, '')
  assert.equal(policy.summarizationModel, '')
  assert.equal(host.config.modelPolicies.some((row) => row.provider === 'qwenwork' && row.model === 'qwen3.8-flash'), false)

  await assert.rejects(
    controller.apply({ ...ENABLE, summaryModel: 'not-in-catalog' }),
    /未应用：摘要模型不在当前目录中/,
  )
})

test('missing configEditor or pluginManager reports 未应用 and never pretends the write succeeded', async (t) => {
  const catalog = makeCatalog()
  const dir = tempDir(t)
  const file = join(dir, '.qwenwork-compaction.json')
  const noEditor = createCompactionController({ file, catalog, getEditor: () => undefined, getPluginManager: () => undefined })
  const status = await noEditor.status()
  assert.equal(status.available, false)
  assert.equal(status.canApply, false)
  assert.equal(status.applied, false)
  assert.equal(status.host.configEditor, false)
  assert.match(status.reason, /configEditor 服务/)
  await assert.rejects(noEditor.apply(ENABLE), /未应用：当前 DSH 没有提供 configEditor 服务/)
  assert.equal(existsSync(file), false, 'a failed apply must not persist ownership state')
  const after = await noEditor.status()
  assert.match(after.error, /未应用：当前 DSH 没有提供 configEditor 服务/)
  assert.equal(after.applied, false)

  const host = makeHost({ rowEnabled: false, hasAuto: false })
  const noManager = createCompactionController({
    file: join(dir, 'second.json'),
    catalog,
    getEditor: () => host.editor,
    getPluginManager: () => undefined,
  })
  const before = clone(host.config)
  const managerStatus = await noManager.status()
  assert.equal(managerStatus.canApply, false)
  assert.equal(managerStatus.rowEnabled, false)
  assert.match(managerStatus.reason, /pluginManager 服务/)
  await assert.rejects(noManager.apply(ENABLE), /未应用：当前 DSH 没有提供 pluginManager 服务/)
  assert.deepEqual(host.config, before)
  assert.deepEqual(host.edits, [])
  assert.equal(existsSync(join(dir, 'second.json')), false)
})

test('a pluginManager failure rolls the row config back and leaves no ownership state', async (t) => {
  const host = makeHost({
    rowEnabled: false,
    hasAuto: false,
    modelPolicies: [{ provider: 'deepseek', model: 'deepseek-chat', thresholdRatio: 0.9 }],
    setResult: { application: 'failed', error: { code: 'reload-failed', diagnostic: 'registry refused reload' } },
  })
  const catalog = makeCatalog()
  const { controller, file } = makeController(t, host, catalog)
  const before = clone(host.config)
  await assert.rejects(
    controller.apply(ENABLE),
    /未应用：启用 compaction-basic 失败：registry refused reload/,
  )
  assert.equal(host.edits.length, 2, 'the host write is rolled back after the failed enable')
  assert.deepEqual(host.edits[0].auto, true)
  assert.deepEqual(host.edits[1], before)
  assert.deepEqual(host.config, before)
  assert.equal(host.enabled, false)
  assert.equal(existsSync(file), false)
  const status = await controller.status()
  assert.equal(status.applied, false)
  assert.match(status.error, /registry refused reload/)
})

test('a restart-required enable is saved but shown as pending, never as applied', async (t) => {
  const host = makeHost({ rowEnabled: false, hasAuto: false, setResult: { application: 'restart-required' } })
  const catalog = makeCatalog()
  const { controller, file } = makeController(t, host, catalog)
  const result = await controller.apply(ENABLE)
  assert.equal(result.ok, true)
  assert.equal(result.needsRestart, true)
  assert.match(result.notice, /重启后启用 compaction-basic/)
  assert.equal(result.compaction.rowEnabled, true)
  assert.equal(result.compaction.rowActive, false)
  assert.equal(result.compaction.applied, false)
  assert.match(result.compaction.reason, /尚未运行/)
  assert.equal(existsSync(file), true)
})

test('no-op disable while already off does not touch compaction-basic', async (t) => {
  const host = makeHost({ rowEnabled: false, hasAuto: false })
  const catalog = makeCatalog()
  const { controller, file } = makeController(t, host, catalog)
  const result = await controller.apply({ enabled: false, thresholdRatio: 0.2, retainRatio: 0.03, summaryModel: '' })
  assert.equal(result.ok, true)
  assert.equal(result.compaction.enabled, false)
  assert.equal(result.compaction.thresholdRatio, 0.2)
  assert.deepEqual(host.edits, [])
  assert.deepEqual(host.toggles, [])
  assert.equal(existsSync(file), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).enabled, false)
})
