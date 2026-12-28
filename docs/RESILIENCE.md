# 自动恢复、抗挂起与自动压缩（Qwenwork API 0.6.0）

Qwenwork API 从 `dsh-connect-qwenwork@0.4.4` 派生，以独立包名 `dsh-qwenwork-guard` 安装；provider 仍是 `qwenwork`。账号、模型、持久化文件和原有功能沿用，设置页路由挂到 `/plugins/dsh-qwenwork-guard/*`。

> 以下是维护者在 DSH Desktop `0.3.0-rc.4` 上的运行记录，供复核与排查。实际触发时间、摘要用量和积分受账号、模型目录及上游负载影响，不构成性能保证或计费承诺。

## 0.6.0 的恢复链路：由谁执行

人工接管在本项目的历史统计口径是“插件终态断联”。用户记录累计 4 次；目标是不再需要人接管。0.6.0 不再把“失败立即交给人”当成特性，而是接上 DSH 已经提供的恢复层。**通用恢复能力不必在插件里重写。**

| 环节 | 归属 | 实际行为 |
| --- | --- | --- |
| 单次 HTTP 尝试 | 本插件 | 签名、发请求、解析 SSE、首段/空闲早停、取消传播；一次调用绝不自行再发第二个 HTTP 请求。 |
| 模型步骤计时与错误分类 | DSH `agent-loop` / `pi-ai` | 根据 HTTP 状态和错误 token 归类；`504` → `SERVER`，流内 `timeout` → `TIMEOUT`，连接故障 → `TRANSPORT`。 |
| 重试决定与持久化 | DSH 已启用的 `@deepseek-ai/dsh-llm-retry` | 读取本插件注册的 `retryPolicy`；先写 `llm/retry`，可取消退避，再写 `llm/retry-started`，随后重跑失败步骤。它是唯一的自动重试执行器。 |
| 失败上下文 checkpoint / flush | DSH `session-checkpoint-policy` 等核心 | 由 DSH 负责；本插件没有另设事件类型或替代会话存储。 |
| 跨重启自动续跑 | DSH 官方 `@deepseek-ai/dsh-session-auto-resume`（本机自带 `0.3.0-rc.4`） | **2026-12-21 经用户明确授权后已在本机 profile 启用**：`list_bundles` 报 `enabled:true / installed:false / availability:installation`（随 DSH 安装自带，不是从 registry 装入的依赖），`list_plugins` 报 entry `enabled:true / fiberPhase:active`，运行中可查 `sessionAutoResume` 服务。默认 `policy:resume`（上次 Host 稳定运行后被中断的普通会话自动继续）、`unsettledPolicy:ask`（上一 Host 启动后过早退出时先在 Web 恢复卡片询问）。本插件仍不调用 `followup()`，不与其争抢。 |
| 恢复观察 | 本插件 `lib/telemetry.mjs` | 只读观察最终决定并追加本地元数据；不改写返回值、不否决 waterfall、不调度重试。 |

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
| `retryBudgetMs`（预留，未启用） | — | 0.6.0 不提供独立的墙钟总预算字段；次数由 `maxRetries` 限，单次等待由 `retryMaxDelayMs` 限，真实执行器的可取消退避由 DSH 管理。不要把计划值写成已有字段。 |
| `telemetryEnabled` | `true` | 是否写 `$DSH_HOME/.qwenwork-recovery.jsonl`。 |
| `telemetryMaxBytes` | `1048576` | 当前账本文件的轮转阈值（最低 512 B，最高 64 MiB）。 |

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
- **终止才计接管**：DSH 对步骤最终不返回 `retry` 时，本插件账本记 `terminal` 一次；重试决定与主动取消不算。这是“终态交回人工”的机器计数，不等于确认有人点击、重发或换模型。

## 仅元数据的恢复账本

文件：`$DSH_HOME/.qwenwork-recovery.jsonl`，是**插件自有文件**，不是 DSH session event，不改会话格式、不新增事件类型。每行一个 JSON：

- `provider_attempt`：`ts`、`phase`（`first-output` / `stream-idle` / `transport` / `http` / `completed` / `cancelled`）、`outcome`、`errorClass`、`failureCode`、`statusCode`、`attempt: 1`、`model`、`durationMs`。
- `retry_decision`：`ts`、`phase: agent-request-finish`、`outcome`（`retry` / `terminal` / `cancelled`）、`errorClass`、`failureCode`、`statusCode`、`manualTakeover`、`providerRequestId`（仅形状安全的 id）。
- 两类都有 `v`、`recovered`、`nextRetryAt`，但目前诚实留 `null`：`recovered` 不在缺少跨尝试关联键时臆测；`nextRetryAt` 的计划值/延迟归 DSH 的 `llm/retry` 会话事件所有，观察器拿到重试结果时已是退避结束。`attempt` 在重试决定记录也为 `null`，因为重试次数归 DSH 投影，不伪造。
- 白名单构造：不写提示词、模型输出、工具参数、请求头、令牌、原始错误文本或会话消息。消息即使含密钥/提示词也不会进入记录。
- 只追加；当前文件再加一行会越过阈值时轮转到 `.1`，覆盖上一段旧文件，因此只保留当前与上一段。追加/轮转失败都吞掉，不影响模型请求；`telemetryEnabled: false` 时不创建文件。
- 查看接管计数（PowerShell，读取仅本地）：

