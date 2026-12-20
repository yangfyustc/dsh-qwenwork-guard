# 抗挂起与自动压缩（Qwenwork API 0.5.1）

Qwenwork API 从 `dsh-connect-qwenwork@0.4.4` 派生，以独立包名 `dsh-qwenwork-guard` 安装；provider 仍是 `qwenwork`。账号、模型、持久化文件和原有功能都沿用，设置页路由挂到 `/plugins/dsh-qwenwork-guard/*`。

> 以下为维护者在 DSH Desktop `0.3.0-rc.4` 上的运行记录，供复核与排查参考。实际触发时间、摘要用量和积分受账号、模型目录及上游负载影响，不构成性能保证或计费承诺。

## 默认保护值

| 配置 | 默认值 | 作用 |
| --- | ---: | --- |
| `firstOutputTimeoutMs` | `180000` | 从向上游派发起，到拿到首段 `content` / `reasoning` / `tool_calls` / `finish_reason` 的总预算。空 SSE 信封、`usage`-only、TCP 保活不算进展。 |
| `streamIdleTimeoutMs` | `180000` | 首段有效输出出现后，两次有效进展之间的最大空闲。持续有效输出不会被总时限截断。 |
| `maxRetries` | `0` | qwenwork 的 DSH retry policy 默认不自动重试；失败结束该轮，把重试决定交给人。 |

由 `lib/resilience.mjs` 推导的层级：

| 层 | 超时 | 说明 |
| --- | ---: | --- |
| 插件首段/空闲早停 | 180 s | 主动 abort，返回人工接管错误 |
| 内层 `node:http(s)` 传输守卫 | 210 s | 比插件早停多 30 s，正常不会先响 |
| DSH 流空闲看门狗 / OpenAI SDK timeout | 240 s | 给插件留 60 s 投递错误 |
| 外层 `node:http(s)` 传输守卫 | 300 s | OpenAI SDK → 本机 shim，高于 SDK timeout |

`retryableCodes` 只有 `RATE_LIMIT`；`TIMEOUT` / `SERVER` / `TRANSPORT` 不自动重试。DSH schema 要求至少一个 code，默认 `maxRetries: 0` 使该列表不会实际触发。

## 内部实现

- `lib/transport.mjs`：零第三方依赖、只用 `node:http` / `node:https` / `node:stream` 的两跳 Fetch 表面。显式 `headersTimeoutMs` / `bodyTimeoutMs`、AbortSignal 销毁 socket；不改全局 dispatcher。
- `lib/adapter.mjs`：只给 pi-ai 的 `stream` / `streamSimple` 注入外层 Fetch 和已解析 profile 字段，不替换 SDK 或模型描述符。
- `lib/chat.mjs`：首段绝对计时，之后按有效输出刷新空闲计时；超时用同一 AbortController 中止上游 fetch。未发头抛 `UpstreamWaitTimeoutError`；已发头用 SSE error。
- `lib/shim.mjs`：本地响应提前关闭会 abort 上游请求；请求体读取也监听 `aborted`，用户停止或外层取消后旧请求不会继续在后台运行。
- `lib/errors.mjs`：超时归一成 HTTP 504 / `upstream_first_output_timeout` 或流内 `upstream_stream_idle_timeout`，文案写明阶段、秒数与“请人工接管”；已有 401/429 等错误行为保留，不带凭据。
- `lib/index.js`：直接读取并校验 `config`（不新增依赖）；给 shim 与 adapter 各自分配并关闭连接池。若旧包仍持有 `qwenwork`，`DUPLICATE_ADAPTER` 时每 100 ms 重试，旧包释放后由本包接管，无需中间发一次注定失败的模型调用。
- `lib/client.js`、`lib/panel.mjs` 等客户端/路由标识改用新包名；可见标题、模型提供方显示名和中英文 locale 标题统一为 **Qwenwork API**，账号、模型开关、能力、登录探针数据格式未变。插件图标直接采用品牌套件的 `logo-128.png`（实际 256×256 RGBA，像素与 `app.ico` 的 256 帧一致），以 `icons/qwenwork-api.png` 入库，通过 `exports["./icon"]` 导出；DSH 只接受 SVG/PNG/JPEG/WebP，不能直接导出 ICO。

### 人工看到什么

- 首段超时（未发头）：HTTP `504`，`error.code = upstream_first_output_timeout`。
- 首段后停滞：流内 SSE error，`error.code = upstream_stream_idle_timeout`。
- 文案示例：`千问办公上游在返回首段有效模型输出前等待超过 180 秒，已停止等待并取消本次请求。请人工接管：决定是否重试、切换模型/提供方，或先压缩上下文。`
- 错误不是阻塞式弹窗：qwenwork 不自动重试，该轮停在错误上，由人决定重发/切模型/压缩。

## 自动压缩

最终 `cordis.patch.yml` 不只覆盖配置，还显式启用原先被 desktop profile 关掉的两个内置后端：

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
        retainRatio: 0.03
        summarizationProvider: qwenwork
        summarizationModel: qwen3.8-flash
- id: command-compact
  name: "@deepseek-ai/dsh-command-compact"
  disabled: false
