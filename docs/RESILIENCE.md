# 自动恢复、抗挂起、自动续跑与可选自动压缩（Qwenwork API 0.7.1）

Qwenwork API 从 `dsh-connect-qwenwork@0.4.4` 派生，以独立包名 `dsh-qwenwork-guard` 安装；provider 仍是 `qwenwork`。账号、模型、持久化文件和原有功能沿用，设置页路由挂到 `/plugins/dsh-qwenwork-guard/*`。

> 0.7.0 起的默认口径：诊断账本与自动压缩都**默认关闭**，只有在设置页或插件配置中显式开启后才生效；默认 `cordis.patch.yml` 只保留 provider `insert` 行与守卫默认值。0.7.1 在此基础上把默认输出上限提高到 **131,072**，并默认开启**有界自动续跑**（仅 reasoning 的 `max-tokens` 回合，每会话连续最多 2 次，可关闭）。本文中的运行记录来自 `0.3.0-rc.4` 至 `0.6.x`（0.7.0 记录见其验证结果；0.7.1 仅有离线验证与 DSH 源码核对），其中“默认写账本”“约 16 万 token 自动压缩”“`/compact` 自动可用”等属于历史行为，已在 0.7.0 改为显式开启；历史记录保留用于复核与排查，不构成性能保证或计费承诺。

## 恢复与诊断链路：由谁执行（0.7.0 起，0.7.1 沿用并增加自动续跑）

人工接管在本项目的历史统计口径是“插件终态断联”。用户记录累计 4 次；目标是不再需要人接管。0.6.0 起不再把“失败立即交给人”当成特性，而是接上 DSH 已经提供的恢复层。**通用恢复能力不必在插件里重写。** 0.7.0 保留该恢复层，只把默认开启的账本与压缩配置收敛为显式选择；0.7.1 增加当前回合内的有界自动续跑，只处理 `max-tokens` 的仅 reasoning 停滞，不替代任何一层重试或跨重启恢复。

| 环节 | 归属 | 实际行为 |
| --- | --- | --- |
| 单次 HTTP 尝试 | 本插件 | 签名、发请求、解析 SSE、首段/空闲早停、取消传播；一次调用绝不自行再发第二个 HTTP 请求。 |
| 模型步骤计时与错误分类 | DSH `agent-loop` / `pi-ai` | 根据 HTTP 状态和错误 token 归类；`504` → `SERVER`，流内 `timeout` → `TIMEOUT`，连接故障 → `TRANSPORT`。 |
| 重试决定与持久化 | DSH 已启用的 `@deepseek-ai/dsh-llm-retry` | 读取本插件注册的 `retryPolicy`；先写 `llm/retry`，可取消退避，再写 `llm/retry-started`，随后重跑失败步骤。它是唯一的自动重试执行器。 |
| 失败上下文 checkpoint / flush | DSH `session-checkpoint-policy` 等核心 | 由 DSH 负责；本插件没有另设事件类型或替代会话存储。 |
| 跨重启自动续跑 | DSH 官方 `@deepseek-ai/dsh-session-auto-resume`（当前随 DSH `0.4.0-rc.2` 自带 `0.4.0-rc.2`；首次启用时为 `0.3.0-rc.4`，历史核对见下文） | **2026-12-21 经用户明确授权后已在本机 profile 启用**：`list_bundles` 报 `enabled:true / installed:false / availability:installation`（随 DSH 安装自带，不是从 registry 装入的依赖），`list_plugins` 报 entry `enabled:true / fiberPhase:active`，运行中可查 `sessionAutoResume` 服务。默认 `policy:resume`（上次 Host 稳定运行后被中断的普通会话自动继续）、`unsettledPolicy:ask`（上一 Host 启动后过早退出时先在 Web 恢复卡片询问）。跨重启恢复仍由它负责；本插件 0.7.1 的 `followup()` 只用于当前活跃会话的仅 reasoning `max-tokens` 续跑，不在启动/恢复时调用，也不与它争抢。 |
| 诊断观察（仅显式开启时） | 本插件 `lib/telemetry.mjs` | `telemetryEnabled` 默认 `false`，此时**不注册** `agent/request-finish` 监听；显式开启后才只读观察最终决定并追加本地元数据；不改写返回值、不否决 waterfall、不调度重试。 |
| 自动压缩（仅显式开启时） | DSH 原生 `compaction-basic` | 默认不在插件 patch 中；用户在设置页开启后，才把 qwenwork 已启用模型的策略经宿主配置服务写入；压缩事务、摘要与 token meter 仍由 DSH 负责。 |
| 仅 reasoning 的 `max-tokens` 续跑（0.7.1，默认开启） | 本插件 `lib/auto-continue.mjs` | 只在 `qwenwork` 回合以 `max-tokens` 结束、最后一条 assistant 只有 reasoning 块时，先在 `turn/end` 装填一条 `source.kind = 'qwenwork-auto-continue'` 的普通用户消息；此时不调用 `followup()`（`Session.append()` 写入保护会拒绝重入），等 `agent/status` 变为 `idle` 后在微任务中再次校验身份/状态/取消/待处理输入，再调用 `agent.followup()`，由 DSH agent loop 开下一回合。每会话连续上限默认 2（0–5）；`user`、`user-question-reply`、`im` 人工输入或非 `max-tokens` 回合结束清零；不调用 `compactNow()`、不改写请求、不换模型、不新增 HTTP 重试。 |

旧版把 `maxRetries: 0` 写进 profile，等于主动关闭了 DSH 的步骤级重试；同时 429 响应写死 `Retry-After: 60`，大于默认 `maxDelayMs: 10000`，normal 模式会直接放弃。0.6.0 两处都纠正。历史 0.5.x 的“立即人工接管”记录保留在变更日志中，不再代表当前行为。

## 默认保护值