```powershell
Get-Content "$env:USERPROFILE\.dsh\.qwenwork-recovery.jsonl" |
  ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.event -eq 'retry_decision' -and $_.manualTakeover -eq $true } |
  Measure-Object | Select-Object -ExpandProperty Count
```

## 内部实现

- `lib/transport.mjs`：零第三方依赖、只用 `node:http` / `node:https` / `node:stream` 的两跳 Fetch。显式 `headersTimeoutMs` / `bodyTimeoutMs`、AbortSignal 销毁 socket；不改全局 dispatcher。
- `lib/adapter.mjs`：给 pi-ai 的 `stream` / `streamSimple` 注入外层 Fetch 和已解析 profile 字段，不替换 SDK；profile 的 `retryPolicy` 正是 DSH 读取的对象。SDK 自身仍强制 `maxRetries: 0`，所以不存在隐藏的 HTTP 层重复。
- `lib/chat.mjs`：首段绝对计时，随后按有效输出刷新空闲计时；超时用同一 AbortController 中止上游 fetch。未发头抛 `UpstreamWaitTimeoutError`；已发头用 SSE error。每个成功/失败/取消路径只向遥测发出一次尝试结果，首个有意义 chunk 之前不发本地头。
- `lib/shim.mjs`：本地响应提前关闭会 abort 上游请求；请求体读取监听 `aborted`。错误路径把上限内的 `Retry-After` 真正转发给外层 SDK/DSH；默认从 60 s 改为 10 s。
- `lib/errors.mjs`：归一化超时、传输错误、401/429；普通 429 与明确额度不足分开；保留脱敏。
- `lib/resilience.mjs`：手写默认值和字段间校验，产出 DSH 已解析形态的不可变 `retryPolicy`；`retryInitialDelayMs ≤ retryMaxDelayMs`，次数限 0–10。
- `lib/index.js`：导出 Schemastery `Config`（作为 peer 引用 DSH 已带的 `@deepseek-ai/schemastery`，未新增运行时第三方包）供设置/校验；用 `ctx.on('agent/request-finish', handler, { prepend: true })` 观察最终决定，必须最外层才能在 `await next()` 后看到重试结果；原样返回 action，不否决、不改写。DSH 0.4 的 `agent/request-finish` 对每次尝试都会派发（包括成功），因此只在 `payload.config.provider === 'qwenwork'` 且 `payload.reason.kind` 为 `error` / `aborted` 时记账，失败信息取 `payload.reason.failure`。`inject` 仍为 `['llm']`。
- `lib/telemetry.mjs`：零依赖的 `providerAttemptRecord` / `retryDecisionRecord` 纯构造器、`createRecoveryTelemetry` 追加器、`errorClassOfFailureCode` 映射，以及 0.6.2 新增的 `observeRequestFinish`（把 DSH 0.4 的 `agent/request-finish` payload 适配进账本）；`scripts/validate-manifest.mjs` 已将新模块纳入清单和语法检查。

### 仍属 DSH 核心、未在插件内重写的部分

- checkpoint 的持久化、恢复点和 flush 屏障（`session-checkpoint-policy` 等）；
- 失败重试决策/退避/投影（`llm-retry`）；
- 跨重启自动续跑执行器（官方 `@deepseek-ai/dsh-session-auto-resume`）的标记、存储域、重启检测、恢复队列与继续消息仍由 DSH 官方实现，不在本插件内，也不由本插件测试。用户授权后，本机 profile 已启用随安装自带的 `0.3.0-rc.4`（见上表及下方运行核对）；插件内 `followup()` 不是替代品。

## 自动压缩（0.5.0 起保留）

最终 `cordis.patch.yml` 不只覆盖配置，还显式启用原先被 desktop profile 关掉的压缩后端：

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

只覆盖参数而实际插件仍 `enabled:false` 的旧问题已修复；真实会话曾触发压缩。`retainTail: true` 是 DSH 0.4 的必需项：0.4 默认把近期对话引用进检查点，`retainTail` 为 `false` 时 `retainRatio` / `retainTokens` 不生效（`agent-request-finish` 与 `retainTail` 两处行为变化均来自 DSH 0.3.0-rc.4 之后发布的升级导引）。策略计算（qwenwork 上报 `W=1,000,000`、输出预留约 `O=32,768`、DSH 0.4 默认 `headroomTokens=32,768`；压力公式不再扣输出上限，但本插件显式写死 `thresholdRatio: 0.16`）：

