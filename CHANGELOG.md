# Changelog

## 0.7.1 — 2026-12-30：默认输出上限 131,072 + 有界自动续跑

### Added

- **有界自动续跑（默认开启，可关闭）**：当 `qwenwork` 的一个回合以 `max-tokens` 结束，且该回合最后一条 assistant 消息**只有 reasoning 块**（没有非空正文、没有 tool-call 或其他可见块）时，插件先把一条 `source.kind = 'qwenwork-auto-continue'` 的普通用户消息**装填**为待续跑，等 DSH 把 agent 置为 `idle` 后，再在微任务中调用 `agent.followup()`，由 DSH 自己的 agent loop 启动下一回合。**每次续跑都是一次新的、可能计费的提供方请求。**
  - **两步投递，避免 Session append 重入**：`turn/end` 发布时 `dsh-session-store` 仍持有 `entry.appending = true`，此时 `followup()` 会经 `inbox.splice` 写入 `agent/inbox/spliced`，被 `publicationEntry()` 以 `session append cannot reenter while another append is being published` 拒绝。因此 `session/event` 的 `turn/end` 只装填；`agent/status` 变为 `idle` 后，控制器在 `queueMicrotask` 中重新校验 `agent.status === 'idle'`、`getAgents().get(sessionId) === agent`、`lifetimeSignal.aborted` 不为真、`inbox.hasPending` 不为真，再调用 `followup()`。不注册定时器；`turn/end` 时 agent 必须仍为 `running`，防止 idle/恢复事件误装填。
  - **清理与幂等**：每次 `turn/end` 开始、`turn/start`、`agent/status` running、`user/message`、`assistant/message` 都会清除尚未投递的 pending；投递尝试前先清除 pending，成功或失败后都不会因重复 idle 再次投递/再次记日志。`followup()` 可能同步启动下一回合，控制器不假定 followup 后仍为 idle。若在 idle 前有别的监听器唤醒 agent、agent 被替换/中止，或已有待处理输入，则让位且不消耗次数。
  - **有界**：每个会话连续自动续跑最多 `autoContinueMaxAttempts` 次（默认 `2`，可设 `0–5`；`0` 等价关闭）。达到上限后只记录一次 `auto-continue limit reached` 警告并停止，等待用户输入；同一上限状态下后续停滞不再重复告警。只有人工 `user`、`user-question-reply`、`im` 消息，或任一次非 `max-tokens` 的回合结束，会清零连续计数和告警状态；其余用户角色来源——`runtime-context`、`skill-invocation`、`action-cards`、`compact-checkpoint`、`user-approval`、`agent-message`、`team-message`、`session-auto-resume`、`retry`、`goal`、`schedule`、`webhook` 以及插件自己的 `qwenwork-auto-continue`——都不会清零，避免系统消息把上限悄悄放大。
  - **让位与边界**：若 `turn/end` 时 `agent.inbox.hasPending` 为真（例如用户在回合运行期间又发了消息），自动续跑跳过并把下一回合让给已有输入；排队的非人工消息不会刷新次数。路由不是本插件拥有的 `qwenwork`、最后一条 assistant 已有正文/工具调用时均不触发。不调用 `compactNow()`，不改写 provider 请求，不更换模型，不新增 HTTP 层重试，也不与 DSH `llm-retry` 的步骤级重试争抢职责。跨重启恢复仍由官方 `@deepseek-ai/dsh-session-auto-resume` 负责，本功能只处理当前活跃会话中“`max-tokens` 且只有 reasoning”的停滞，不在 Host 启动/恢复时补续。
  - **配置**：`autoContinueEnabled`（默认 `true`）与 `autoContinueMaxAttempts`（默认 `2`，`0–5`）；显式 `autoContinueEnabled: false` 或 `autoContinueMaxAttempts: 0` 都关闭。`cordis.patch.yml` 新增这两个默认字段；设置页暂不提供单独开关。
  - **可观察性**：每次投递成功记录 `auto-continue i/n queued for session … after a reasoning-only max-tokens turn`；达到上限记录一次 `auto-continue limit reached (n/n) … stopping until user input or a completed turn`。续跑消息会像普通用户消息一样持久化在会话事件中，可用其 `source.kind` 区分。
  - **实现位置**：新增 `lib/auto-continue.mjs`（无 DSH import 的纯决策模块与两段式观察器，便于离线测试）；`lib/index.js` 只在 adapter 注册成功、功能开启且上限大于 0 时挂载 `session/event` 与 `agent/status` 监听；`lib/index.js` 仍不出现 `setTimeout`。`test/auto-continue.test.mjs` 扩到 13 项，新增 Session append 重入保护、两段式异步投递、重复 idle、监听器先唤醒、身份替换/中止、pending 清理和三类人工输入等覆盖。

### Fixed