| 配置 | 默认值 | 作用 |
| --- | ---: | --- |
| `firstOutputTimeoutMs` | `180000` | 从向上游派发起，到拿到首段 `content` / `reasoning` / `tool_calls` / `finish_reason` 的**单次尝试**预算。空 SSE 信封、`usage`-only、TCP 保活不算进展。 |
| `streamIdleTimeoutMs` | `180000` | 首段有效输出出现后，两次有效进展之间的最大空闲。持续有效输出不会被总时限截断。 |
| `maxRetries` | `5` | 交给 DSH 的 normal-mode 重试次数；连同首试最多 6 次提供方请求。设 `0` 可恢复单次尝试。 |
| `retryInitialDelayMs` | `500` | 首次本地退避起点（可配 100–60000 ms）。 |
| `retryMaxDelayMs` | `10000` | 单次退避与 `Retry-After` 的共同上限（可配 1000–300000 ms，且不得小于初始值）。 |
| `retryJitterRatio` | `0.1` | 抖动比例（0–0.5）。 |
| `retryBudgetMs`（预留，未启用） | — | 本版不提供独立的墙钟总预算字段；次数由 `maxRetries` 限，单次等待由 `retryMaxDelayMs` 限，真实执行器的可取消退避由 DSH 管理。不要把计划值写成已有字段。 |
| `telemetryEnabled` | `false` | 是否写 `$DSH_HOME/.qwenwork-recovery.jsonl`。关闭时不注册 `agent/request-finish` 监听、不写入、不创建账本文件，也不会删除已有文件；由设置页诊断开关或配置显式开启。 |
| `telemetryMaxBytes` | `1048576` | 开启诊断后当前账本文件的轮转阈值（最低 512 B，最高 64 MiB）。 |
| `autoContinueEnabled` | `true` | 是否对仅 reasoning 的 `max-tokens` 回合自动续跑；关闭时不注册 `session/event` 与 `agent/status` 监听。 |
| `autoContinueMaxAttempts` | `2` | 每个会话连续自动续跑上限（`0–5`；`0` 等价关闭）；`user`、`user-question-reply`、`im` 人工输入或非 `max-tokens` 回合结束清零；达到上限只告警一次。 |

0.7.1 的默认 `cordis.patch.yml` 只写 provider `insert` 行与上表中的超时/重试/抖动及自动续跑字段；不再显式写入 `telemetryEnabled` / `telemetryMaxBytes`（由运行期默认值 `false` / `1048576` 生效，`Config` schema 只负责校验），也不再写任何压缩配置。

`retryableCodes` 为 DSH normal 模式的瞬时错误集：`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`。`AUTH`、`QUOTA`、`INVALID_REQUEST`、上下文溢出、`ABORTED` 不在其中，不会盲目重试。每次重试都是新的、可能计费的提供方请求；用户取消会使正在退避的意图停止，不再启动下一次。

### 预算怎么算（每层是单次尝试，不是全局总时长）

由 `lib/resilience.mjs` 推导：

| 层 | 超时 | 说明 |
| --- | ---: | --- |
| 插件首段/空闲早停 | 180 s | 主动 abort 并返回可分类错误；默认 `TIMEOUT`/`SERVER` 可交给 DSH 重试。 |
| 内层 `node:http(s)` 传输守卫 | 210 s | 比插件早停多 30 s，正常不会先响。 |
| DSH 流空闲看门狗 / OpenAI SDK timeout | 240 s | 给插件留 60 s 投递错误。 |
| 外层 `node:http(s)` 传输守卫 | 300 s | OpenAI SDK → 本机 shim，高于 SDK timeout。 |

这些 180/210/240/300 s 都约束**一次尝试**。同一模型步骤的每次重试都获得自己的尝试预算。因此，若每次都首段超时，名义时长近似：

```text
步骤总时长 ≈ (maxRetries + 1) × 单次截止预算 + Σ每次退避 + 少量调度/持久化开销
```

默认五次本地指数退避（base：500、1000、2000、4000、8000 ms，各带至多 10% 抖动，Provider 给的 `Retry-After` 可覆盖为不超过 10 s 的值）名义基础合计 15.5 s，算术上限 50 s。首段每次都等到 180 s 的简化名义上界约 `6×180 s + 15.5 s ≈ 1095.5 s`（调度开销未计；极坏抖动/合法 Retry-After 的退避上界为 50 s）。已开始流式输出且持续有进展的尝试不套总时限，所以没有“整个步骤至多 180 s”的承诺。上下文压力、重试是否计入用量和账号计费以 DSH/上游实际记录为准。

## 自动重试的可观察行为

- **有界次数**：DSH `llm-retry` 读取 `normal` 策略；不在可重试集合、已取消或达到 `maxRetries` 时不再重试。
- **持久化先于等待**：每次重试先 append `llm/retry`，在会话事件中可查；退避结束才 append `llm/retry-started` 并返回 `{kind:'retry'}` 给 agent loop。可取消退避不是后台不可见定时器。
- **不重放已经提交的内容**：插件单次调用在部分输出后出错，只记录一次失败并结束该响应；由 DSH 从持久化会话状态重跑失败步骤，而不是插件把已经给出的局部文本/工具结果偷偷再发一遍。上下文中的已提交工具结果由 DSH 保持幂等语义，本插件不新增工具重放逻辑。
- **Retry-After 受控**：普通 HTTP 429 → 可重试 `rate_limited`，`Retry-After` 秒数取 `floor(maxDelayMs/1000)`（默认 10 s），不再写死 60 s；明确的额度/积分耗尽仍为永久 `insufficient_quota`。
- **超时可被 DSH 识别**：首段超时仍为 HTTP `504` / `upstream_first_output_timeout`，流内停滞仍为 SSE error / `upstream_stream_idle_timeout`；文案含阶段、秒数与 `timeout` / `connection transport` 分类 token，并说明“按策略自动重试；重试耗尽才需人工接管”。它仍主动取消了卡住的上游请求，不把卡死当成功。
- **终止才计接管**：仅在开启诊断账本时，DSH 对步骤最终不返回 `retry` 时，本插件账本记 `terminal` 一次；重试决定与主动取消不算。这是“终态交回人工”的机器计数，不等于确认有人点击、重发或换模型。账本默认关闭，不记录时也就没有这项计数。

## 有界自动续跑（0.7.1，默认开启，可关闭）

DSH 的 `llm-retry` 只接步骤错误（`TIMEOUT`、`SERVER`、`TRANSPORT`、`RATE_LIMIT`、`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS` 等）；`max-tokens` 是正常 finish reason，不进入重试。`dsh-llm-pi-ai` 对 `finish_reason: "length"` 只返回 `{kind:'max-tokens'}`，不带 `maxTokens`，所以 DSH 原生溢出压缩的自动重发分支也不会接手这种回合。0.7.1 用 131,072 输出预算降低其发生概率，并给仍然发生的“思考耗尽预算、没有任何输出”的情况补一条有界续跑。

### 触发与动作

