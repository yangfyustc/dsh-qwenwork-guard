<div align="center">
  <img src="icons/qwenwork-api.png" width="112" height="112" alt="Qwenwork API 图标">
  <h1>Qwenwork API</h1>
  <p><strong>把千问办公（QwenWork）接入 DeepSeek Harness —— 带 180 秒早停、DSH 步骤级持久自动重试、工具调用参数拼接修复、取消传播，以及默认关闭、可在设置页显式开启的自动上下文压缩。</strong></p>
  <p>
    <a href="https://github.com/yangfyustc/dsh-qwenwork-guard/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/yangfyustc/dsh-qwenwork-guard/actions/workflows/ci.yml/badge.svg"></a>
    <img alt="Version 0.7.0" src="https://img.shields.io/badge/version-0.7.0-4D6BFE?style=flat-square">
    <img alt="DSH version unpinned" src="https://img.shields.io/badge/DSH-unpinned-111827?style=flat-square">
    <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square">
    <img alt="offline test suite passing" src="https://img.shields.io/badge/offline_tests-suite%20passing-22C55E?style=flat-square">
  </p>
</div>

> [!IMPORTANT]
> **Qwenwork API 是社区第三方插件，不是千问办公或 DeepSeek 的官方产品。** 它通过你自己的公司授权账号使用千问办公的模型服务，不提供、不绕过账号权限或积分限制。使用前请确认组织允许该用法。

> **关键区别：** 这不是一个普通模型转发壳。它针对长会话中上游迟迟不返回首段输出、客户端被隐式 300 秒超时挂住、失败后又自动重试的场景，加入了可解释、可回归测试的传输守卫，并接入 DSH 原生自动重试；自动上下文压缩与诊断账本都是可选能力，默认关闭。

## 关键特性