- **自动续跑曾在 `turn/end` 内同步 `followup()`，在真实 DSH 中必然失败**：本版早期实现在 `session/event` 的 `turn/end` 监听器里直接调用 `agent.followup()`，触发上述 Session append 重入错误；异常被捕获成警告，`attempts` 始终为 0，旧测试的假 agent 没有覆盖这个约束。现改为“`turn/end` 装填、`agent/status` idle 后微任务投递”的两段式，并用会在 append 窗口内抛错的假 agent 覆盖回归。
- **适配器 profile 未把输出上限暴露给 DSH，导致压缩预留为 0，面板估算与 DSH 实际不一致**：`lib/adapter.mjs` 的 `configuredMaxTokens` 原为空 `Map`；`dsh-llm-pi-ai` 只从该 Map 生成 `modelInfo.defaultMaxTokens`，DSH 的请求头因此没有 `config.maxTokens`，`compaction-basic` 的 `reservedCompletionTokens(header, info.defaultMaxTokens)` 得到 **0**。1M 窗口、`retainRatio: 0.03` 时 DSH 实际 retain 为 **30,000**，而 0.7.0 面板显示的 29,016 与本版早期实现按 131,072 算出的 26,067 都未传给 DSH。现由 `outputTokenLimitMap(resolvedModels())` 为每个模型写入 `configuredMaxTokens`，DSH 会物化 `config.maxTokens`（默认 131,072；目录显式更低的 `max_output_tokens` 仍优先），压缩预留与面板按同一输入计算。该链路按 DSH 源码核对，未在真实重载/压缩中复验。

### Changed

- **默认输出上限从 32,768 提升到 131,072**：`lib/constants.mjs` 新增 `DEFAULT_OUTPUT_TOKENS = MAX_ADAPTER_OUTPUT_TOKENS = 131072`，并将目录、catalog-store 与插件注册中的默认位从 `DESKTOP_OUTPUT_TOKENS = 32768` 改为 `DEFAULT_OUTPUT_TOKENS`；`DESKTOP_OUTPUT_TOKENS` 保留为上游托管默认的事实参考，不再参与请求上限计算。`outputTokenLimit(model)` 只在 `lib/catalog.mjs` 定义一次，`lib/catalog-store.mjs` 重导出，`chat.mjs`、`index.js`、`adapter.mjs`、`compaction.mjs` 共用；`outputTokenLimitMap(models)` 为适配器 profile 生成 `configuredMaxTokens`。目录若显式给出更低的 `max_output_tokens`，仍以目录值为准；超过 131,072 的值继续被夹到 131,072。
- **自动压缩的保留近期原文估算随输出上限变化**：1M 窗口、`thresholdRatio: 0.16` 时触发阈值仍为 **160,000** tokens（DSH 公式 `min(W×ratio, W−headroom)`，headroom 默认 32,768）；保留近期原文公式中的 `reservedCompletionTokens` 从 32,768 变为 131,072，因此 `retainRatio: 0.03` 的估算从 **29,016** 变为 **26,067**。`lib/compaction.mjs` 的 `estimateCompactionBudgets` 默认参数同步为 `DEFAULT_OUTPUT_TOKENS`，并按每个模型的实际 `outputTokenLimit` 传入。自动压缩仍是默认关闭、显式开启；配合上面的 `configuredMaxTokens` 修复，DSH 的压缩预留与面板估算现在使用同一输出上限。`lib/client.js` 中的 `windowSize - 32768` 是 DSH 的 headroom 默认值镜像，不是输出上限，保持不变。
- **版本与元数据**：`package.json` 升到 `0.7.1`，README、`docs/DETAIL.md`、`docs/RESILIENCE.md`、`locale/zh.json`、`locale/en.json` 同步新默认值与自动续跑说明；`test/branding.test.mjs` 的版本断言同步。

### 未实测与风险

- **131,072 的真实网关接受度尚未实测**：本版只做了离线校验，没有用真实 qwenwork 账号发送 `max_tokens: 131072` 的请求，也没有在真实回合中触发自动续跑。上游可能接受、截断或拒绝超长输出预算；若拒绝，应以 DSH/网关错误为准，本版不包含自动降级或动态回退。计划验证时请使用最小请求并注意计费。
- 自动续跑依赖 DSH 0.4 的 `session/event`（`turn/start`、`assistant/message`、`turn/end`）、`agent/status` 的 `idle`/`running` 状态、`ctx.agents.get(id)` 返回的 agent 对象，以及 `followup()` 在 idle 后可被 `wakeDriver()` 唤醒的行为；若宿主小版本改动这些事件形状或 agent 生命周期，可能需要调整。
- `configuredMaxTokens` 修复与 `turn/end` 重入/idle 投递时序按本机 DSH `0.4.0-rc.2` 源码核对；未在真实 DSH 重载、真实压缩或真实自动续跑回合中复验。

### 验证口径

离线测试 **157/157** 通过（`test/auto-continue.test.mjs` 13 项，原有 144 项全部通过）；`scripts/validate-manifest.mjs` 通过（26 modules / 6 exports）；`scripts/client.mjs` 通过。本版未向真实模型发请求，未消耗积分，也未在真实会话中验证 131,072 输出预算、自动续跑触发或 DSH 压缩预留；真实 DSH 重载与设置页端到端验收尚待补充。

## 0.7.0 — 2026-12-30：默认收敛，诊断与自动压缩改为显式开启

### Changed