- 监听 `ctx.on('session/event', …)` 与 `ctx.on('agent/status', …)`。`turn/end` 只处理 `event.data.reason.kind === 'max-tokens'` 并**装填**待续跑，不调用 `followup()`：DSH `dsh-session-store` 在发布 `turn/end` 时仍置 `entry.appending = true`，`followup()` → `inbox.splice` → 写入 `agent/inbox/spliced` 会被 `publicationEntry()` 以 `session append cannot reenter while another append is being published` 拒绝。本版早期实现曾在这个窗口内同步 `followup()`，异常被捕获且次数始终为 0，真实 DSH 下不会续跑；现改为两段式。不注册定时器，不在 provider/shim 内重发。
- 判定该回合**最后一条** `assistant/message`：必须至少有一个 `reasoning` 块，且不能有非空 `text`、`tool-call`、图片或其他可见块。空白正文不算可见输出。若最后一条已有正文或工具调用，视为已取得进展，不续跑并清零连续计数。
- 路由校验：优先看该 assistant 的 `source.provider`，缺失时回退到会话请求头 `config.provider`，必须等于本插件拥有的 `qwenwork`（`PROVIDER`）。
- 装填条件：当前 agent 必须仍为 `running`（`turn/end` 发布时 driver 尚未把 phase 置为 idle），且 `agent.inbox.hasPending` 不为真；否则跳过。若有待处理输入，自动续跑让位并把下一回合交给已有输入；已有 pending 的非人工消息不会刷新次数。`turn/start`、新的 `assistant/message`、`user/message`、`agent/status` running 和每次 `turn/end` 开始都会清除尚未投递的 pending；非 `max-tokens` 或已有可见输出的回合结束直接删除会话状态。
- 通过 DSH 的 `createUserMessage({ content: [{ type: 'text', text: AUTO_CONTINUE_TEXT }], source: { kind: 'qwenwork-auto-continue' } })` 在装填阶段构造普通用户消息。等 `agent/status` 报告 `idle` 后，`observeStatus` 先校验：事件是 idle、执行时 `agent.status === 'idle'`、`getAgents().get(sessionId) === agent`、`lifetimeSignal.aborted` 不为真、`inbox.hasPending` 不为真；通过后用 `queueMicrotask` 投递（测试可注入同步调度器）。`deliver` 再复核同样条件，并在 `followup(message)` 之前清除 pending；`followup()` 可能同步唤醒下一回合，因此不假定调用后仍为 idle。投递成功才递增 `attempts`；工厂/调度/`followup()` 异常只记警告、不消耗次数。重复 idle 不会重复投递或记日志。
- 每次投递成功记录 `auto-continue i/n queued for session … after a reasoning-only max-tokens turn`；达到上限记录一次 `auto-continue limit reached (n/n) … stopping until user input or a completed turn`。`AUTO_CONTINUE_TEXT` 是固定中文提示：不要复述已得结论，直接执行下一个最小步骤；需要查证就调用工具，可以回答就给出结论；仍需思考则缩短思考，优先产出正文/工具调用。随后不调用 `compactNow()`、不直接写会话文件、不改写 provider 请求或模型选择。

### 次数与重置

- 每会话连续自动续跑最多 `autoContinueMaxAttempts` 次（默认 2，范围 0–5）；`autoContinueEnabled: false` 或 `autoContinueMaxAttempts: 0` 都关闭。超限后**不再追加**，只记录一次告警并等待用户输入；同一上限状态下的后续停滞不重复告警。
- 人工 `user/message` 的 `source.kind` 属于 `user`、`user-question-reply`、`im` 时清零；任一次 `turn/end` 的原因不是 `max-tokens`（正常完成、错误、取消等）也清零。`user-question-reply` 是人回答 DSH 的提问，`im` 是 IM 渠道输入，因此都按人工处理；`agent-message`、`team-message` 不视为人工。
- 其余用户角色来源——`runtime-context`、`skill-invocation`、`action-cards`、`compact-checkpoint`、`user-approval`、`agent-message`、`team-message`、`session-auto-resume`、`retry`、`goal`、`schedule`、`webhook` 以及插件自己的 `qwenwork-auto-continue`——**不会**清零；否则一次压缩检查点、自动续跑自身、重试/恢复消息或自动化消息就能绕过次数上限。依据：DSH `0.4.0-rc.2` 的 `MessageSourceMap` 列出这些 kind，其中 `user`（含 `user-rpc`）、`user-question-reply`、`im` 才代表人工输入。
- 每次自动续跑都是新的、可能计费的提供方请求；默认最多 2 次，默认值已写进 `cordis.patch.yml`，可在插件自身 `Config` 中覆盖。设置页暂不提供单独开关。

### 与其它恢复层的边界

- 它不重写或替换 DSH 的 `llm-retry`：只有已经结束且原因为 `max-tokens` 的回合才会被观察到，步骤错误照旧由 `llm-retry` 处理。
- 它不是跨重启续跑：官方 `@deepseek-ai/dsh-session-auto-resume` 负责 Host 重启/中断后的恢复；本插件只在正在运行的 agent 上处理本轮 `max-tokens` 停滞，Host 重启/插件加载前已开始的回合不会被它补续。
- 它不处理上下文溢出、工具参数错误、空响应、模型切换或用户主动取消；跨重启、设置页、诊断账本与压缩策略的所有权不变。
- 真实账号下的自动续跑触发、计费影响、131,072 网关接受度与 `configuredMaxTokens` 让 DSH 压缩预留真正收到 131,072 的链路尚未实测；目前证据为离线单元测试与 DSH 源码/事件契约审阅。源码依据：`dsh-session-store` `commit()`/`publicationEntry()` 的 append 保护（`:1094–1099`、`:1107–1119`）、`dsh-agent-loop` 的 `followup()`→`send()`→`inbox.splice()`（`:599–607`、`:270–307`）与 idle 后的 `wakeDriver()`（`:660–676`、`:697–705`）。

## 仅元数据的诊断账本（默认关闭）

文件：`$DSH_HOME/.qwenwork-recovery.jsonl`，是**插件自有文件**，不是 DSH session event，不改会话格式、不新增事件类型。`recovery` 是历史文件名；账本只用于诊断观察，不承诺也不实现“从账本恢复会话/恢复重试”。每行一个 JSON：

