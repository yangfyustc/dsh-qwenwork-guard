# Qwenwork API 使用说明

Qwenwork API（技术包名 `dsh-qwenwork-guard`）把千问办公（QwenWork）接成 DSH 的模型供应商：用自己的千问办公账号在浏览器授权，然后在模型选择器里直接选模型。完整的项目介绍、安装与抗挂起说明见 [README](../README.md)。

## 它做了什么

- **浏览器授权，不需要 API Key。** 点登录会打开千问办公的账号选择页，授权完成后插件自动轮询拿 token，不用粘贴验证码。
- **进程内回环反代。** 千问办公的推理请求需要 WASM 签名的头、桌面 App 的请求信封，和一个固定的目的地。插件在本机 `127.0.0.1` 起一个只认 OpenAI chat completions 的小服务，把 DSH 的请求改写成签名请求再转发。没有常驻 magpie、没有单独守护进程、没有要记住的端口。
- **随附官方签名组件。** `.qwenwork-runtime/qoder-auth-wasm/qoder_auth_wasm_bg.wasm` 是千问办公 2.1.0 的官方组件，按 SHA-256 识别并自动使用对应版本，换机器或移动目录都不用重配。组件不属于本项目 MIT 许可范围，见 `THIRD_PARTY_NOTICES.md`。
- **模型目录跟随账号。** 授权成功后读一次该账号的模型目录，之后可在设置页手动刷新；读不到就用内置快照，不会把模型选择器清空。
- **默认输出 131,072 与有界自动续跑。** 0.7.1 起，未在目录显式设置更低上限的模型默认向 DSH 报 131,072 tokens；若回合以 `max-tokens` 结束且最后一条 assistant 只有 reasoning（没有正文或工具调用），插件先在 `turn/end` 装填待续跑，等 agent 变为 `idle` 后再入队，每会话连续最多 2 次（可关闭，配置项见下文）。这两项均未在真实网关实测。
- **可选压缩与诊断，默认关闭。** 设置页「自动压缩」卡片与诊断账本开关都需要手动开启；0.7.0 起默认不写 `compaction-basic`、不启用 `command-compact`、不注册诊断监听，也不创建账本文件。

## 登录

1. 打开 **设置 → Qwenwork API**。
2. 点 **登录**，浏览器会打开授权页；完成授权后回到 DSH 等它自动完成。
3. 在新会话的模型选择器里选一个 Qwenwork API 提供的模型。

凭据存在 `$DSH_HOME/.qwenwork-auth.json`（0600），浏览器那一半永远拿不到 token：它只问「登录了没」「开始登录」「登录落地了没」。退出登录在同一个面板。

## 模型

首次授权时读当前账号的目录。目录里出现什么由账号权限决定；内置快照是千问办公 2.1.0 的兜底表：

| 显示名称 | 模型 ID |
| --- | --- |
| 千问办公 · 标准 | `qwork-auto` |
| 千问办公 · 高级 | `qwork-advanced` |
| Qwen4-Max | `qwen4-max` |
| Qwen3.8-Max | `qwen3.8-max-preview` |
| Qwen3.8-Flash | `qwen3.8-flash` |
| Ling-3.1-Flash | `ling-3.1-flash` |
| DeepSeek-V4.1-Flash | `deepseek-flash` |
| DeepSeek-V4-Pro | `deepseek-v4-pro` |
| GLM-5.3 | `glm-5.3` |
| GLM-5.3-Flash | `glm-5.3-flash` |
| Kimi-K3.1-Pro | `kimi-k3.1-pro` |
| MiniMax-M3.1-Flash | `minimax-m3.1-flash` |
| Step-5-Preview | `step-5-preview` |

**标准和高级是千问办公的服务档位，不是 DSH 的思考强度。** 想用指定模型就直接选它的名字。

### 思考开关