- **不用 API Key。** 用公司在用的千问办公账号，在浏览器完成授权；凭据只保存在本机 `$DSH_HOME`。
- **进程内直连，无单独守护进程。** 插件启动一个只监听本机回环地址的临时 shim，把 DSH 的标准聊天请求改写成千问办公需要的签名请求；不需要常驻 magpie、不需要手工配端口。
- **180 秒首段早停。** 从请求发出起，只有真正的正文、思考、工具调用或结束标记才算有效输出；空事件和保活流量不能给挂起的请求“续命”。
- **流中空闲保护。** 开始输出后若连续 180 秒没有新的有效进展就取消；持续有进展的长回答不会被总时限误杀。
- **停止按钮会真正取消上游。** DSH 取消或用户中止时，取消信号沿 OpenAI SDK → 回环 shim → 签名上游请求传播，不把旧请求留在后台。
- **超时或断流会由 DSH 自动恢复，而不是立刻要求人工接管。** 插件把 `TIMEOUT`、`TRANSPORT`、`SERVER`、`RATE_LIMIT`、`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS` 交给已启用的 `@deepseek-ai/dsh-llm-retry`：默认最多重试 **5 次**（连同首试共最多 6 次请求），从 500 ms 到 10 s 的指数退避、10% 抖动。每次重试都先在会话日志持久化，再等待、再重跑失败的模型步骤；取消后不会留下后台重试。认证、额度不足、无效请求、上下文溢出仍直接交给人，不盲目重试。
- **不重复输出。** shim 每次调用仍只发一次上游 HTTP 请求；重试是 DSH 的持久步骤级动作，在已提交的输出/工具结果之后走同一会话历史恢复，不在插件内部偷偷重放 HTTP 流。每次重试都是另一次计费请求。
- **修复工具调用参数拼接。** 千问办公部分模型会把多个工具调用挤在同一个流式 index 下，把参数拼成 `{"…"}{"…"}` 这样的非法 JSON。插件在 shim 内缓冲 tool-call 增量，用字符串感知的扫描器拆回独立的完整调用（同一工具名，各自独立 id），再交给 DSH；合法参数与真正残缺的参数都保持原样。0.6.1 新增，详见 [变更日志](CHANGELOG.md)。
- **诊断账本默认关闭。** `telemetryEnabled` 默认 `false`：关闭时不注册 `agent/request-finish` 监听、不写入、不创建 `$DSH_HOME/.qwenwork-recovery.jsonl`，也不会删除已有文件。只有在设置页打开诊断开关（或在插件配置中显式设 `telemetryEnabled: true`）后，才追加仅含白名单元数据的诊断记录：时间、事件/阶段、错误分类、HTTP 状态、模型 id、耗时与接管计数等，不含提示词、响应正文、工具参数、请求头、密钥或错误原文。`recovery` 文件名是历史命名，仅用于诊断，不承诺“恢复”能力；单文件约 1 MiB 后轮转，只保留当前与上一段；写失败不影响模型请求。
- **跨 Host 重启自动续跑由 DSH 官方可选 bundle 提供。** 本机 DSH Desktop `0.4.0-rc.1` profile 已启用随安装自带的 `@deepseek-ai/dsh-session-auto-resume@0.4.0-rc.1`（不是从 registry 安装的旧版，也不是本插件的依赖）；其 entry 为 `enabled:true / fiberPhase:active`，`sessionAutoResume` 服务可查。默认 `policy:resume`（上次 Host 稳定运行后被中断的普通会话自动继续）与 `unsettledPolicy:ask`（启动后过早退出、疑似崩溃循环时先在恢复卡片询问）。它只标记**启用期间新开始的回合**，所以启用时已经运行的本回合不会被继续。其他 profile 如需此能力，应在 DSH 插件页的“更多 → 实验性插件”中自行打开“会话续跑”。
- **可选显式自动压缩（默认关闭）。** 在设置页「自动压缩」卡片中启用后，插件才把 `qwenwork` 已启用模型的策略写入 `compaction-basic`：阈值比例默认 16%（卡片按实际窗口显示估算触发 token）、保留近期原文比例默认 3%、摘要模型默认“跟随当前对话模型”（也可选已启用的千问办公模型）。本插件不会自动启用 `command-compact`，也不改其他 provider 的行或策略。注意 profile 级只有一个 `compaction-basic`：一旦开启，其他 provider 也会按 DSH 默认策略参与自动压缩，本插件只改 qwenwork 模型的策略。
- **完整保留原插件能力。** 浏览器登录、账号模型目录、逐模型开关、上下文/图片/思考强度覆盖、图片输入、额度与有效期展示、只读账号探针、逐模型探针与设置页都可继续使用。

## 实测记录

> 下列运行记录来自 0.6.x 及更早版本，保留作链路与历史行为证据。**0.7.0 默认不再自动压缩、不再默认写诊断账本**；新的设置页显式压缩与诊断开关由离线测试覆盖，真实账号下的逐项端到端复核结果尚待补充。