- **默认 patch 收敛**：`cordis.patch.yml` 只保留 provider `insert` 行与守卫字段（`firstOutputTimeoutMs: 180000`、`streamIdleTimeoutMs: 180000`、`maxRetries: 5`、`retryInitialDelayMs: 500`、`retryMaxDelayMs: 10000`、`retryJitterRatio: 0.1`）。不再显式写入 `telemetryEnabled` / `telemetryMaxBytes` 开启诊断，不再包含 `compaction-basic` 覆盖，也不再启用 `command-compact`；0.6.2 的“约 16 万 token 自动压缩”和 `/compact` 在 0.7.0 默认关闭，profile 保持自身压缩配置。
- **诊断账本默认关闭**：`telemetryEnabled` 默认值由 `true` 改为 `false`。关闭时不注册 `agent/request-finish` 监听、不写入、不创建 `$DSH_HOME/.qwenwork-recovery.jsonl`，也不会删除已有文件。只有显式开启诊断后才记录时间、事件/阶段、错误分类、HTTP 状态、模型 id、耗时与接管计数等白名单元数据，不含提示词、响应正文、工具参数、请求头、令牌、密钥或错误原文。文件名沿用历史命名 `.qwenwork-recovery.jsonl`，仅用于诊断，不承诺“恢复”能力。设置页提供诊断开关，保存到插件自身配置。
- **移除 `DUPLICATE_ADAPTER` 的 100ms 轮询**：若 `qwenwork` 路由已被其他 adapter 占用，注册一次性给出明确错误/日志，不再每 100ms 重试直到旧 adapter 释放。README 与 `docs/RESILIENCE.md` 中“可并存迁移、旧包释放后自动接管”的旧表述已删除，迁移顺序改为先禁用旧包、再启用新包（必要时重新启用或重启）。
- **不锁定 DSH 版本，但恢复运行时共享包 peer 声明**：继续不声明 `engines.dsh`；`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@earendil-works/pi-ai` 在 `peerDependencies` 中全部写成 `"*"`。这些声明是 DSH 的 linked-profile 解析在重载时向本插件提供宿主共享包的必要条件；`"*"` 不形成固定版本门槛，宿主升级到新的预发布版本不会因 `incompatible-version` 自动停用。

### Fixed

- **修复重载插件后 `qwenwork` provider 消失**：0.6.3 删除全部 `peerDependencies` 后，DSH 对 linked profile 插件不再路由宿主共享包；重载时 `@deepseek-ai/schemastery` 等 import 报 `ERR_MODULE_NOT_FOUND`，row 未激活，provider 随之消失。0.7.0 恢复上述四个 `"*"` peer，`engines.dsh` 保持不声明；`test/compatibility.test.mjs` 与 `scripts/validate-manifest.mjs` 改为断言四个 peer 都存在且 DSH peer 只能为 `"*"`。本机 `set_bundle` 返回 `application:"applied"`，row `include:dsh-qwenwork-guard` 为 `enabled:true / fiberPhase:active`。

### Added

- **可选显式自动压缩（设置页「自动压缩」卡片，默认关闭）**：提供「启用自动压缩」开关、「阈值比例」（默认 16%，卡片显示估算触发 token）、「摘要模型」（默认跟随当前对话模型，可选已启用的 qwenwork 模型）与「保留近期原文比例」（默认 3%）。
  - 只对当时已启用的 qwenwork 模型写入 `compaction-basic` 的 `modelPolicies`；只在 `compaction-basic` 行原本禁用时由本插件打开它。
  - 关闭时撤销本插件写入的 qwenwork 策略，且仅当该行是本插件打开时才恢复为禁用；不碰其他 provider 的行/策略。
  - 不自动启用 `command-compact`，不直接读写用户的 `cordis.patch.yml`；写入经 DSH 宿主配置服务完成。
  - profile 级只有一个 `compaction-basic`：开启后其他 provider 也会按 DSH 默认策略参与自动压缩，本插件只改 qwenwork 模型策略。
  - 摘要模型若被停用，重新应用时回退为跟随当前对话模型；宿主压缩服务缺失或写入失败时卡片显示未应用原因，不影响 provider 加载。
  - 设置与撤销状态保存在 `$DSH_HOME/.qwenwork-compaction.json`（用于历史兼容，并记录本插件覆盖前的策略/`auto`、写入的策略以及该行是否由本插件打开）。
- **设置页诊断开关**：用于显式开启诊断账本，默认关闭；保存到插件自身配置。关闭时不注册监听、不创建或写入账本，也不删除既有账本。

### Removed

- 默认 `cordis.patch.yml` 中的 `compaction-basic` 覆盖、`command-compact` 启用，以及“约 16 万 token 自动压缩 / `/compact` 开箱可用”的默认行为。
- 默认开启的诊断账本写入与 `agent/request-finish` 监听注册（未显式开启诊断时不再发生）。
- `DUPLICATE_ADAPTER` 的 100ms 轮询等待；注册冲突现在是一次性明确报错/日志。

### Migration（从 0.6.2 / 0.6.3 升级到 0.7.0）