- **默认不写**：`telemetryEnabled` 默认 `false`。关闭时不注册 `agent/request-finish` 监听、不写入、不创建文件，也不会删除已有文件；只有显式开启（设置页「诊断」区的诊断账本开关，或插件配置 `telemetryEnabled: true`）后才开始记录。设置页开关保存到插件自身配置，切换后插件重新加载；关闭诊断不会清理历史账本。
- `provider_attempt`：`ts`、`phase`（`first-output` / `stream-idle` / `transport` / `http` / `completed` / `cancelled`）、`outcome`、`errorClass`、`failureCode`、`statusCode`、`attempt: 1`、`model`、`durationMs`。
- `retry_decision`：`ts`、`phase: agent-request-finish`、`outcome`（`retry` / `terminal` / `cancelled`）、`errorClass`、`failureCode`、`statusCode`、`manualTakeover`、`providerRequestId`（仅形状安全的 id）。
- 两类都有 `v`、`recovered`、`nextRetryAt`，但目前诚实留 `null`：`recovered` 不在缺少跨尝试关联键时臆测；`nextRetryAt` 的计划值/延迟归 DSH 的 `llm/retry` 会话事件所有，观察器拿到重试结果时已是退避结束。`attempt` 在重试决定记录也为 `null`，因为重试次数归 DSH 投影，不伪造。
- 白名单构造：不写提示词、模型输出、工具参数、请求头、令牌、原始错误文本或会话消息。消息即使含密钥/提示词也不会进入记录。
- 开启诊断后只追加；当前文件再加一行会越过阈值时轮转到 `.1`，覆盖上一段旧文件，因此只保留当前与上一段。追加/轮转失败都吞掉，不影响模型请求；`telemetryEnabled: false` 时不创建文件，也不删除已有账本。
- 查看接管计数（PowerShell，读取仅本地；需已开启诊断且文件存在）：

```powershell
Get-Content "$env:USERPROFILE\.dsh\.qwenwork-recovery.jsonl" |
  ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.event -eq 'retry_decision' -and $_.manualTakeover -eq $true } |
  Measure-Object | Select-Object -ExpandProperty Count
```

## 内部实现