| 项目 | 结果 |
| --- | --- |
| 真实模型调用（0.6.2） | 切换至本插件后，当前长会话继续通过 `qwenwork/deepseek-flash` 完成多步任务 |
| 真实自动压缩（0.5.0，旧默认行为） | 在旧版默认开启压缩时，于上下文压力 **470,365 tokens** 触发；`compaction/start → summary → end` 完整落盘；随后压力降到 **55,166 tokens**，会话继续。0.7.0 默认关闭该行为，需在设置页显式开启或按迁移片段手动配置 |
| 摘要明细（0.5.0，旧默认行为） | 遮蔽旧上下文 **361,442 tokens**；由 `qwenwork/qwen3.8-flash` 摘要，耗时约 **56.5 秒**，未触及 180 秒超时线。0.7.0 的摘要模型默认“跟随当前对话模型” |
| 零积分探针（0.6.2） | 使用新的显式传输，**178 ms** 返回“凭据有效，网关可达”；只读账号接口，不发对话、不生成 token |
| 0.6.3 解除版本锁 | 删除 `engines.dsh` 与 `peerDependencies` 后，DSH 的兼容性门禁不再有 DSH 版本要求；当前运行 `0.4.0-rc.1` 下 bundle/row 保持启用；离线回归通过；0.6.3 发布时 `0.4.0-rc.2` 尚未发布，故当时未实测。0.7.0 已恢复四个运行时共享包的 `"*"` peer 声明（见下一行） |
| 0.7.0 重载（0.4.0-rc.1） | 首次重载暴露 0.6.3 遗留问题：删除全部 peer 声明后，DSH 的 linked-profile 解析不再向本插件提供宿主共享包，`@deepseek-ai/schemastery` 导入失败，row 未激活、`qwenwork` provider 消失。恢复 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@earendil-works/pi-ai` 四个 `"*"` peer 后，`set_bundle` 返回 `application:"applied"`，row `include:dsh-qwenwork-guard` 为 `enabled:true / fiberPhase:active` |
| 0.7.0 宿主 0.4.0-rc.2 实测（2026-12-30） | 升级到 DSH `0.4.0-rc.2` 后插件行保持 `enabled:true / fiberPhase:active`；只读账号探针 **230 ms** 返回“凭据有效，网关可达”；模型目录 14 项中 12 项启用，包含 `deepseek-flash`；当前会话通过 `qwenwork/deepseek-flash` 完成真实模型调用 |
| 0.4.0-rc.1 适配（0.6.2；版本声明已于 0.6.3 移除） | 兼容声明改为 `^0.4.0-rc.1` 后 bundle `enabled:true`、row `enabled:true / fiberPhase:active`，Config 状态 `schema`；设置页 `settings.section` 注册了 `qwenwork` 且 `active:true`；登录后真实模型调用实测成功（截至 2026-12-28 16:47，当时开启的账本记到 14 次 `qwenwork/deepseek-flash` 请求全部成功，含工具调用）；真实自动压缩与失败重试的账本记录尚未触发 |
| 离线回归（0.7.0） | **144/144** 通过；`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 通过。覆盖真实本机 socket 的首段超时、流空闲、取消传播、SSE 错误、恢复策略、Retry-After、诊断账本脱敏与默认零监听、工具调用参数拼接修复、显式压缩策略写入/撤销与行状态恢复、`DUPLICATE_ADAPTER` 一次性报错，以及“不声明 `engines.dsh`、运行时 peer 全为 `*`”的回归 |
| 跨重启续跑接线 | 官方 auto-resume `0.4.0-rc.1` 已启用且 `active`，运行中的 `sessionAutoResume` 服务与 Config schema 均已核实；尚未做真实 Host 重启/崩溃后的端到端续跑演练 |

尚未在真实环境等一次连续 180 秒无首段输出的慢请求（该路径由本机 HTTP 测试覆盖）；积分账单的实际扣减也未核对。诊断账本在 0.7.0 默认关闭，上表中的账本记录来自 0.6.x 开启期间，只有成功尝试，还没有真实重试或跨重启恢复样本；重启续跑执行器属于 DSH 官方插件，不在本仓库测试集内。完整证据与限制见 [抗挂起与压缩说明](docs/RESILIENCE.md)。

## 安装

**要求：** DeepSeek Harness Desktop，已验证 `0.4.0-rc.1` 与 `0.4.0-rc.2`。**不锁定 DSH 版本**：不写 `engines.dsh`；`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@deepseek-ai/schemastery` 与 `@earendil-works/pi-ai` 由 DSH 宿主在运行时提供，在 `peerDependencies` 中以 `"*"` 声明（不写固定版本范围），所以宿主升级到新的预发布版本不会因 `incompatible-version` 自动停用插件；宿主 API 真的变化时仍可能需要适配。这些声明也是 DSH 在重载 linked-profile 插件时把宿主共享包交给本插件的必要条件。无需单独安装第三方运行时依赖，开发测试使用 Node 22.19+ 或 24+。