- **默认不再提前压缩**：升级后不会在约 16 万 token 提前触发自动压缩，`/compact` 也不再自动可用。要恢复 0.6.2 的旧行为，可在 profile 的 `cordis.patch.yml` 手动维护以下片段——这是**用户自担的高级手动配置**，不是 0.7.0 插件的默认写入，也不受设置页“关闭即撤销”逻辑管理：

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  disabled: false
  config:
    auto: true
    modelPolicies:
      - provider: qwenwork
        model: deepseek-flash
        thresholdRatio: 0.16
        retainTail: true
        retainRatio: 0.03
        summarizationProvider: qwenwork
        summarizationModel: qwen3.8-flash
- id: command-compact
  name: "@deepseek-ai/dsh-command-compact"
  disabled: false
```

  该片段与旧版默认写入一致：只覆盖 `qwenwork/deepseek-flash`，约 16 万 token 触发、保留约 2.9 万 token 近期原文，摘要固定走 `qwenwork/qwen3.8-flash`，并启用 `/compact`。手动启用后，profile 中其他 provider 也会按 DSH 默认策略参与自动压缩。也可以改用设置页「自动压缩」卡片：它只写 qwenwork 已启用模型的策略，但不会启用 `command-compact`。
- **诊断账本不再默认记录**：在设置页打开诊断开关，或在插件配置中显式设置 `telemetryEnabled: true` 后才会记录。升级不会删除已有账本文件，也不会自动开启诊断；关闭诊断后不再追加，已有文件保留。
- **旧包迁移**：若曾安装 `dsh-connect-qwenwork` 且仍占用 `qwenwork`，新插件会一次性报 `DUPLICATE_ADAPTER` 而不再等待。先禁用旧包，再重新启用本插件（或重启 DSH）完成注册。

### 验证口径

离线测试 **144/144** 通过；`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 通过。测试覆盖默认 patch 收敛、运行时 peer 声明与不锁定 DSH 版本、`telemetryEnabled` 默认 `false` 时的零监听/零写入/不创建文件、显式诊断开启后的白名单与轮转、显式压缩的写入/撤销/行状态恢复与摘要模型回退、`command-compact` 不被插件启用、`DUPLICATE_ADAPTER` 一次性报错等。本机 DSH `0.4.0-rc.1` 重载返回 `applied`，row 已激活；升级到 `0.4.0-rc.2` 后再次实测：row 保持 `enabled:true / fiberPhase:active`，只读账号探针 230 ms 返回“凭据有效，网关可达”，模型目录 14 项中 12 项启用，当前会话通过 `qwenwork/deepseek-flash` 完成真实调用。真实账号下 0.7.0 设置页与显式压缩路径的端到端验收尚待补充；历史真实压缩与模型调用记录（0.5.0 / 0.6.2）见 [docs/RESILIENCE.md](docs/RESILIENCE.md)。

## 0.6.3 — 移除 DSH 版本声明，避免预发布升级自动锁插件

- **移除版本锁**：从 `package.json` 删除 `engines.dsh`，并删除整个 `peerDependencies`（`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@deepseek-ai/schemastery`、`@earendil-works/pi-ai`）。DSH 的插件兼容性门禁在存在 `engines.dsh` 时只按它判断，否则检查每个 `@deepseek-ai/dsh*` peer 范围；两者都移除后，宿主升级到新的预发布版本（如 `0.4.0-rc.2`）也不会再以 `incompatible-version` 自动停用本插件。这些共享包仍由 DSH 宿主在运行时提供，插件代码的 import 不变。**（0.7.0 复盘：全部删除会让 linked profile 插件重载时无法解析这些共享包，已改为以 `"*"` 声明四个 peer；见 0.7.0 Fixed。）**
- **回归防线**：`test/compatibility.test.mjs` 改为断言不存在 DSH 版本声明（`engines.dsh` 与 `peerDependencies` 均不得出现），`scripts/validate-manifest.mjs` 在 `engines.dsh` 或 `@deepseek-ai/dsh*` peer 重新出现时直接失败。0.6.2 的 `agent/request-finish` 观察器与 `retainTail: true` 适配保持不变。
- **验证口径**：离线测试 **132/132** 通过；`scripts/validate-manifest.mjs`、`scripts/client.mjs` 通过。本机当前运行 DSH `0.4.0-rc.1`，bundle 与 row 保持启用；尚未在 `0.4.0-rc.2` 运行时实测，结论依据 DSH 0.4.0-rc.1 的 `evaluatePluginCompatibility` 判定逻辑：无 `engines.dsh` 且无 `@deepseek-ai/dsh*` peer 时返回“兼容”，与运行时版本号无关。

## 0.6.2 — 适配 DSH 0.4.0-rc.1