千问办公只接受一个「是否推理」的开关。DSH 的思考等级在插件里被压成这个开关：选了任何等级（含 `low`）就是开，选 `off` 就是关。插件不会因为档位不同去换模型，也不保证不同等级对应不同推理强度。

### 上下文与输出预算

所有模型的上下文窗口按目录公布的 **1,000,000 tokens** 报给 DSH。输出上限优先用目录里的明确值；没填时，0.7.1 起默认报 **131,072 tokens**（此前沿用千问办公桌面版 2.1.0 托管路径的 32,768），且不会超过 131,072。这是单次请求预算，不保证网关真的允许生成这么多；推理和正文可能共享预算。**131,072 的真实网关接受度尚未实测**；若上游拒绝，以 DSH/网关错误为准，本版没有自动降级。

### 有界自动续跑（默认开启）

有时模型把单次输出预算全花在 reasoning 上，回合以 `max-tokens` 结束，却没有正文或工具调用。0.7.1 起，插件观察 `session/event` 与 `agent/status`：当 qwenwork 回合的 `turn/end.reason.kind` 为 `max-tokens`，且该回合最后一条 assistant 消息只有 reasoning 块（没有非空正文、没有 tool-call 或其他可见块）时，先装填一条固定的中文用户消息（`source.kind = 'qwenwork-auto-continue'`）；等 agent 变为 `idle` 后，再在微任务中调用 `agent.followup()`，由 DSH 自己的 agent loop 继续下一回合。`turn/end` 发布时 DSH 仍持有 `Session.append()` 的写入保护，此时直接 `followup()` 会被以“session append cannot reenter while another append is being published”拒绝，所以不能同步入队。

- **默认与上限**：每个会话连续最多自动续跑 **2 次**；`autoContinueEnabled` 默认 `true`，`autoContinueMaxAttempts` 默认 `2`（可设 `0–5`，`0` 等价关闭）。设置页暂不提供单独开关；在插件配置中关闭后重载插件/重启 DSH。**每次续跑都是新的计费请求。** 达到上限后只记录一次 `auto-continue limit reached` 警告，后续停滞不再重复告警，直到有人工输入或完成的回合清零。
- **何时清零**：只有人工 `user`、`user-question-reply`、`im` 消息，正常完成或任何非 `max-tokens` 的回合结束会清零连续计数与告警状态。其余用户角色来源——`runtime-context`、`skill-invocation`、`action-cards`、`compact-checkpoint`、`user-approval`、`agent-message`、`team-message`、`session-auto-resume`、`retry`、`goal`、`schedule`、`webhook` 以及插件自己的 `qwenwork-auto-continue`——**不会**清零，避免系统消息把上限悄悄放大。
- **何时让位**：`turn/end` 装填时若 `agent.inbox.hasPending` 为真（例如用户在回合运行期间又发了消息），跳过并把下一回合让给已有输入；agent 不在 `running`、路由不是本插件的 `qwenwork`、最后一条 assistant 已有正文或工具调用、或已达到上限时，都不装填。等到 `idle` 投递前还会重新确认：agent 仍为 `idle`、仍是 `getAgents().get(sessionId)` 返回的同一个 agent、`lifetimeSignal` 未中止、`inbox.hasPending` 不为真；任一不满足就让位并清除待续跑。任何 `turn/start`、`user/message`、`assistant/message`、`agent/status` running 也会清除未投递的 pending。
- **边界**：不调用 `compactNow()`、不改写 provider 请求、不更换模型、不新增 HTTP 重试；DSH `llm-retry` 仍只负责步骤错误重试，官方 `dsh-session-auto-resume` 仍负责跨 Host 重启恢复。自动续跑只处理当前活跃回合的上述一种停滞，不保证一定触发，也不保证续跑后一定产生正文。
- **可观察性**：每次投递成功记录 `auto-continue i/n queued for session … after a reasoning-only max-tokens turn`；达到上限记录一次 `auto-continue limit reached (n/n) … stopping until user input or a completed turn`。续跑消息会持久化在会话日志中，可按 `source.kind` 检索。投递失败或让位不消耗次数；pending 只装填一次，重复 `idle` 不会重复投递/记日志。