- `lib/transport.mjs`：零第三方依赖、只用 `node:http` / `node:https` / `node:stream` 的两跳 Fetch。显式 `headersTimeoutMs` / `bodyTimeoutMs`、AbortSignal 销毁 socket；不改全局 dispatcher。
- `lib/adapter.mjs`：给 pi-ai 的 `stream` / `streamSimple` 注入外层 Fetch 和已解析 profile 字段，不替换 SDK；profile 的 `retryPolicy` 正是 DSH 读取的对象。SDK 自身仍强制 `maxRetries: 0`，所以不存在隐藏的 HTTP 层重复。
- `lib/chat.mjs`：首段绝对计时，随后按有效输出刷新空闲计时；超时用同一 AbortController 中止上游 fetch。未发头抛 `UpstreamWaitTimeoutError`；已发头用 SSE error。每个成功/失败/取消路径只向诊断账本追加器发出一次尝试结果，首个有意义 chunk 之前不发本地头。
- `lib/shim.mjs`：本地响应提前关闭会 abort 上游请求；请求体读取监听 `aborted`。错误路径把上限内的 `Retry-After` 真正转发给外层 SDK/DSH；默认从 60 s 改为 10 s。
- `lib/errors.mjs`：归一化超时、传输错误、401/429；普通 429 与明确额度不足分开；保留脱敏。
- `lib/resilience.mjs`：手写默认值和字段间校验，产出 DSH 已解析形态的不可变 `retryPolicy`；`retryInitialDelayMs ≤ retryMaxDelayMs`，次数限 0–10。
- `lib/index.js`：导出 Schemastery `Config`（直接导入 DSH 宿主已带的 `@deepseek-ai/schemastery` 供设置/校验，未新增运行时第三方包；0.7.0 起 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@earendil-works/pi-ai` 在 `peerDependencies` 中以 `"*"` 声明。DSH 的 linked-profile 解析只向清单里声明了该 peer 的导入方路由宿主共享包；0.6.3 删除全部 peer 会让重载时 import 失败并丢失 provider，故恢复声明，但不写固定范围、不声明 `engines.dsh`，不形成版本门槛）供设置/校验；仅在 `telemetryEnabled` 为 `true` 时才用 `ctx.on('agent/request-finish', handler, { prepend: true })` 观察最终决定，且必须最外层才能在 `await next()` 后看到重试结果；原样返回 action，不否决、不改写。DSH 0.4 的 `agent/request-finish` 对每次尝试都会派发（包括成功），因此只在 `payload.config.provider === 'qwenwork'` 且 `payload.reason.kind` 为 `error` / `aborted` 时记账，失败信息取 `payload.reason.failure`。`inject` 仍为 `['llm']`。provider 注册遇到已被占用的 `qwenwork` 路由时，一次性报出 `DUPLICATE_ADAPTER` 并记录原因，不再定时轮询等待。0.7.1 起，只有在 adapter 注册成功、`autoContinueEnabled` 为 `true` 且 `autoContinueMaxAttempts > 0` 时，才注册 `ctx.on('session/event', …)` 交给 `lib/auto-continue.mjs` 观察；`Config` 新增 `autoContinueEnabled` / `autoContinueMaxAttempts`，`createUserMessage` 从宿主已带的 `@deepseek-ai/dsh-llm` 导入。
- `lib/auto-continue.mjs`：无 DSH import 的 `isReasoningOnlyAssistant` 判定与 `createAutoContinueController` 两段式观察器。用 `Map<sessionId, {attempts, limitNotified, lastAssistant, pendingAgent, pendingMessage}>` 记录连续次数、上限告警是否已记录与待续跑；`observe(session, event)` 只在 `turn/end` 装填并处理 `turn/start`、`assistant/message`、`user/message` 清理，`observeStatus(agent, status)` 在 idle 调度微任务投递；构造消息、调度与 `followup()` 的异常会被捕获并只记警告，不消耗次数；成功入队才递增并记日志。`snapshot(sessionId)` 供测试只读查看 `attempts/hasAssistant/pending/limitNotified`。`scripts/validate-manifest.mjs` 已将该模块纳入清单与语法检查。`lib/index.js` 仅在 adapter 注册成功、功能开启且上限大于 0 时挂载 `session/event` 与 `agent/status` 监听，仍不出现 `setTimeout`。
- `lib/telemetry.mjs`：零依赖的 `providerAttemptRecord` / `retryDecisionRecord` 纯构造器、`createRecoveryTelemetry` 追加器、`errorClassOfFailureCode` 映射，以及 0.6.2 新增的 `observeRequestFinish`（把 DSH 0.4 的 `agent/request-finish` payload 适配进账本）；0.7.0 起默认 `false` 时不创建追加器、不注册监听、不创建或删除文件。`scripts/validate-manifest.mjs` 已将新模块纳入清单和语法检查。
- 显式自动压缩（设置页）：经 DSH 宿主配置服务读取并写入 profile 的 `compaction-basic`，不直接编辑用户的 `cordis.patch.yml`；只增删/恢复本插件写入的 qwenwork 模型策略，并按 `$DSH_HOME/.qwenwork-compaction.json` 中记录的本插件状态，决定是否恢复该行原有的 `auto` 与 `disabled`。不触碰 `command-compact` 及其他 provider 行/策略。

### 仍属 DSH 核心、未在插件内重写的部分

- checkpoint 的持久化、恢复点和 flush 屏障（`session-checkpoint-policy` 等）；
- 失败重试决策/退避/投影（`llm-retry`）；
- 跨重启自动续跑执行器（官方 `@deepseek-ai/dsh-session-auto-resume`）的标记、存储域、重启检测、恢复队列与继续消息仍由 DSH 官方实现，不在本插件内，也不由本插件测试。用户授权后，本机 profile 已启用随安装自带的版本（当前随 DSH `0.4.0-rc.2` 为 `0.4.0-rc.2`，见上表及下方运行核对；0.6.0 首次启用时核对的是 `0.3.0-rc.4`）。0.7.1 的 `followup()` 只用于当前活跃会话的仅 reasoning `max-tokens` 续跑，不是跨重启恢复的替代品，也不在 Host 启动/恢复时调用。

## 自动压缩：0.7.0 起默认关闭，可在设置页显式开启

0.7.0 起的默认 `cordis.patch.yml` 只保留 provider `insert` 行与守卫/自动续跑字段，**不再包含 `compaction-basic` 覆盖，也不再启用 `command-compact`**。因此 0.6.2 的“约 16 万 token 自动压缩”和 `/compact` 在 0.7.0 起默认关闭，DSH 按 profile 自身配置运行。

### 设置页「自动压缩」卡片（默认关闭）

| 字段 | 默认值 | 说明 |
| --- | ---: | --- |
| 启用自动压缩 | 关闭 | 打开后，插件经宿主配置服务把 qwenwork 已启用模型的策略写入 `compaction-basic` |
| 阈值比例 | `16%` | 按模型声明的上下文窗口计算触发点；卡片显示估算触发 token（1,000,000 窗口下约 **160,000**） |
| 摘要模型 | 跟随当前对话模型 | 默认由 DSH 用当前对话模型生成摘要；也可选择任一已启用的 qwenwork 模型 |
| 保留近期原文比例 | `3%` | 保留近期原文的占比（1M 窗口、默认 131,072 输出预留下约 **26,067** tokens；0.7.1 由 29,016 更新，并让 DSH 的预留实际收到该值）；比例大于 0 时写入 `retainTail: true` |

行为与边界：

- 只对当时**已启用**的 qwenwork 模型写入/更新 `compaction-basic.modelPolicies`，并写入 `auto: true`；重新应用时按当时的模型开关与摘要模型选择重算，不再启用的模型按撤销规则恢复/移除其策略。
- 启用时若 `compaction-basic` 行原本是禁用，才由本插件打开它；原本已启用则保持原样。
- 关闭时撤销**本插件写入**的 qwenwork 策略（该模型原本已有策略则恢复原样，原本没有则移除），并恢复本插件改动前的 `auto` 设置；并且仅当该行是本插件打开时才恢复 `disabled`；其他 provider 的行/策略不动。
- 不自动启用 `command-compact`（`/compact` 默认仍不可用）；不直接读写用户的 `cordis.patch.yml`，所有写入经 DSH 宿主配置服务完成。
- **profile 级只有一个 `compaction-basic`**：一旦开启，其他 provider 也会按 DSH 默认策略参与自动压缩；本插件只改 qwenwork 模型的策略。
- 摘要模型若被停用，重新应用时回退为“跟随当前对话模型”。
- 宿主压缩服务缺失或写入失败时，设置页显示未应用原因；这不影响 provider 加载与模型调用。
- 设置及撤销所需状态保存在 `$DSH_HOME/.qwenwork-compaction.json`（用于历史兼容，并记录本插件覆盖前的策略/`auto`、写入的策略以及该行是否由本插件打开）。

策略计算（默认值，按 qwenwork 上报 `W=1,000,000`、0.7.1 输出预留 `O=131,072`、DSH 0.4 默认 `headroomTokens=32,768` 估算）：

- 触发阈值 `floor(min(W×0.16, W−headroom)) = 160,000` tokens。
- 保留近期原文 `floor((W−O)×0.03) = 26,067` tokens（需 `retainTail: true`；DSH 0.4 默认把近期对话引用进检查点，`retainTail` 为 `false` 时不生效）。0.7.0 及以前 `O=32,768` 时该值为 29,016；0.7.1 将输出预留提高到 131,072 后变为 26,067，触发阈值 160,000 不变。**0.7.1 的修复**：适配器 profile 的 `configuredMaxTokens` 原为空 `Map`，`dsh-llm-pi-ai` 因此不返回 `defaultMaxTokens`，DSH 请求头没有 `config.maxTokens`，`compaction-basic` 的 `reservedCompletionTokens` 实际得到 0（1M/3% 下真实 retain 为 30,000，而非面板此前显示的 29,016/26,067）。现按每个模型的实际 `outputTokenLimit` 填充该 Map，DSH 会物化 `config.maxTokens`，上表的 26,067 才同时是 DSH 的预留输入；目录显式更低的 `max_output_tokens` 仍优先。该链路按 DSH 源码核对，未在真实重载/压缩中复验。
- 只影响 qwenwork 已启用模型的策略；摘要默认跟随当前对话模型，也可指定已启用的 qwenwork 模型；在 qwenwork 对话中摘要消耗公司积分，并受上述传输/重试策略约束。
- 约 16 万/2.6 万是依据原会话在约 23.3 万后明显变慢而设的经验起点，不是上游保证的安全阈值。很大的单条工具结果/图片仍可能使压力跳过阈值后再触发。
- 摘要替换较早上下文，追加式会话日志仍保留旧内容。

### 恢复 0.6.2 的旧行为（用户自担的手动配置）

如果确实需要旧默认——只覆盖 `qwenwork/deepseek-flash`、摘要固定走 `qwenwork/qwen3.8-flash`、同时启用 `/compact`——可在 profile 的 `cordis.patch.yml` 手动维护以下片段。**这是用户自担的高级手动配置，不是插件默认写入，也不受设置页关闭/撤销逻辑管理。**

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

该片段与 0.6.2 的插件默认写入一致。手动启用后，profile 中其他 provider 也会按 DSH 默认策略参与自动压缩。设置页卡片则只写 qwenwork 已启用模型的策略，且不会启用 `command-compact`。

### 0.5.0 的真实压缩记录（历史；当时压缩默认开启）

> 该记录证明 DSH 原生压缩路径在旧默认下可用；0.7.0 起默认不启用，设置页显式压缩的真实账号端到端验收尚待补充。

| 项 | 实测值 |
| --- | --- |
| 启用压缩时上下文压力 | 470,365 tokens（已超阈值，未观察到首次跨过 16 万的精确刻度） |
| `compaction/start` | 2026-12-20T08:34:12.276Z |
| `compaction/summary` | 2026-12-20T08:35:08.795Z |
| `compaction/end` | 2026-12-20T08:35:08.797Z |
| 摘要耗时 / 模型 | 约 56.52 秒；`qwenwork / qwen3.8-flash` |
| 被摘要遮蔽的旧上下文 / usage | 361,442 tokens；output 5,297、cacheWrite 345,984 tokens |
| 后续压力 | 47 万余 → 55,166 tokens；之后步骤继续成功 |

## 验证结果（0.7.1）

- 离线：**157/157 通过**；`scripts/validate-manifest.mjs` 通过（26 modules / 6 exports），`scripts/client.mjs` 通过。`test/auto-continue.test.mjs` 13 项，覆盖仅 reasoning 判定、路由来源校验、`turn/end` 只装填、Session append 重入保护、idle 后微任务投递、重复 idle、监听器先唤醒、身份替换/中止、pending 被新回合/人工/系统消息/待处理输入清除、三类人工输入与完成清零、上限只告警一次、禁用配置、消息工厂/调度/`followup()` 失败及无关事件；原有 144 项全部通过。`test/plugin.test.mjs` 断言适配器使用的 per-model 输出上限映射；`test/compaction.test.mjs` 中 1M 窗口 3% 保留估算同步为 26,067。
- 未实测：`max_tokens: 131072` 的真实网关接受度、真实回合中的自动续跑触发/上限/计费影响、0.7.1 在真实 DSH 中的重载与设置页端到端，以及 `configuredMaxTokens` 让 DSH 压缩预留实际收到 131,072 的链路。本版未向真实模型发请求，也未用真实账号运行自动续跑。
- 依据：`dsh-session-store` 在 `turn/end` 发布期间保持 `entry.appending = true`，此时 `followup()` 的 `agent/inbox/spliced` append 会因重入被拒绝（`:1094–1099`、`:1107–1119`；`dsh-agent-loop` `:599–607`、`:270–307`）；`agent/status` 的 idle 在 `kick()` 的 `finally` 中、`turn()` 返回且 append 窗口关闭后发出，`wakeDriver()` 明确支持唤醒 idle agent（`:697–705`、`:660–676`），因此 idle 后 `followup()` 合法。`dsh-llm-pi-ai` 对 `finish_reason: "length"` 返回无 `maxTokens` 的 `{kind:'max-tokens'}`，故 DSH 原生自动重发不会接手；其 `modelInfo()` 仅从 profile 的 `configuredMaxTokens` 生成 `defaultMaxTokens`（`:2125–2132`），`dsh-llm` 将其物化为 `config.maxTokens`（`:2339–2342`），`compaction-basic` 据 `header.config.maxTokens ?? info.defaultMaxTokens ?? 0` 计算输出预留（`:1337–1338`）。上述为离线测试与已读取的 DSH `0.4.0-rc.2` 源码事实，不等于真实账号端到端验收。

## 验证结果（0.7.0）

- 离线：**144/144 通过**；`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 通过。覆盖默认 patch 只含 provider `insert` 与守卫字段、`telemetryEnabled` 默认 `false` 时零监听/零写入/不创建文件、显式诊断开启后的白名单与轮转、显式压缩写入/撤销/行状态恢复/摘要模型回退、`command-compact` 不被插件启用、`DUPLICATE_ADAPTER` 一次性报错、运行时 peer 声明与不锁定 DSH 版本。关闭诊断不删除已有账本文件由实现保证（不创建、不写、不删除），不在上述断言清单内。
- 重载核对（本机 DSH `0.4.0-rc.1`）：首次重载因 0.6.3 删除全部 peer 而报 `ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`，row 未激活，provider 消失。恢复四个 `"*"` peer 后 `set_bundle` 返回 `application:"applied"`，`list_plugins` 显示 `include:dsh-qwenwork-guard` 为 `enabled:true / fiberPhase:active`。这是 0.7.0 修复的实际运行依据。
- 宿主升级复测（本机 DSH `0.4.0-rc.2`，2026-12-30）：row 保持 `enabled:true / fiberPhase:active`；只读账号探针 230 ms 返回 `available`（“凭据有效，网关可达”）；模型目录 14 项中 12 项启用并包含 `deepseek-flash`；当前会话在 `qwenwork/deepseek-flash` 上完成真实模型调用。该探针不消耗积分，本轮没有额外重复发起付费模型探针。
- 0.7.0 的设置页卡片与诊断开关在真实账号下的端到端验收尚未补充；0.6.x 的下列记录保留作历史基线。诊断默认关闭时没有账本样本属于预期行为，不是漏记。