1. 获取本仓库源码：[`yangfyustc/dsh-qwenwork-guard`](https://github.com/yangfyustc/dsh-qwenwork-guard)，可 `git clone https://github.com/yangfyustc/dsh-qwenwork-guard.git`，或在 GitHub Releases 下载打包好的发布包，也可直接使用已下载的目录。
2. 打开 DSH → **设置 → 插件 → 添加插件**，选择仓库目录 `dsh-qwenwork-guard`。
3. 确认插件列表出现 **Qwenwork API** 且为启用状态。
4. 打开 **设置 → Qwenwork API → 登录**，在浏览器完成授权；授权完成后回到 DSH。
5. 新开会话，在模型选择器里选千问办公模型即可开始使用。

> [!NOTE]
> 插件的技术包名/目录名仍是 `dsh-qwenwork-guard`，模型 provider id 仍是 `qwenwork`；这些稳定标识有意不随显示名称变化，以免已有会话、配置或凭据路径失联。设置页路由是 `/plugins/dsh-qwenwork-guard/*`。

### 如果曾安装旧版 `dsh-connect-qwenwork`

0.7.0 起不再等待旧 adapter 释放，迁移时按“先禁用旧包、再启用新包”的顺序操作：

1. 在插件管理中先禁用旧包 `dsh-connect-qwenwork`（不要急着卸载，可留作回滚）。
2. 安装并启用 **Qwenwork API**（`dsh-qwenwork-guard`）。若启用时旧包仍占用 `qwenwork` 路由，本插件会**一次性**报出 `DUPLICATE_ADAPTER` 并写清原因，不会在后台轮询等待旧 adapter 释放；此时禁用旧包后重新启用本插件（或重启 DSH）即可完成注册。
3. 新插件注册 `qwenwork` 后，原有登录、模型目录缓存与逐模型设置都可以继续沿用；当前会话不需要更换模型名称。

**回滚顺序：** 先在插件管理禁用 `dsh-qwenwork-guard`，再启用 `dsh-connect-qwenwork@0.4.4`。不要反过来先启用旧版——旧版同样没有等待释放的注册逻辑，会注册失败。若当前会话正用该 provider，建议切换到其他模型后再操作。

### 从 0.6.x 升级到 0.7.0

- **默认不再提前压缩。** 0.6.2 中约 16 万 token 自动压缩和 `/compact` 在 0.7.0 默认关闭；DSH 按 profile 自身配置运行。需要恢复旧行为时，可在 profile 的 `cordis.patch.yml` 手动维护 `compaction-basic` / `command-compact`（片段见下），或改用设置页「自动压缩」卡片（只写 qwenwork 已启用模型策略，不会启用 `command-compact`）。
- **诊断账本不再默认记录。** 升级不会自动开启诊断；在设置页打开诊断开关，或在插件配置中显式设置 `telemetryEnabled: true` 后才会写入。已有账本文件不会被删除。
- 升级不会自动创建 `$DSH_HOME/.qwenwork-compaction.json`；该文件只在你在设置页点击「应用设置」（启用、调整或关闭自动压缩）时出现。

> [!WARNING]
> 下面的 YAML 是**由用户自行维护的高级手动配置**，不是 0.7.0 插件的默认写入，也不受插件“关闭即撤销”逻辑管理。请先备份 profile，并按自己 DSH 版本的配置格式操作；修改错误可能影响整个 profile 的自动压缩行为。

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

该片段与 0.6.2 的插件默认写入一致：只覆盖 `qwenwork/deepseek-flash`，阈值约 16 万 token、保留近期原文约 2.9 万 token，摘要固定走 `qwenwork/qwen3.8-flash`，并启用 `/compact`。手动启用后，profile 中其他 provider 也会按 DSH 默认策略参与自动压缩。若你更想用设置页卡片，插件只改 qwenwork 已启用模型的策略，并在关闭时撤销自己写入的内容。

## 抗挂起默认值

| 配置 | 默认值 | 行为 |
| --- | ---: | --- |
| `firstOutputTimeoutMs` | `180000` | 等待首段有效输出的单次尝试预算；超时主动 abort，返回可分类错误并进入 DSH 重试判定，耗尽后才交回人工 |
| `streamIdleTimeoutMs` | `180000` | 已开始输出后的有效进展间隔上限；有进展就重新计时 |
| `maxRetries` | `5` | 交给 DSH `llm-retry` 的有界 normal-mode 重试次数；0 可恢复旧的单次尝试行为 |
| `retryInitialDelayMs` / `retryMaxDelayMs` | `500` / `10000` | 本地指数退避起点与单次等待上限；`Retry-After` 也压到此上限内，避免 DSH 因等待过大直接放弃 |
| `retryJitterRatio` | `0.1` | 退避抖动比例，范围 0–0.5 |
| `telemetryEnabled` / `telemetryMaxBytes` | `false` / `1048576` | 本地诊断账本开关与轮转阈值；默认关闭时不注册监听、不写入、不创建文件 |

0.7.0 的 `cordis.patch.yml` 只保留 provider `insert` 行与上表中的超时/重试/抖动字段，不再显式写入 `telemetryEnabled` / `telemetryMaxBytes`（由运行期默认值 `false` / `1048576` 生效，`Config` schema 只负责校验），也不再包含 `compaction-basic` 覆盖或启用 `command-compact`。

时间预算按“插件最早停、传输兜底在后、SDK 最后”的层级设置：

| 层 | 预算 |
| --- | ---: |
| 插件首段/空闲早停 | 180 s |
| 内层 `node:http(s)` 响应头/流空闲兜底 | 210 s |
| DSH 流空闲看门狗 / OpenAI SDK timeout | 240 s |
| 外层 `node:http(s)`（SDK → 本机 shim） | 300 s |

以上都是**每次尝试**的预算，不是整个步骤的墙钟上限；重试后的新尝试重新计时。默认若每次都首段超时，名义时长约 `(5+1)×180 s + 退避`；五次本地退避的 nominal 基础合计 15.5 s、算术上限 50 s（详见 [恢复与预算说明](docs/RESILIENCE.md)）。流式输出只要持续有进展就不会被 180 s 总时限截断。

错误行为：

- **未开始响应时超时：** HTTP `504`，错误码 `upstream_first_output_timeout`，消息含阶段、秒数与可分类的 `timeout` token。首试可能显示为 `SERVER` 类但可重试；在流内出现则为 `TIMEOUT` 类可重试错误。
- **已开始响应后停滞：** 流内 SSE error，错误码 `upstream_stream_idle_timeout`，可被 DSH 识别为 `TIMEOUT`。
- **自动重试耗尽后**才由 DSH 将最后一次失败显示给人，消息也明确区分“按策略自动重试”和“重试耗尽才需要人工接管”。认证/额度/无效请求等不会自动重试；认证/额度问题仍需要人处理。
- `cordis.patch.yml` 写入了守卫默认值，`lib/index.js` 导出 `Config` schema（Schemastery）让插件管理器校验这些字段；`resolveGuardOptions` 对省略项补默认并验证字段间约束。

### 为什么需要这层

原版在长会话、上下文很大时，Node 内嵌 undici 对回环 shim 的默认请求头计时器（300 秒）可能先于插件显式等待逻辑触发；而 shim 又要等上游首个有效输出后才发本地响应头。结果是用户看到裸的 `UND_ERR_HEADERS_TIMEOUT`。本版把两跳传输替换为有显式预算的 `node:http(s)` 实现，并在 180 秒处给出可读、可分类的错误；随后由 DSH 自己的持久重试执行器按有界策略自动恢复。0.5.x 曾把 `maxRetries` 设为 0，等于主动关闭了 DSH 已经提供的恢复能力；0.6.0 重新接上它。完整根因见 [开发记录](docs/RESILIENCE.md)。

## 自动上下文压缩（可选，默认关闭）

压缩始终由 DSH 原生 `compaction-basic` 与 token meter 完成，不是插件偷偷改写消息。**0.7.0 默认不开启**：`cordis.patch.yml` 不再写入 `compaction-basic` 覆盖，也不启用 `command-compact`；profile 保持自己的压缩配置。0.6.2 的“约 16 万 token 自动压缩”和 `/compact` 在 0.7.0 默认关闭。

需要时，打开 **设置 → Qwenwork API → 自动压缩** 卡片（默认关闭）：

| 设置 | 默认值 | 含义 |
| --- | ---: | --- |
| **启用自动压缩** | 关闭 | 打开后，插件经 DSH 宿主配置服务把 qwenwork 已启用模型的策略写入 `compaction-basic` |
| **阈值比例** | `16%` | 按模型声明的上下文窗口计算触发点；卡片显示估算触发 token（1,000,000 窗口下约 **160,000**） |
| **摘要模型** | 跟随当前对话模型 | 默认由 DSH 用当前对话模型生成摘要；也可选择任一已启用的 qwenwork 模型 |
| **保留近期原文比例** | `3%` | 保留近期原文的占比（1M 窗口下约 **29,016** tokens）；比例大于 0 时写入 `retainTail: true` |

启用时插件做什么：

1. 只对当时**已启用**的 qwenwork 模型写入/更新 `compaction-basic.modelPolicies`，并把该行 `auto` 置为 `true`；每个模型按自己的窗口应用上述比例；
2. 若 `compaction-basic` 行原本是禁用状态，才由本插件打开它；原本已启用则保持原样；
3. 不自动启用 `command-compact`（因此 `/compact` 默认仍不可用），不修改其他 provider 的行或策略；
4. 不直接读写用户的 `cordis.patch.yml`——所有写入经 DSH 宿主配置服务完成；
5. 保存设置与撤销所需的本插件状态到 `$DSH_HOME/.qwenwork-compaction.json`（用于历史兼容，并记录本插件覆盖前的策略/`auto`、本插件写入的策略，以及 `compaction-basic` 是否由本插件打开）。

关闭或重新应用时：

- 关闭时撤销本插件写入的 qwenwork 策略（该模型原本已有策略则恢复原样，原本没有则移除），并恢复本插件改动前的 `auto` 设置；仅当 `compaction-basic` 行是本插件打开时，才把它恢复为禁用。其他 provider 的行与策略不动。
- 重新应用时，若某个 qwenwork 模型已被关闭，本插件会按上述规则撤销/恢复它的策略；仍启用的模型继续保留策略。
- 摘要模型若在设置页被停用，再次应用时回退为“跟随当前对话模型”。
- 宿主压缩服务缺失或写入失败时，卡片会显示未应用及原因；这不影响 provider 加载与模型调用。

> [!IMPORTANT]
> profile 级只有一个 `compaction-basic`。一旦通过设置页开启，**其他 provider 也会按 DSH 默认策略参与自动压缩**（除非它们已有自己的策略）；本插件只改 qwenwork 模型的策略。即使用上文的手动片段恢复 0.6.2 旧配置，其他 provider 同样会按 DSH 默认策略参与自动压缩。

> [!TIP]
> `16% / 3%` 是默认起点，不是上游保证安全的硬边界。特别大的单条工具结果或图片仍可能让压力一步越线后再触发。在 qwenwork 对话中，摘要调用走公司账号、消耗公司积分，费用以账单为准；其他 provider 的摘要按其自身计费。若需要 0.6.2 的旧默认（仅 `qwenwork/deepseek-flash`、摘要固定 `qwen3.8-flash`、同时启用 `/compact`），请按上文「从 0.6.x 升级到 0.7.0」手动配置；那是用户自担的高级手动配置，不是插件默认写入。

## 设置与日常使用

**设置 → Qwenwork API** 中可以：

- **账号：** 查看登录状态、套餐、有效期、积分余额与凭据状态；浏览器授权或退出登录。
- **模型：** 刷新账号目录；逐模型开关；覆盖上下文窗口、图片输入、思考强度。关掉的模型不会出现在 DSH 模型选择器；修改过的项可“跟随目录”撤回。
- **自动压缩：** 默认关闭；提供「启用自动压缩」开关、阈值比例、摘要模型与保留近期原文比例，并显示估算触发 token 与未应用原因；设置保存在 `$DSH_HOME/.qwenwork-compaction.json`。
- **诊断：** 诊断账本开关默认关闭，保存到插件自身配置（切换后插件重新加载）；关闭时不注册 `agent/request-finish` 监听、不写入、不创建账本文件（也不删除已有文件）。另可查看随附签名组件版本、凭据保存位置；运行探针。

| 探针 | 做什么 | 是否消耗积分 |
| --- | --- | --- |
| **测连接** | 只读账号接口，验证凭据与网关可达 | 否，不发聊天 |
| **测全部模型** / 每行 **测试** | 发一条极小的 `ping`，输出预算 8 tokens，读到第一字节即断开 | 是，少量；执行前会确认 |

详细的模型目录字段、逐模型覆盖语义、目录缓存、排障与配置示例见 [使用说明](docs/DETAIL.md)；凭据与回环围栏见 [SECURITY.md](SECURITY.md)。

## 隐私与安全

- 凭据文件默认位于 `$DSH_HOME/.qwenwork-auth.json`（0600），退出登录即删除；模型开关与目录缓存是另外的本地文件，仓库不包含这些文件。
- 诊断账本位于 `$DSH_HOME/.qwenwork-recovery.jsonl`（轮转段 `.1`；`recovery` 是历史文件名，仅用于诊断，不承诺“恢复”能力）。`telemetryEnabled` 默认 `false`，关闭时不注册监听、不写入、不创建文件，也不删除已有文件；只有在设置页打开诊断开关或在插件配置中显式设 `telemetryEnabled: true` 时，才记录时间、事件/阶段、错误分类、HTTP 状态、模型 id、耗时与接管计数等白名单元数据。不记录消息正文、提示词、响应正文、工具参数、请求头、令牌、密钥或错误原文。
- 自动压缩设置与撤销状态位于 `$DSH_HOME/.qwenwork-compaction.json`，只保存本插件的压缩设置与本插件写入/撤销所需的状态（含被覆盖前的原策略与 `auto`），不包含凭据、提示词或会话内容。
- 设置页的浏览器半拿不到 token；回环路由要求宿主鉴权，并做回环 `Host` / 同源检查。
- 对话内容、工具结果、图片仍需发送给千问办公服务端处理，本插件不会把它们上传到别处；请按组织的审计、数据保留和模型使用政策决定能否使用。
- 插件不关闭 TLS 校验，不对公网开监听端口。它不把 DSH 会话同步到千问办公网页的聊天列表，也不读取官方桌面客户端的登录文件。
- **第三方组件合规：** `.qwenwork-runtime/qoder-auth-wasm/qoder_auth_wasm_bg.wasm` 是从千问办公官方桌面客户端提取的签名组件，**不在本仓库 MIT 许可内**。公开 fork、上传 GitHub 或发布安装包前，请确认你拥有再分发权利；否则从公开仓库移除该二进制，让用户通过 `QWENWORK_WASM_PATH` / `QWENWORK_APP_PATH` 使用自备官方组件。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 兼容性与已知限制

- 面向 DeepSeek Harness Desktop 的 host/client 插件契约；0.7.0 先在 `0.4.0-rc.1` 重载成功（`set_bundle` 返回 `applied`，row 为 `enabled:true / fiberPhase:active`），升级到 `0.4.0-rc.2` 后再次实测 provider 可用（账号探针 available、`qwenwork/deepseek-flash` 真实调用正常）。默认收敛、诊断开关与显式压缩写入/撤销由离线测试覆盖，真实账号下的设置页端到端验收结果尚待补充。**不声明 `engines.dsh`、DSH peer 全部为 `"*"`**：DSH 的兼容性门禁在存在 `engines.dsh` 时只按它判断，否则检查每个 `@deepseek-ai/dsh*` peer 范围；固定范围会在宿主升级预发布版本时可能把插件判为 `incompatible-version` 并自动停用，而 `"*"` 只保留运行时解析、不产生版本门槛。DSH 小版本升级后若宿主 API 变化，可能需要调整。
- 千问办公服务端协议与官方签名组件可能随时变化；模型、上下文窗口和可用性以账号目录与实际网关为准，内置快照只是兜底。不支持海外站或企业 VPC 的非标准接口。
- 只提供单一“是否推理”开关的语义映射：DSH 任何非 `off` 的思考等级都映射为打开推理，不能保证不同等级对应不同推理预算。
- 大上下文是否稳定取决于上游当前状态；180 秒预算保护的是客户端不无限挂住，不保证上游一定在预算内回复。
- 离线测试覆盖首段超时、流空闲、取消传播、SSE 错误、恢复策略、Retry-After、诊断账本脱敏与默认零监听、工具调用参数拼接修复、显式压缩策略写入/撤销、`DUPLICATE_ADAPTER` 一次性报错以及“不声明 `engines.dsh`、运行时 peer 全为 `*`”回归；完整离线测试 **144/144** 通过，`npm run manifest` 与 `npm run client` 通过。真实故障注入的持续无人值守数据仍未取得，不能把离线通过写成“零人工接管”已经实现；未验证项已在 [抗挂起与压缩说明](docs/RESILIENCE.md) 标明。

## 开发与测试

```sh
npm test              # 离线单元测试
npm run client        # 浏览器半 __ModuleLoader__ 契约与渲染结构
npm run manifest      # package/patch/locale/icon/语法自检
npm run check         # 以上三项
npm run test:offline  # 不支持子进程的受限环境使用同一套离线测试
```

测试不调用真实模型、不消耗积分。随仓库的 [GitHub Actions CI](.github/workflows/ci.yml) 会在 Ubuntu/Windows、Node 22/24 上跑测试并单独校验 manifest。贡献约定与运行真实 DSH 的检查脚本见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 代码地图

| 目录 / 文件 | 作用 |
| --- | --- |
| `lib/index.js`、`lib/adapter.mjs`、`lib/shim.mjs` | DSH provider 注册（路由被占用时一次性报 `DUPLICATE_ADAPTER`）、pi-ai 适配、进程内 OpenAI-compatible 回环入口 |
| `lib/transport.mjs`、`lib/resilience.mjs` | 两跳显式 Fetch、计时预算、看门狗与交给 DSH 的 retryPolicy |
| `lib/chat.mjs`、`lib/errors.mjs`、`lib/telemetry.mjs` | 签名请求、SSE 解析、首段/空闲计时、取消传播、错误归一化与按需启用的仅元数据诊断账本 |
| `lib/account.mjs`、`lib/store.mjs`、`lib/login.mjs`、`lib/probe.mjs` | OAuth、凭据存储、只读/模型探针 |
| `lib/catalog*.mjs`、`lib/model-*.mjs` | 模型目录、覆盖层、逐模型开关与能力 |
| `lib/panel*.mjs`、`lib/client.js`、`lib/http-fence.mjs` | 设置页宿主路由、载荷、React 浏览器半（含自动压缩与诊断账本卡片）与安全围栏 |
| `cordis.patch.yml`、`locale/`、`icons/` | bundle 注册、provider insert 与守卫默认值、显示名称与图标资源（默认不写诊断与压缩配置） |
| `test/`、`scripts/` | 离线回归、客户端契约、真实 DSH 运行检查脚本 |

## 致谢、来源与许可

Qwenwork API 是独立派生版：从 [dsh-connect-qwenwork@0.4.4](https://github.com/ponm3ay/dsh-connect-qwenwork) 的 MIT 代码出发，保留其模型接入、设置页与探针，并合并抗挂起、取消传播、DSH 持久自动恢复与可选的原生压缩配置增强。更上游的协议适配来自 [pi-qwenwork-provider](https://github.com/ErkundenSie/pi-qwenwork-provider) 与 [qwenwork-magpie](https://github.com/tianyn1990/qwenwork-magpie/tree/v0.1.0)。原始版权声明保留于 [LICENSE](LICENSE)，其他来源、固定提交和组件权利说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本仓库自有代码采用 [MIT License](LICENSE)；官方 WASM 组件不在此许可范围内。QwenWork、千问办公、DeepSeek、DeepSeek Harness 等名称归各自权利人所有。