```

第一次只覆盖参数时，实际运行的插件列表仍是 `compaction-basic enabled:false`，会话超过 45 万 token 也没有压缩事件。补上 `disabled:false` 并重载后，两行变为 `enabled:true / fiberPhase:active`，真实会话随即触发压缩。**只覆盖 config 不会启动原本禁用的插件。**

策略计算（对 qwenwork 报给 DSH 的 `W=1,000,000`、输出预留约 `O=32,768`、默认 `headroomTokens=65,536`）：

- 触发阈值 `floor(min(W×0.16, W−O−B)) = 160,000` tokens（原默认约 80 万）。
- 保留近期原文 `floor((W−O)×0.03) = 29,016` tokens。
- 只覆盖 `qwenwork/deepseek-flash`，其他模型/provider 继续 DSH 默认。
- 摘要走公司授权账号的 `qwenwork/qwen3.8-flash`，消耗公司积分；摘要调用本身受同样的传输保护约束。
- 约 16 万/2.9 万是依据原会话在约 23.3 万后明显变慢而设的经验起始值，不是上游保证的安全阈值。很大的单条工具结果/图片仍可能使压力跳过阈值后再触发；要看日志实测调整。
- 压缩摘要持久化替换较早上下文，追加式会话日志仍保留旧内容；`/compact` 已启用，可供空闲会话手动触发。

### 真实触发记录（本会话）

| 项 | 实测值 |
| --- | --- |
| 触发前上下文压力 | 470,365 tokens（插件启用压缩时本会话已超阈值，因此没有观察到首次跨过 16 万的精确刻度） |
| `compaction/start` | 2026-12-20T08:34:12.276Z |
| `compaction/summary` | 2026-12-20T08:35:08.795Z |
| `compaction/end` | 2026-12-20T08:35:08.797Z |
| 摘要耗时 | 约 56.52 秒（在 180 秒预算内） |
| 摘要模型 | `qwenwork / qwen3.8-flash` |
| 被摘要遮蔽的旧上下文 | 361,442 tokens |
| 摘要 usage | output 5,297 tokens；cacheWrite 345,984 tokens |
| 后续模型压力 | 47万余 → 55,166 tokens；之后步骤继续成功 |

## 验证结果

离线：**104/104 通过**（原 86 + 超时/取消 16 + 品牌/图标 2，`--test-isolation=none`）；JS/MJS 语法检查全部通过；所有 JSON 可解析 0 错误；`scripts/client.mjs` 客户端半契约通过。新增覆盖真实本机 HTTP 超时/空闲/取消/SSE 错误、bundle patch 必须先显式 `disabled:false`，以及显示名称、icon 导出路径和 PNG 内容回归断言。

真实链路：

- 新包在 profile 为 `enabled:true / fiberPhase:active`；旧包 0.4.4 证据为 `enabled:false`，原目录 55 文件、无新增 `lib/transport.mjs`。
- 禁用旧包后，当前会话后续模型步骤成功；压缩摘要实际由 `qwenwork/qwen3.8-flash` 返回并落盘为 `compaction/start`、`compaction/summary`、`compaction/end`。
- 只读账号探针经新的显式传输返回 `ok:true, verdict:available, 凭据有效，网关可达`，178 ms（不发聊天、不扣积分）。
- 新包代码目录 57 文件，工作区与安装 `link:` 指向同一目录，无第二份运行副本。

### 未验证 / 边界

- 没有在本轮真实复现一次上游连续 180 秒无有效输出的慢请求；180 秒早停和取消由本机 socket 级测试覆盖，不能把真实慢路径说成已实测。
- 没有在真实 16 万刻度逐级观察第一次触发；实测是已经 47 万时启用后立即触发，后续降到约 5.5 万。
- 设置页客户端契约脚本通过；本轮未重新打开桌面窗口做视觉/点击验收。
- 摘要模型输出 token 消耗已记录，但公司积分余额扣减未在本轮核实；摘要默认输出上限 65,536 包含推理 token，后续可按实际账单调低。
- 上游若永久不给有效输出，客户端超时不能保证成功；它保证在预算边界主动取消并明确交给人工，不再等到隐式 300 秒后自动重试多次。

## 安装 / 回滚

- 新包：profile 当前只列 `dsh-qwenwork-guard` 为启用的千问包；源码目录就是 `link:` 安装源。迁移前旧包 `dsh-connect-qwenwork@0.4.4` 保留为禁用状态，凭据 `.qwenwork-*` 未改。
- 回滚时先让当前会话改用别的 provider，再在插件管理禁用 `dsh-qwenwork-guard`、启用旧版 `dsh-connect-qwenwork@0.4.4`。旧版没有“等待释放”的接管逻辑，所以不要只先启用旧版就指望它接管仍在运行的另一个适配器。
- 公开上传前：README 与文档已移除维护者机器的绝对路径；不要提交 `.qwenwork.local.json`、`.qwenwork-auth.json` 或实际模型覆盖文件。官方签名 WASM 的再分发权利需单独确认，见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。
- 临时安装、探针与检查脚本只在本轮验证期间使用，交付前已清理；不属于运行时，原版恢复也不依赖该临时目录。