> 以下 0.6.x 及更早版本的验证记录中，默认压缩、默认账本与 `overrides` 等均为历史行为，不代表 0.7.0 默认口径。

## 验证结果（0.6.3 · DSH 版本解除锁定）

离线：**132/132 通过**（兼容性测试由“锁定 `^0.4.0-rc.1` 声明”改为“断言不存在 `engines.dsh` 与 DSH peer 范围”，并在 `scripts/validate-manifest.mjs` 增加回归门禁）；`scripts/validate-manifest.mjs`、`scripts/client.mjs` 通过。**（0.7.0 已修正：全部删除 peer 会使 linked profile 重载失败；现改为四个 `"*"` peer，见 0.7.0 验证结果。）**

解除方式与依据：

- DSH 0.4.0-rc.1 的 `evaluatePluginCompatibility` 在 `unmetRequirements` 中规定：存在 `engines.dsh` 时只看该范围；否则检查每个 `@deepseek-ai/dsh` 或 `@deepseek-ai/dsh-*` 的 `peerDependencies`；两者都不存在时返回空要求，判定为兼容，与运行时版本号无关。
- `package.json` 删除 `engines.dsh` 与整个 `peerDependencies`（含 `@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@deepseek-ai/schemastery`、`@earendil-works/pi-ai`）。这些包仍由 DSH 宿主在运行时提供，插件源代码的 import 未改。**该删除在 0.7.0 恢复为 `"*"` peer 声明：DSH 的 linked-profile 解析依赖导入方清单里的 peer 声明，缺少时会 `ERR_MODULE_NOT_FOUND` 并让 provider 消失；`"*"` 仍不会触发版本门禁。**
- 运行核对（本机当前 DSH `0.4.0-rc.1`）：bundle 仍为 `enabled:true`、row `enabled:true / fiberPhase:active`，插件版本 `0.6.3`，无兼容性警告。
- 未验证：本机尚未升级到 `0.4.0-rc.2` 运行时，因此未做 0.4.0-rc.2 的实机启动验证；无版本声明时兼容性门禁不再读取运行时版本号，结论来自 DSH 判定逻辑、manifest 回归测试与当前运行时加载。宿主 API 若在后续版本变化，仍需按实际错误适配。