### 模型开关

设置页里每个模型一行，左边是总开关，右边三列是它自己的能力设置。标题上写着「可用模型（开启数/总数）」。

关掉一个模型是**本机偏好**，不是上游事实：账号照样能提供它，只是你不想在选择器里看到。所以

- 关掉的模型立刻从 DSH 的模型选择器里消失，它的三列设置也一起收起；
- 即使有残留请求点名它，适配层也会在发出前拒绝，不会真的扣积分；
- 刷新模型目录不会重置开关（目录换了，开关还在）；
- 目录里已经没有的模型，其记录会在下次刷新时自动清掉，文件不会越积越大。

### 每模型三项能力

每个模型可以单独调三样东西。三项都是**覆盖层**：没动过的跟随目录，动过的标「已改」并给一个「跟随目录」按钮撤回。撤回是删掉这条记录，而不是把今天的目录值写死，所以以后目录变了不会被旧值卡住。

| 设置 | 改的是什么 | 作用在哪 |
| --- | --- | --- |
| **上下文** | 该模型的上下文窗口（200K / 500K / 1M / 2M） | DSH 按它算上下文预算，决定一轮发多少历史；改小能省积分，改大能塞更多 |
| **图片** | 是否接受图片输入 | 关掉后 DSH 在附加图片时就拒绝，shim 也会拦；打开后连目录里标"纯文本"的模型也能收图 |
| **思考强度** | 该模型的默认思考等级 | `跟随默认` 用供应商默认；`关闭` 不发推理标记；其余等级打开推理开关 |

图片这一项**两个方向都能改**：目录说纯文本的可以打开（厂商快照可能过时），目录说有视觉的也可以关掉（快照也可能标错）。改完之后连上游请求里的 `is_vl` 标志都跟着变，不是只改界面。

思考强度只对目录里标了「会推理」的模型出现；不会推理的模型没有这一列，而不是给一个怎么点都没用的下拉框。

三项都存在 `$DSH_HOME/.qwenwork-models.json`，和凭据分开。旧的 `.qwenwork-models-off.json` 会被读进来。

### 测试按钮

模型卡片上有两个测试按钮，另外每个已开启的模型行有自己的「测试」。

| 按钮 | 问的问题 | 怎么问 | 消耗积分 |
| --- | --- | --- | --- |
| **测连接** | 凭据还有效吗、网关通不通 | 读一次只读的账号接口 | **不消耗** |
| **测全部模型** | 哪些模型真的能答 | 逐个（串行）给每个已开启模型发一条最小请求 | 少量 |
| **测试** | 这一个行不行 | 同上，只发一个 | 少量 |

**测连接不发对话。** 网关有一个只读的账号接口，能证明凭据有效、网络可达、账号状态正常——这三件事和发一条对话要证明的是同一批，但不生成任何 token，所以零消耗。这才是「测连接」该有的样子。

**模型测试的成本控制是设计的一部分。** 只发一条 `ping`、输出上限压到 8 token，并且**读到第一个字节就断开**，不等回答写完、也不解析 SSE。网关在生成之前就已经校验完凭据和模型 id，所以账号失效、模型不存在都会在响应头就失败，读到第一个字节就足以判定。

**判定分档，不会把「不确定」说成「坏了」：**

| 判定 | 含义 |
| --- | --- |
| 可用 | 有字节返回，模型真的答了 |
| 无输出 | 请求被接受但没内容（账号是好的） |
| 不支持 | 网关明确拒绝这个模型（唯一算「模型不可用」的判定） |
| 登录失效 | 凭据不可用 |
| 积分不足 | 没额度了 |
| 被限流 | 网关在限流，与模型无关 |
| 超时 / 网络失败 | 这次没成，不能据此判定模型 |