- **兼容声明**：`engines.dsh` 从 `^0.3.0-rc.1` 更新为 `^0.4.0-rc.1`；DSH peer 依赖同步到 `^0.4.0-rc.1`，`@deepseek-ai/schemastery` 同步到当前安装的 `~3.21.0`。`^0.3` 按 SemVer 不覆盖 0.4.0，旧声明会让 DSH 以 `incompatible-version` 跳过整包。
- **恢复账本迁到 `agent/request-finish`**：DSH 已移除 `agent/request-error`，改为每次模型请求尝试结束都会派发的 `agent/request-finish`（`payload.config.provider`、`payload.reason`）。`lib/index.js` 改用新事件，由 `lib/telemetry.mjs` 的 `observeRequestFinish` 只为 `qwenwork` 路由的 `error` / `aborted` 结束原因记账；成功结束（`stop`、`tool-calls`、`max-tokens`）不写 `retry_decision`。监听器仍在最外层 `await next()` 后原样返回 action，不否决、不改写重试。重试执行本身仍由 DSH `llm-retry` 负责，`provider_attempt` 记录不受影响。
- **压缩保留原文尾部**：DSH 0.4 默认 `retainTail: false`（把近期对话引用进检查点），此时 `retainRatio` / `retainTokens` 不生效。`cordis.patch.yml` 为 `qwenwork/deepseek-flash` 的 `modelPolicies` 补上 `retainTail: true`，恢复“约 16 万 token 触发压缩、保留约 2.9 万 token 近期原文”的原意；摘要仍走 `qwenwork/qwen3.8-flash`，其他 provider 保持 DSH 默认。DSH 0.4 的默认触发比例改为 0.9、压力公式不再扣输出上限，但本插件显式写死 `thresholdRatio: 0.16`，触发阈值仍约为 16 万。
- **验证口径**：离线测试 **132/132** 通过（新增 `test/compatibility.test.mjs` 锁定声明与补丁、`test/recovery.test.mjs` 覆盖新事件观察器）；`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 通过。登录千问办公账号后实测：截至 2026-12-28 16:47，恢复账本记录 14 次 `qwenwork/deepseek-flash` 请求全部成功（含工具调用），真实模型调用链路在 0.4.0-rc.1 上可用；自动压缩与失败重试的账本记录尚未触发。

## 0.6.1 — 修复千问办公工具调用参数拼接

- **问题**：`qwen4-max` 经千问办公网关流式返回多个工具调用时，会把它们挤在同一个 tool-call index 下，`function.arguments` 被拼接成多个 JSON 值（实测为 `{"name":"dsh-doc"}{}` 与 `{"name":"dsh-doc"}{}{"file_path":"…"}`）。DSH 按单个 JSON 解析必然失败，整个回合以 `INVALID_TOOL_ARGUMENTS` 重试或中止，模型原本的意图没有问题。
- **修复位置**：新增 `lib/tool-call-repair.mjs`，在回环 shim 把响应交给 DSH 之前修复；`lib/chat.mjs` 的流式与非流式聚合两条路径都接入。不改 DSH 核心，也不改动模型目录、授权、超时与重试策略。
- **修复规则**：参数已是单个合法 JSON 时原样通过；否则用字符串/转义感知的扫描器把它拆成连续的完整顶层 JSON 值。每一段成为独立的工具调用，沿用原工具名；第一段保留原 call id，其余使用新 id。字符串里的花括号与转义引号不会被误拆。
- **流式行为**：tool-call 增量按调用缓冲，在 finish_reason、后续非工具进度或流结束时统一修复并按顺序放行；`content`、`reasoning_content`、纯 role、usage 等其余事件原样直通，不增加正文首字延迟。与 tool-call 增量同包的 `finish_reason` 会等到修复后的调用发出后再发。
- **边界**：只处理同一工具的多段完整 JSON 拼接；真正残缺或非 JSON 的参数保持原样，交给 DSH 原有重试。若模型把不同工具的参数拼在一起且同名信息不可恢复，本版不猜测工具名。
- **验证口径**：离线测试 **130/130** 通过，新增 `test/tool-call-repair.test.mjs` 16 项，使用故障会话的真实坏参数覆盖拆分器、聚合修复、流式状态机，以及经 shim 与 `chatResponse` 的流式/非流式端到端回放；合法调用、纯文本与真正损坏参数保持原有行为。

## 0.6.0 — 接入 DSH 持久自动重试与本地恢复账本

- **恢复能力改为接上 DSH 核心，不再由插件关掉**：把 `retryPolicy` 的 `maxRetries` 从 0 改为 5（连首试最多 6 次提供方请求），`retryableCodes` 为 `EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`；认证、额度、无效请求、上下文溢出仍不自动重试。执行器是已启用且活跃的 `@deepseek-ai/dsh-llm-retry`：每次重试先写入 `llm/retry`，可取消退避，再写 `llm/retry-started` 并重跑失败步骤；不是插件里另写一个后台定时器。
- **限制等待与计费**：默认初始退避 500 ms、单次上限 10 s、指数增长、10% 抖动，名义基础等待 15.5 s，任何一次等待不超过 10 s，五次总等待上限 50 s；每次重试都是新的计费请求。180/210/240/300 s 各层仍按单次尝试预算工作，所以步骤总时长不是固定 180 s，而是随尝试次数和退避延长。
- **修复会静默关掉重试的 429 细节**：普通 429 归为可重试的 `rate_limited`，只有明确的额度/积分耗尽信号才是 `insufficient_quota`；发往 DSH 的 `Retry-After` 从写死 60 s 改为压到 `maxDelayMs` 以内，避免 normal 模式因等待过大直接放弃重试。增加带 `timeout` / `connection transport` 分类词的英文错误说明，仍保留可读中文阶段、秒数与“重试耗尽才需人工接管”的提示。
- **仅元数据的恢复账本**：新增 `lib/telemetry.mjs`，写 `$DSH_HOME/.qwenwork-recovery.jsonl`。每次上游 HTTP 尝试记录成功/失败/取消、错误分类、状态、耗时、模型；每个 DSH 最终决定记录 `retry` / `terminal` / `cancelled`。只有 `terminal` 计一次人工接管；重试与取消不计。字段白名单构造，不含凭据、正文、消息原文、提示词、工具参数或请求头；遥测故障静默降级、不影响请求。单文件默认 1 MiB，超过后轮转，只保留当前和 `.1`。这是插件自有账本，未新增 DSH 事件类型。
- **配置与可视化契约**：`lib/index.js` 导出 Schemastery `Config` schema，新增 `retryInitialDelayMs`、`retryMaxDelayMs`、`retryJitterRatio`、`telemetryEnabled`、`telemetryMaxBytes`；运行期仍由不依赖额外库的 `resolveGuardOptions` 做默认值和字段间校验。`package.json` 将 `@deepseek-ai/schemastery` 列为 peer；沿用零运行时新增依赖策略。
- **发布元数据归位**：`package.json` 的 `repository`、`homepage`、`bugs` 指向本项目实际公开仓库 [`yangfyustc/dsh-qwenwork-guard`](https://github.com/yangfyustc/dsh-qwenwork-guard)，README 加入本仓库 CI 徽章与真实 `git clone` 地址，品牌回归测试锁定这些归属，避免再指向派生上游。
- **仍由 DSH 核心负责的部分**：上下文 checkpoint / `session-checkpoint-policy`、跨进程恢复执行器和 `@deepseek-ai/dsh-session-auto-resume` 均未由插件重新实现。插件不调用 `followup()`，避免与自动续跑争抢或重复发起轮次（这是 0.6.0 时的事实；0.7.1 起，插件只对自有 `qwenwork` 路由、仅 reasoning 的 `max-tokens` 回合新增默认开启的有界 `followup()`，见本文件顶部）。**用户明确授权后，本机 profile 已启用随 DSH 安装自带的官方 auto-resume `0.3.0-rc.4`**（`set_bundle` 返回 `applied`，entry `enabled:true / fiberPhase:active`）；这是运行配置，不是本插件的依赖或代码，也未改变 `maxRetries` 等本插件策略。官方默认 `policy:resume` / `unsettledPolicy:ask`；它只标记启用期间的新回合，其跨重启续跑尚未在本会话做真实重启演练。
- **验证口径**：离线测试 **114/114** 通过，新增 10 项覆盖分类、普通 429 与额度区分、策略上限、Retry-After 上限、遥测白名单与轮转、单次 HTTP 尝试不重放、取消传播、首段超时与流内部分输出后的失败只记一次。真实故障注入的连续无人值守运行仍未完成；“零人工接管”不是本次已证实的结论。

## 0.5.1 — Qwenwork API 品牌与公开仓库准备

- **统一显示名称**：插件管理器与设置页的中英文 `meta.title`、设置页导航/页头、模型提供方显示名均改为 `Qwenwork API`；`package.json` 的 `displayName` 同步更新。`name: dsh-qwenwork-guard`、provider id `qwenwork`、bundle/路由标识与凭据文件名保持不变，兼容现有安装和会话。未登录提示中的设置页路径同步更新。
- **使用品牌图标**：采用用户提供的 `dsh-branding-kit/branding/logo-128.png`，实际为 256×256 RGBA PNG（26,732 字节；与 `app.ico` 的 256×256 帧逐像素一致），入库为 `icons/qwenwork-api.png`。修正 0.5.0 改名后 `exports["./icon"]` 仍指向不存在文件的问题，并移除旧图标。
- **README 重写**：按 GitHub 项目首页组织，突出浏览器授权、进程内回环、180 秒首段早停、流中空闲、取消传播、零自动重试、约 16 万 token 原生压缩；加入实测/未验证边界、配置表、旧包迁移与回滚、隐私安全和第三方 WASM 再分发提示。
- **去除错误的上游归属信息**：`package.json` 删除指向旧派生上游的 `repository`、`homepage`、`bugs`；README 不再放借用上游的 CI 徽章或本机绝对路径。README 与文档保留真实的上游来源和致谢。
- **公开仓库卫生**：`.gitignore` 增加测试抽取运行时的 `.rt/`；移除未被引用且仍展示旧界面名称的三张上游截图；`package.json` 的旧 `author` 字段一并清空，避免把上游作者误表示为这个派生包的维护者（MIT 版权声明原样保留）。新增 `test/branding.test.mjs` 锁定显示名称、manifest、图标导出和文件哈希。离线测试共 104 项通过。上传前仍需由维护者确认官方 WASM 的再分发权利并补上实际仓库地址（如需要）。

## 0.5.0（`dsh-qwenwork-guard` · 由 `dsh-connect-qwenwork@0.4.4` 派生）

- **修复 `UND_ERR_HEADERS_TIMEOUT` 的直接根因**：不再让两跳使用 Node 全局 fetch 的隐式 300 秒 undici 计时器。新增 `lib/transport.mjs`（零第三方依赖的 `node:http`/`node:https` Fetch 实现），外层 OpenAI SDK → 本机 shim、内层 shim → qwenwork 网关各用独立连接池与显式 `headersTimeoutMs` / `bodyTimeoutMs`。
- **首段有效输出 180 秒早停**：从上游派发起计时，只有 `content` / `reasoning` / `tool_calls` / `finish_reason` 才算有效输出；空信封或保活流量不能重置。流开始后改为按语义进展刷新的 180 秒空闲计时，持续流式生成不会被总时限误杀。到时主动 abort 并取消上游 Reader，而非继续等到 300 秒。
- **把取消传到签名的上游请求**：shim 监听本地响应关闭，经 AbortSignal 传到内层 fetch；`req`/`response` 的计时器随完成、超时、取消清理。修复原实现 `signal: undefined` 导致外层已断开而旧上游仍运行的缺陷。
- **人工接管错误**：首段超时返回 HTTP 504 / `upstream_first_output_timeout`；流中无进展返回 SSE error / `upstream_stream_idle_timeout`。消息明确写出等待阶段和秒数，并请求人工决定重试、切换模型或压缩上下文；不再抛出裸 `fetch failed` 或 `UND_ERR_*`。
- **qwenwork 不自动重试**：`PiAiAdapter` 的 profile 显式设置 DSH 已解析形态的 `retryPolicy`，默认 `mode: normal`、`maxRetries: 0`；配置成更高重试数时也只把 `RATE_LIMIT` 列为可重试，`TIMEOUT`/`SERVER`/`TRANSPORT` 不在其中。DSH 看门狗与 SDK timeout 提到 240 秒、外层传输守卫 300 秒，让插件的 180 秒早停先返回可读错误。
- **16 万 token 自动压缩**：bundle patch 显式启用 DSH 原生 `compaction-basic` 与 `command-compact`（实际 profile 中两者原本是 `enabled:false`，只覆盖 `config` 不会启动它们），再只覆盖 `qwenwork/deepseek-flash` 路由：`thresholdRatio: 0.16`（1M 窗口约 16 万 token 触发）、`retainRatio: 0.03`（约保留 2.9 万 token 原文）、摘要走公司账号的 `qwenwork/qwen3.8-flash`。压缩继续由 DSH 原生事务与 token meter 完成，不写进 shim。
- **可配置**：`apply(ctx, config)` 读取 `firstOutputTimeoutMs`、`streamIdleTimeoutMs`、`maxRetries`，默认 180000 / 180000 / 0；`cordis.patch.yml` 显式写入同值，不增加额外的模块依赖。
- **独立包名便于并存迁移**：包、导出名与设置页路由改为 `dsh-qwenwork-guard` / `/plugins/dsh-qwenwork-guard/*`；provider 仍是 `qwenwork`，浏览器 OAuth、`.qwenwork-*` 存储文件、模型目录、逐模型开关/能力、图片、测连接/模型探针的功能均保留。`apply()` 遇到 `DUPLICATE_ADAPTER`（旧包仍持有 qwenwork）时每 100ms 重试注册；禁用旧包后由本包接管，无需在两次切换之间发一次注定失败的模型请求。原 86 项测试与新增 16 项超时/取消/回归测试共 102 项离线测试通过。

## 0.4.4

- **修掉 `Image request maxImageBytes must be a positive integer.`**：0.4.3 把两个预算写成了配置字段名（`requestImageMaxBytes`），但 `PiAiAdapter` 读的是**已解析**的 profile 字段：单图上限是 `maxImageBytes`，有效上限还要和 `maxRequestImageBytes / requestImageBudgetCount` 的等分值取小。手工拼的 profile 不走配置解析，`maxRequestImageBytes` 和 `requestImageBudgetCount` 都没有，等分值算成 `NaN`，`maxImageBytes` 跟着变 `NaN`，附件存储直接拒。
- 现在 profile 补齐解析后的字段，取值对齐 llm-pi-ai 的默认：`maxRequestImageBytes` 20 MiB、`requestImageBudgetCount` 20、`maxRequestImages` 50、`imageOffloadCountQuantum` 10、`requestImagePixelBudget` 2048×2048、`maxImageBytes` 1 MiB。实测 `imageRequestTarget` 返回 `{"width":10,"height":10,"maxImageBytes":786432,"imageTargetBytes":786432}`，三个字段都是正整数。

## 0.4.3

- **图片轮次的第二处缺口**：profile 里少了 `requestImagePixelBudget` / `requestImageMaxBytes`。pi-ai 用这两个预算算每张图的请求版本（`width` / `height` / `maxBytes`），上游附件存储要求三者都是正整数；手工拼出来的 profile 不走 pi-ai 的配置 schema，拿不到 schema 的默认值，于是预算是 `undefined`、`width` 变成 `NaN`，每一轮带图请求都在存储层失败：`Image request width must be a positive integer.`。
- 现在这两个值取 pi-ai schema 的默认（2048×2048 像素、单图 1 MiB），图片准备方式与 DSH 内置路由完全一致：大图按比例缩到像素预算内，小图不放大。
- `scripts/smoke.mjs` 的附件存储替身改成和真实存储一样校验 target：任何一项不是正整数就抛同样的错误。之前那个「照单全收」的替身正是漏掉这个缺口的原因；现在图片轮次会断言 target 的宽高与 `maxBytes` 都为正，并且大图会落到像素预算内。

## 0.4.2

- **修掉图片输入**：适配层一直没有接过 DSH 的附件存储（`resolveAttachments` / `resolveImageAccess`），所以只要一轮请求里有图片，pi-ai 在拼请求之前就抛 `pi-ai image input requires the durable attachment service`。模型设置里的「图片」开关只打开了准入（`input` 与上游 `is_vl`），图片本身发不出去——这不是上游不支持，也不是设置没打开。
- 两个钩子现在和 DSH 自带的 pi-ai 路由一样按请求惰性解析：图片以 base64 data URL 进入 `messages`，`model_config.is_vl` 跟着模型能力走，和设置页显示的完全一致。
- `resolveImageAccess` 只服务于「给模型看的那句话」里的 normalized copy 路径；执行世界映射失败时退化成不带路径的文案，不会让整轮请求失败。
- `scripts/smoke.mjs` 增加图片轮次：没有附件存储时必须得到 `UNSUPPORTED_CONTENT`（把这次的问题钉住），接入后必须有一份 `image_url` data URL 到上游且 `is_vl` 仍为 true。

## 0.4.0

- **测试按钮**：`测连接`（只读账号接口，零消耗）、`测全部模型`（逐个测每个已开启模型）、以及每个模型行自己的 `测试`。
- `测连接` 不发对话：读网关的只读账号接口，就能证明凭据有效、网络可达、账号正常，不生成任何 token。
- 模型测试的成本控制做进设计里：只发一条 `ping`、输出上限 8 token、**读到第一个字节就断开**，不等回答写完、不解析 SSE。网关在生成前已校验凭据与模型 id，读到第一个字节就够判定。
- 判定分档而不是两态：可用 / 无输出 / 不支持 / 登录失效 / 积分不足 / 被限流 / 超时 / 网络失败。只有「网关明确拒绝该模型」才算模型不可用；超时和网络失败标为不确定，不诬告模型。
- 探测串行执行，避免并发触发限流把好模型报成被限流；只有花钱的模型测试需要确认，测连接不确认。
- 修掉两个真问题：`upstreamError` 把所有 429 都归一成额度错误，会让「被限流」误报成「积分不足」，探测改为按原始响应体区分；确认框复用了退出登录的文案，导致测试确认显示成「退出/取消」，已拆成 `确认/取消`。
- 测试 54 → 85。

## 0.3.0

- **每模型三项能力**：上下文窗口、图片输入、思考强度，都是覆盖层——没动的跟随目录，动过的标「已改」并可以「跟随目录」撤回（撤回是删记录，不是把今天的值写死）。
- 三项都真的落到请求上：上下文改 DSH 的预算，图片改 `input` 和上游 `is_vl`，思考强度改 `thinkingLevelMap` 与默认等级。
- 图片两个方向都能改：目录说纯文本的能打开，目录说有视觉的也能关掉；关掉后 DSH 附加图片就拒绝，shim 也会拦。
- 修掉一个真缺陷：`off` 原本映射成 `null`，会被 DSH 判为不支持而拒绝，导致思考关不掉。改成映射 `"none"` 后 `off` 可选，且不发推理标记。
- 模型行改成三列网格，每行对齐；开关关闭时收起它的能力设置。
- 测试 24 → 42，新增 18 个覆盖三项的解析、持久化、旧文件迁移、请求拦截和面板写入；新增 `scripts/capabilities.mjs` 在真实运行时验证三项都到达 pi-ai。

## 0.2.0

- **设置页重做**：页头 + 卡片布局，状态用「圆点 + 文字」而不是只靠颜色；余额做成主数字；模型从胶囊改成带开关的行。配色只用一个主题里真实存在的 token，每个都带字面兜底，暗色/亮色都能读。
- **逐模型开关**：每个模型一行开关，关掉的从模型选择器消失、残留请求在发出前被拒绝、刷新目录不重置、目录里没有的 id 自动清理。状态存在 `$DSH_HOME/.qwenwork-models-off.json`。
- 未登录时不再渲染空的模型卡片，登录等待态有独立样式（转圈 + 授权链接 + 取消），登录按钮不会和等待块同时出现。
- 测试从 16 个加到 24 个，新增 8 个覆盖开关的持久化、发现、请求拦截和面板路由。
- 新增 `scripts/client.mjs` 的三态渲染校验，和 `_preview` 的真实浏览器截图核对。

## 0.1.0

首个 DSH 版本，从 pi-qwenwork-provider 0.3.2 移植。

- 供应商 `qwenwork`：浏览器授权自己的千问办公账号，无需 API Key、无需粘贴验证码。
- 进程内回环 shim（`127.0.0.1`，随机端口 + 每进程随机密钥），把 DSH 的 OpenAI chat completions 请求改写为千问办公的签名请求，不再需要常驻 magpie。
- 随附并自动加载千问办公 2.1.0 官方 WASM 签名组件，按 SHA-256 识别版本。
- 模型目录跟随账号，落盘缓存，读不到时回落内置快照。
- 设置页：登录 / 取消 / 退出、积分余额、套餐、模型列表与刷新、签名组件诊断。
- 思考等级压成千问办公的单一推理开关。
- 16 个测试覆盖签名链路、错误映射、凭据存储、目录缓存和设置页路由。