## 验证结果（0.6.2 · DSH 0.4.0-rc.1）

离线：**132/132 通过**（在 0.6.1 的 130 项上新增 `test/compatibility.test.mjs` 锁定 0.4.0-rc.1 声明与两处行为适配，`test/recovery.test.mjs` 新增 `observeRequestFinish` 的 1 项测试覆盖 qwenwork 失败/成功结束原因、provider 过滤、重试/终态/取消与异常吞掉）。`scripts/validate-manifest.mjs`、`scripts/client.mjs` 通过。

运行核对：

- `cordis_inspect` Runtime 返回 `0.4.0-rc.1`。
- 修改 manifest 后执行 `set_bundle`（`dsh-qwenwork-guard`，`enabled:true`）：`application: applied`、`warnings: []`、`changed:false`。
- 重新读取 `list_bundles`：`dsh-qwenwork-guard` 版本 `0.6.2`、`enabled:true`、`installed:true`、`source: link:C:\Users\029895\Documents\deepseek-harness\default-workspace\dsh-qwenwork-guard`，无 `error`，有 row `include:dsh-qwenwork-guard`，`overrides: ["compaction-basic","command-compact"]`（0.6.2 的 overrides；0.7.0 默认已移除这些覆盖）。
- 重新读取 `list_plugins`：`include:dsh-qwenwork-guard` 为 `enabled:true / fiberPhase:active`。
- `cordis_inspect` Host `Config.listConfigs`（name=`dsh-qwenwork-guard`）：1 条，`status: schema`。
- `cordis_inspect` Client `Slots.listSubTree`（root=`settings.section`）：occupant `qwenwork`、`order:37`、`active:true`。
- 登录后实测（2026-12-28 16:42 授权，16:43 起）：截至 16:47，`.qwenwork-recovery.jsonl` 记录 14 次 `provider_attempt`，全部 `success/completed`（`model: deepseek-flash`，平均 17.2 s，最长 41.7 s），本会话的每次工具调用与回复均走该路由，说明 `registerAdapter`、`PiAiAdapter`、回环 shim 与工具调用在 0.4.0-rc.1 上实际可用。
- 未验证：这段时间没有失败/重试或触发自动压缩，所以 `retry_decision`（新 `phase: agent/request-finish`）与 `retainTail` 的实际压缩效果尚未在真实请求中出现；二者目前由 DSH 0.4.0-rc.1 的事件契约/配置 schema、代码审阅与离线测试支撑。下一次真实超时重试或长会话压缩时再核对账本与检查点。

## 验证结果（0.6.0）