模型测试点下去之前会先确认一次，因为会消耗积分；测连接不确认，因为它不花钱。探测串行执行，避免并发触发限流，把好好的模型报成「被限流」。

**已知局限：** 测试只发一条极小的请求，所以它回答的是「这个模型能不能答」，不是「它能不能扛住你真实对话那么大的请求」。上游在请求过大时会拒绝，一个通过小请求测试的模型，在超长上下文下仍可能被拒。这里没有做「测试请求体积」这一档。

## 自动压缩（可选，默认关闭）

0.7.0 起默认不启用自动压缩：`cordis.patch.yml` 只保留 provider `insert` 行与守卫/自动续跑字段，不再包含 `compaction-basic` 覆盖，也不再启用 `command-compact`。0.6.2 的“约 16 万 token 自动压缩”和 `/compact` 因此默认关闭，DSH 按 profile 自身配置运行。

需要时到 **设置 → Qwenwork API → 自动压缩** 卡片手动打开：

| 设置 | 默认值 | 含义 |
| --- | ---: | --- |
| **启用自动压缩** | 关闭 | 打开后，插件把 qwenwork 已启用模型的策略写入 `compaction-basic` |
| **阈值比例** | `16%` | 按模型声明的上下文窗口计算触发点；卡片显示估算触发 token（1M 窗口约 160,000） |
| **摘要模型** | 跟随当前对话模型 | 默认用当前对话模型生成摘要；可选任一已启用的 qwenwork 模型 |
| **保留近期原文比例** | `3%` | 保留近期原文的占比（1M 窗口、默认 131,072 输出预留下约 26,067 tokens；0.7.1 由 29,016 更新）；比例大于 0 时写入 `retainTail: true` |

行为与边界：

- 只对当时**已启用**的 qwenwork 模型写入/更新 `compaction-basic.modelPolicies`，并写入 `auto: true`；重新应用时按当时的模型开关与摘要模型选择重算，不再启用的模型按撤销规则恢复/移除其策略。
- 0.7.1 同时把每个模型的实际输出上限写入适配器 profile 的 `configuredMaxTokens`，`dsh-llm-pi-ai` 由此给出 `modelInfo.defaultMaxTokens`，DSH 请求头带上 `config.maxTokens`，`compaction-basic` 的 `reservedCompletionTokens` 才能收到该值（默认 131,072；目录显式更低值仍优先）。此前该 Map 为空，DSH 按 0 预留，1M 窗口、3% 下实际 retain 为 30,000，与面板旧估算不一致；修复后面板的 26,067 与 DSH 同参。该链路按 DSH 源码核对，未在真实重载/压缩中复验。
- 只有 `compaction-basic` 行原本禁用时，才由本插件打开它；关闭时撤销本插件写入的 qwenwork 策略（原本已有策略的模型恢复原样，原本没有的移除），恢复本插件改动前的 `auto` 设置，并且仅当该行是本插件打开时才恢复为禁用。其他 provider 的行与策略不动。
- 不自动启用 `command-compact`（`/compact` 默认仍不可用）；不直接读写用户的 `cordis.patch.yml`，写入经 DSH 宿主配置服务完成。
- **profile 级只有一个 `compaction-basic`**：一旦开启，其他 provider 也会按 DSH 默认策略参与自动压缩；本插件只改 qwenwork 模型的策略。
- 摘要模型若在设置页被停用，再次应用时回退为“跟随当前对话模型”。
- 宿主压缩服务缺失或写入失败时，卡片显示未应用及原因；这不影响 provider 加载与模型调用。
- 设置与撤销所需状态保存在 `$DSH_HOME/.qwenwork-compaction.json`（历史兼容，以及本插件覆盖前的策略/`auto`、写入的策略与该行是否由本插件打开的记录）。
- 约 16 万/2.6 万是当前默认估算，不是上游保证的安全阈值；很大的单条工具结果或图片仍可能使压力一步越线后再触发。在 qwenwork 对话中摘要消耗公司账号积分，费用以账单为准；其他 provider 的摘要按其自身计费。