- 触发阈值 `floor(min(W×0.16, W−headroom)) = 160,000` tokens。
- 保留近期原文 `floor((W−O)×0.03) = 29,016` tokens（需 `retainTail: true`；摘要模型已配置，`minSummaryTokens` 门槛不适用）。
- 只覆盖 `qwenwork/deepseek-flash`；摘要走公司账号的 `qwenwork/qwen3.8-flash`，消耗公司积分，摘要调用也受上述传输/重试策略约束。
- 约 16 万/2.9 万是依据原会话在约 23.3 万后明显变慢而设的经验起始值，不是上游保证的安全阈值。很大的单条工具结果/图片仍可能使压力跳过阈值后再触发。
- 摘要替换较早上下文，追加式会话日志仍保留旧内容；`/compact` 已启用。

### 0.5.0 的真实压缩记录（本会话）

| 项 | 实测值 |
| --- | --- |
| 启用压缩时上下文压力 | 470,365 tokens（已超阈值，未观察到首次跨过 16 万的精确刻度） |
| `compaction/start` | 2026-12-20T08:34:12.276Z |
| `compaction/summary` | 2026-12-20T08:35:08.795Z |
| `compaction/end` | 2026-12-20T08:35:08.797Z |
| 摘要耗时 / 模型 | 约 56.52 秒；`qwenwork / qwen3.8-flash` |
| 被摘要遮蔽的旧上下文 / usage | 361,442 tokens；output 5,297、cacheWrite 345,984 tokens |
| 后续压力 | 47 万余 → 55,166 tokens；之后步骤继续成功 |

## 验证结果（0.6.2 · DSH 0.4.0-rc.1）

离线：**132/132 通过**（在 0.6.1 的 130 项上新增 `test/compatibility.test.mjs` 锁定 0.4.0-rc.1 声明与两处行为适配，`test/recovery.test.mjs` 新增 `observeRequestFinish` 的 1 项测试覆盖 qwenwork 失败/成功结束原因、provider 过滤、重试/终态/取消与异常吞掉）。`scripts/validate-manifest.mjs`、`scripts/client.mjs` 通过。

运行核对：

- `cordis_inspect` Runtime 返回 `0.4.0-rc.1`。
- 修改 manifest 后执行 `set_bundle`（`dsh-qwenwork-guard`，`enabled:true`）：`application: applied`、`warnings: []`、`changed:false`。
- 重新读取 `list_bundles`：`dsh-qwenwork-guard` 版本 `0.6.2`、`enabled:true`、`installed:true`、`source: link:C:\Users\029895\Documents\deepseek-harness\default-workspace\dsh-qwenwork-guard`，无 `error`，有 row `include:dsh-qwenwork-guard`，`overrides: ["compaction-basic","command-compact"]`。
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

- 尚未在真实链路上刻意注入多轮 429/504/连接中断并连续无人值守到恢复。离线 socket/单元证据和 DSH 执行器存在，不等于已证明“零人工接管”。**“零人工接管已经达成”当前没有连续无人值守数据支撑，不能宣称。**
- 官方 auto-resume 只核实了启用结果、活跃状态、服务与配置 schema；**没有为验收而重启 Host 或制造崩溃**，未观察到它真实续跑一个被中断的 Qwenwork 会话。`unsettledPolicy:ask` 在疑似崩溃循环时会请人决定，若目标是连这种异常也完全无人决定，可把该策略改为 `resume`，但可能重复失败并产生多次计费，不应默认替用户冒险。
- 真实 0.5.0 只证明了压缩路径；0.6.0 的重试结果需要上线后观察账本与会话 `llm/retry*`。
- 本轮未重新打开桌面窗口做设置页视觉/点击验收；客户端契约脚本只证明面板协议。
- 摘要/重试可能消耗公司积分，上游的 token 与计费语义以实际账单为准；账号额度不足、认证失效、上下文溢出等非瞬时错误仍会交回人工，恢复层不是成功率 100% 的承诺。
- 设置页/文档中的 `retryBudgetMs` 并非现有配置项；本版用有界次数与单次退避上限管理，不虚构一个不存在的墙钟预算。

## 安装 / 回滚

- 源码目录就是 profile 的 `link:` 安装源；profile 级设置通过插件管理器变更，不改用户手写 profile。历史迁移时旧包 `dsh-connect-qwenwork@0.4.4` 保持禁用；凭据 `.qwenwork-*` 未改。
- 官方跨重启续跑是独立的可选 bundle，不随本仓库分发；本机通过插件管理器的 bundle 选择启用，未把它加入 `dsh-qwenwork-guard` 的依赖。关闭/调整它应在 DSH 插件页操作，与本插件的安装和回滚互不替代。
- 回滚：先让当前会话改用别的 provider，再在插件管理禁用 `dsh-qwenwork-guard`。需要旧行为时安装 `_work/qwenwork-guard-0.5.1-backup` 或恢复上一版源码后重装；不要在另一适配器仍运行时只先启用旧版。
- 公开上传前：不要提交 `.qwenwork.local.json`、`.qwenwork-auth.json`、实际模型覆盖文件或 `.qwenwork-recovery.jsonl`；官方签名 WASM 的再分发权利需单独确认，见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。