离线：**114/114 通过**（原 86 + 0.5.x 超时/取消 16 + 品牌/图标 2 + 0.6.0 恢复相关 10）。`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 另跑。0.6.0 新增测试覆盖：错误分类映射、普通 429 与额度不足分离、六次总尝试/50 s 退避上界、`Retry-After` 压限及 shim 实际转发、恢复策略校验、白名单字段与秘密/提示词脱敏、JSONL 轮转与故障不抛、终态/重试/取消计数、首段超时不暗中再发、流内失败只记一次且不重放、取消信号到达上游。

DSH 执行器的退避序列、持久化顺序、重启续跑属于 DSH 自身实现，本插件只测试并声明自己交给它的策略形状；离线测试不等于真实故障注入。

真实链路核对（2026-12-21）：

- 插件管理器 `install_bundle` 返回 `already-installed`，按其 `nextStep` 对 `include:dsh-qwenwork-guard` 执行 `set_plugin enabled=true`，返回 `application: applied`、`warnings: []`。
- 随后 `list_bundles` 报 `dsh-qwenwork-guard` 版本 `0.6.0`、`enabled:true`、`installed:true`、`source` 是同一源码 `link:` 目录；`list_plugins` 报该 entry `enabled:true / fiberPhase:active`。DSH 自带的 `llm-retry` 与 `session-checkpoint-policy` 也都 `enabled:true / fiberPhase:active`。
- 重载后读取新本地账本，首批三条真实模型调用记录为 `provider_attempt / success / completed / statusCode:200 / model:deepseek-flash`，时间 `2026-12-21T03:52:23.643Z`、`03:52:36.958Z`、`03:52:43.442Z`，`durationMs` 分别 3981、13180、5714。启用官方 auto-resume 后账本继续追加；截至本地时间 `12:09:28`（`04:09:28.129Z`）读到 **58 条，全部是 `provider_attempt / success / completed / 200`**，没有 `retry_decision`。它们证明运行中的是新代码并持续记录元数据，**不是重试恢复、跨重启恢复或人工接管的样本**。
- 启用官方续跑的收尾核对：第一次按短包名调用 `install_bundle` 时，registry 解析到旧版 `0.2.3-alpha.4`，与本机自带 `0.3.0-rc.4` 不一致，未保留该状态。用随安装的 pnpm 完整移除这个 profile 依赖后，`package.json`/锁文件/`node_modules` 均无旧包残留；随后对官方短包名调用 `set_bundle enabled=true`（不再走 registry），返回 `application: applied`、`warnings: []`，立即生效而无需重启。最终 `list_bundles` 报 `version:0.3.0-rc.4 / availability:installation / installed:false / enabled:true / removable:false`，`list_plugins`（总数 243）报 `include:session-auto-resume` 为 `enabled:true / fiberPhase:active`。`cordis_inspect` 显示其来源为本机安装目录、Config 状态 `schema`，字段默认 `policy=resume`、`unsettledPolicy=ask`、`settleMs=60000`、`concurrency=2`、`selectionLimit=10`；Host 的 `sessionAutoResume` 服务契约可查询。未手工编辑 profile 文件。
- 官方说明的边界：只有在 bundle 打开期间会话才会被标记，打开时已经在运行的回合不会在重启后被继续；本回合是在启用前开始的，因此不能把“已启用且 active”写成“本回合已被续跑”。在设置页的插件“更多 → 实验性插件 → 会话续跑”可查看或调整配置；`resume` 下正常停止 Host 也会在下次启动继续，疑似崩溃循环或准备重启前可用 `ask`/`off` 降低意外续跑风险。
- 同时把版本、测试数字、计数口径与“尚无连续无人值守故障恢复证据”追加至工作区 `_work/trandis/qa/dsh_qwenwork_guard_observation.log`；历史人工接管累计仍记 4 次，没有清零或把成功尝试当成恢复。

### 未验证 / 边界

- 0.7.1 的 **131,072 输出预算**真实网关接受度尚未实测；若上游拒收，以 DSH/网关错误为准，本版没有自动降级。**自动续跑**的真实触发、连续上限、人工取消/待处理输入让位与计费影响也尚未在真实账号下观察；离线测试只验证决策逻辑与 DSH 事件契约。`configuredMaxTokens` 修复与压缩预留对齐同样只按 DSH 源码核对，未在真实重载/压缩中复验。
- 0.7.1 尚未在真实 DSH 中重载验证；实际 `session/event` 的 `turn/start` / `assistant/message` / `turn/end` 形状、`agent/status` 的 `idle`/`running` 负载与 `ctx.agents.get(sessionId)` 的运行时对象由 DSH 0.4 源码审阅和宿主 API 约定支撑，真实环境中若事件字段变化需按报错调整。
- 0.7.0 设置页「自动压缩」的启用/关闭、`compaction-basic` 行状态恢复与摘要模型回退目前由离线测试覆盖；**尚未在真实账号下从设置页开启并观察一次真实自动压缩**，也尚未做 0.7.0 的桌面窗口点击验收。
- 0.7.0 诊断账本默认关闭；要验证诊断写入，必须先显式开启诊断开关或配置。关闭状态下没有账本写入是预期行为。
- 尚未在真实链路上刻意注入多轮 429/504/连接中断并连续无人值守到恢复。离线 socket/单元证据和 DSH 执行器存在，不等于已证明“零人工接管”。**“零人工接管已经达成”当前没有连续无人值守数据支撑，不能宣称。**
- 官方 auto-resume 只核实了启用结果、活跃状态、服务与配置 schema；**没有为验收而重启 Host 或制造崩溃**，未观察到它真实续跑一个被中断的 Qwenwork 会话。`unsettledPolicy:ask` 在疑似崩溃循环时会请人决定，若目标是连这种异常也完全无人决定，可把该策略改为 `resume`，但可能重复失败并产生多次计费，不应默认替用户冒险。
- 真实 0.5.0 只证明了旧默认下的压缩路径；0.6.x 的重试结果需要上线后观察显式开启的账本与会话 `llm/retry*`。
- 0.7.0 的显式压缩与诊断开关的离线证据不等于真实账号端到端验收；客户端契约脚本只证明面板协议。
- qwenwork 对话中的摘要/重试可能消耗公司积分，上游的 token 与计费语义以实际账单为准；账号额度不足、认证失效、上下文溢出等非瞬时错误仍会交回人工，恢复层不是成功率 100% 的承诺。
- 设置页/文档中的 `retryBudgetMs` 并非现有配置项；本版用有界次数与单次退避上限管理，不虚构一个不存在的墙钟预算。

## 安装 / 回滚

- 源码目录就是 profile 的 `link:` 安装源；profile 级设置通过插件管理器变更，不改用户手写 profile。历史迁移时旧包 `dsh-connect-qwenwork@0.4.4` 保持禁用；凭据 `.qwenwork-*` 未改。
- 0.7.0 升级：默认不再写入压缩与诊断配置；profile 中若历史/手动保留过 `compaction-basic` / `command-compact` 覆盖，由用户自行维护或清理。需要旧默认时按上文“恢复 0.6.2 的旧行为”手动配置。
- 0.7.1 升级：默认输出预算从 32,768 变为 131,072；仅 reasoning 的 `max-tokens` 回合默认自动续跑（每会话连续最多 2 次），可在插件配置关闭；显式启用的自动压缩保留估算由 29,016 变为 26,067（触发阈值仍 160,000），且 DSH 经 `configuredMaxTokens` 实际收到该输出预留（此前为 0）。不改变 provider id、设置页路径与诊断/压缩默认开关。
- 路由占用与迁移：`DUPLICATE_ADAPTER` 不再轮询等待。先禁用当前占用 `qwenwork` 的适配器，再启用另一个；若后启用者一次性报错，禁用占用者后重新启用（或重启 DSH）即可。
- 官方跨重启续跑是独立的可选 bundle，不随本仓库分发；本机通过插件管理器的 bundle 选择启用，未把它加入 `dsh-qwenwork-guard` 的依赖。关闭/调整它应在 DSH 插件页操作，与本插件的安装和回滚互不替代。
- 回滚：先让当前会话改用别的 provider，再在插件管理禁用 `dsh-qwenwork-guard`。需要旧行为时安装 `_work/qwenwork-guard-0.5.1-backup` 或恢复上一版源码后重装；不要在另一适配器仍运行时只先启用旧版（0.7.0 起两个方向都不轮询等待，占用冲突会一次性报错）。
- 公开上传前：不要提交 `.qwenwork.local.json`、`.qwenwork-auth.json`、实际模型覆盖文件、`.qwenwork-compaction.json` 或 `.qwenwork-recovery.jsonl`；官方签名 WASM 的再分发权利需单独确认，见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。