若要恢复 0.6.2 的旧默认（仅 `qwenwork/deepseek-flash`、摘要固定 `qwen3.8-flash`、同时启用 `/compact`），需要在 profile 的 `cordis.patch.yml` 中手动维护 `compaction-basic` / `command-compact`；片段见 [RESILIENCE「恢复 0.6.2 的旧行为」](RESILIENCE.md#恢复-062-的旧行为用户自担的手动配置)。那是用户自担的高级手动配置，不是插件默认写入，也不受设置页关闭/撤销逻辑管理。

## 诊断账本（默认关闭）

`telemetryEnabled` 默认 `false`。关闭时不注册 `agent/request-finish` 监听、不写入、不创建 `$DSH_HOME/.qwenwork-recovery.jsonl`，也不会删除已有文件。需要排查时，在 **设置 → Qwenwork API → 诊断** 打开诊断账本开关（保存到插件自身配置并重新加载插件），或在插件配置中显式设置 `telemetryEnabled: true`。

开启后，账本追加时间、事件/阶段、错误分类、HTTP 状态、模型 id、耗时与接管计数等白名单元数据，不含提示词、响应正文、工具参数、请求头、令牌、密钥或错误原文；单文件默认约 1 MiB 后轮转，只保留当前与上一段，写失败不影响模型请求。`recovery` 是历史文件名，账本仅用于诊断，不承诺“恢复”能力。关闭诊断不会清理已有账本；再次开启才会继续追加。

## 配置

默认自动加载插件目录内的签名组件，路径相对于插件位置解析，与启动目录无关。也会自动查找常见安装位置（含 Windows 的版本子目录）。要覆盖时，在插件根目录把 `.qwenwork.example.json` 复制成 `.qwenwork.local.json` 改 `appPath`，或在启动 DSH 前设环境变量：

| 变量 | 用途 |
| --- | --- |
| `QWENWORK_APP_PATH` | 千问办公安装根目录或 `resources` 目录。 |
| `QWENWORK_WASM_PATH` | 直接指定本机官方 App 随附的 `qoder_auth_wasm_bg.wasm`。 |
| `QWENWORK_CLIENT_VERSION` | 覆盖组件来源版本。 |
| `QWENWORK_RELEASE_VERSION` | 覆盖组件 release 版本。 |

环境变量优先于本地配置。`.qwenwork.local.json` 不要提交到 Git。

设置页的两个显式开关也保存在本机：诊断开关写入插件自身配置（`telemetryEnabled`），自动压缩设置与撤销状态写入 `$DSH_HOME/.qwenwork-compaction.json`。两者默认关闭；默认补丁不会替你打开它们，已有账本文件不会被升级删除。自动续跑默认开启，配置在插件自身 `Config`（`autoContinueEnabled` / `autoContinueMaxAttempts`），`cordis.patch.yml` 中写入默认值，同样不进入诊断账本。

## 常见问题

- **找不到签名组件：** 检查 `.qwenwork-runtime` 目录是否完整；自定义路径时按上面两张表检查。设置页的「签名组件」一行会显示实际加载到的版本，或缺失原因。
- **授权已失效：** 在设置页重新点登录，不要手动配 API Key。
- **模型列表没更新：** 点设置页的「刷新列表」。目录请求失败时会继续用缓存，没有缓存才用内置快照。
- **一附加图片就报 `pi-ai image input requires the durable attachment service` 或 `Image request width must be a positive integer.`：** 两条都是本插件适配层缺件，不是上游拒绝，也不是「图片」开关没打开——0.4.2 之前没接 DSH 的附件存储，0.4.3 之前没给 pi-ai 的请求图预算，所以图片轮次在 DSH 里就走不下去。升到 0.4.3 后重启 DSH（插件在启动时加载）即可。
- **DeepSeek-V4.1-Flash 到输出上限却没有正文或工具调用：** 通常是思考用尽了单次输出预算，不是上下文满了。0.7.1 起默认输出上限提高到 131,072，并对“最后一条 assistant 只有思考、没有正文或工具调用”的 `max-tokens` 回合自动续跑最多 2 次。若续跑耗尽或续跑后仍没有正文，请在消息里指定第一个小步骤，或换个模型；插件不会自行换模型。若日志显示自动续跑未触发或网关拒收 131,072，请带上该回合事件与错误信息排查；注意自动续跑要求 `turn/end` 时 agent 仍为 running、`idle` 时 agent 仍为 idle 且身份未变，若被别的输入抢先唤醒则会主动让位。这两条真实路径尚未在真实账号下实测。
- **升级到 0.7.0 后不再提前自动压缩、`/compact` 也不可用了：** 这是 0.7.0 的默认收敛。需要时在设置页「自动压缩」卡片显式开启，或按 [RESILIENCE 的迁移片段](RESILIENCE.md#恢复-062-的旧行为用户自担的手动配置) 在 profile 中手动维护 `compaction-basic` / `command-compact`。
- **为什么没有 `.qwenwork-recovery.jsonl`：** 诊断账本默认关闭，不注册监听也不创建文件。需要时在设置页「诊断」打开诊断开关，或显式设 `telemetryEnabled: true`；关闭诊断不会删除已有文件。
- **插件没接管 `qwenwork`，日志报 `DUPLICATE_ADAPTER`：** 旧包 `dsh-connect-qwenwork` 或其他 adapter 仍占用该路由。0.7.0 不再每 100ms 轮询等待，会一次性明确报错/写日志；先禁用占用者，再重新启用本插件或重启 DSH。
- **开启自动压缩后其他 provider 也会参与吗：** 会。profile 级只有一个 `compaction-basic`，本插件只改 qwenwork 已启用模型的策略，其他 provider 按 DSH 默认策略参与自动压缩。若卡片提示未应用，先看显示的宿主服务缺失或写入失败原因；这不影响 provider 正常加载。

## 隐私与兼容性

- 插件不把 DSH 会话同步到千问办公的聊天列表。发给模型的提示词、上下文、工具结果和图片仍由千问办公服务端处理；用组织账号前请确认组织的审计和数据处理政策。
- 凭据只存在本机 `$DSH_HOME`，不出现在 profile 设置里，也不会发给浏览器那一半。
- `$DSH_HOME/.qwenwork-recovery.jsonl` 是本插件自有的诊断元数据账本（历史文件名），默认关闭、不创建也不写入，不是 DSH 会话事件：开启后也不保存消息正文、提示词、响应正文、工具参数、请求头、令牌、密钥或错误原文；不含任何凭据，不承诺“恢复”能力。
- `$DSH_HOME/.qwenwork-compaction.json` 只保存自动压缩设置与本插件写入/撤销所需的状态（含被覆盖前的原策略与 `auto`），不含凭据、提示词或会话内容；仅在你于设置页点击「应用设置」（启用、调整或关闭自动压缩）时写入。
- **兼容性声明不锁 DSH 版本**：不写 `engines.dsh`；`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`、`@earendil-works/pi-ai` 由宿主提供，在 `peerDependencies` 中以 `"*"` 声明。它们也是 DSH 重载 linked-profile 插件时解析宿主共享包的必要条件；`"*"` 不形成固定版本门槛，但宿主 API 真的变化时仍可能需要适配。
- 插件不关闭 TLS 校验，也不对公网开监听端口。不支持海外站或企业 VPC；官方客户端或服务接口升级可能影响兼容性。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
