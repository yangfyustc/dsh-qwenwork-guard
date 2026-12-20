<div align="center">
  <img src="icons/qwenwork-api.png" width="112" height="112" alt="Qwenwork API 图标">
  <h1>Qwenwork API</h1>
  <p><strong>把千问办公（QwenWork）接入 DeepSeek Harness —— 带 180 秒早停、取消传播、零自动重试与 16 万 token 自动压缩。</strong></p>
  <p>
    <img alt="Version 0.5.1" src="https://img.shields.io/badge/version-0.5.1-4D6BFE?style=flat-square">
    <img alt="DSH ^0.3.0-rc.1" src="https://img.shields.io/badge/DSH-%5E0.3.0--rc.1-111827?style=flat-square">
    <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square">
    <img alt="104 offline tests passing" src="https://img.shields.io/badge/offline_tests-104%20passed-22C55E?style=flat-square">
  </p>
</div>

> [!IMPORTANT]
> **Qwenwork API 是社区第三方插件，不是千问办公或 DeepSeek 的官方产品。** 它通过你自己的公司授权账号使用千问办公的模型服务，不提供、不绕过账号权限或积分限制。使用前请确认组织允许该用法。

> **关键区别：** 这不是一个普通模型转发壳。它针对长会话中上游迟迟不返回首段输出、客户端被隐式 300 秒超时挂住、失败后又自动重试的场景，加入了可解释、可回归测试的传输守卫和原生上下文压缩。

## 关键特性

- **不用 API Key。** 用公司在用的千问办公账号，在浏览器完成授权；凭据只保存在本机 `$DSH_HOME`。
- **进程内直连，无单独守护进程。** 插件启动一个只监听本机回环地址的临时 shim，把 DSH 的标准聊天请求改写成千问办公需要的签名请求；不需要常驻 magpie、不需要手工配端口。
- **180 秒首段早停。** 从请求发出起，只有真正的正文、思考、工具调用或结束标记才算有效输出；空事件和保活流量不能给挂起的请求“续命”。
- **流中空闲保护。** 开始输出后若连续 180 秒没有新的有效进展就取消；持续有进展的长回答不会被总时限误杀。
- **停止按钮会真正取消上游。** DSH 取消或用户中止时，取消信号沿 OpenAI SDK → 回环 shim → 签名上游请求传播，不把旧请求留在后台。
- **默认零自动重试。** 超时、服务端错误和传输错误直接结束该轮并交给人决定，不再静默重发多次。超时消息明确要求人工接管，不再只给一个 `UND_ERR_HEADERS_TIMEOUT`。
- **约 16 万 token 原生自动压缩。** 只给 `qwenwork/deepseek-flash` 设置更早的策略：到阈值时由 DSH 原生压缩子系统生成摘要，保留近期原文，然后继续会话；其他模型/provider 维持默认。
- **完整保留原插件能力。** 浏览器登录、账号模型目录、逐模型开关、上下文/图片/思考强度覆盖、图片输入、额度与有效期展示、只读账号探针、逐模型探针与设置页都可继续使用。

## 最新实测

| 项目 | 结果 |
| --- | --- |
| 真实模型调用 | 切换至本插件后，当前长会话继续通过 `qwenwork/deepseek-flash` 完成多步任务 |
| 真实自动压缩 | 在上下文压力 **470,365 tokens** 时触发；`compaction/start → summary → end` 完整落盘；随后压力降到 **55,166 tokens**，会话继续 |
| 摘要明细 | 遮蔽旧上下文 **361,442 tokens**；由 `qwenwork/qwen3.8-flash` 摘要，耗时约 **56.5 秒**，未触及 180 秒超时线 |
| 零积分探针 | 使用新的显式传输，**178 ms** 返回“凭据有效，网关可达”；只读账号接口，不发对话、不生成 token |
| 离线回归 | **104 / 104** 通过，含真实本机 socket 的首段超时、流空闲、取消传播与 SSE 错误测试 |

尚未在真实环境等一次连续 180 秒无首段输出的慢请求（该路径由本机 HTTP 测试覆盖）；积分账单的实际扣减也未核对。完整证据与限制见 [抗挂起与压缩说明](docs/RESILIENCE.md)。

## 安装

**要求：** DeepSeek Harness Desktop，已验证 `0.3.0-rc.4`；包支持范围为 DSH `^0.3.0-rc.1`。插件没有需要额外安装的第三方运行时依赖，开发测试使用 Node 22.19+ 或 24+。

1. 获取本仓库源码：上传到 GitHub 后用 `git clone` 或 **Code → Download ZIP**，也可直接使用已下载的目录。
2. 打开 DSH → **设置 → 插件 → 添加插件**，选择仓库目录 `dsh-qwenwork-guard`。
3. 确认插件列表出现 **Qwenwork API** 且为启用状态。
4. 打开 **设置 → Qwenwork API → 登录**，在浏览器完成授权；授权完成后回到 DSH。
5. 新开会话，在模型选择器里选千问办公模型即可开始使用。

> [!NOTE]
> 插件的技术包名/目录名仍是 `dsh-qwenwork-guard`，模型 provider id 仍是 `qwenwork`；这些稳定标识有意不随显示名称变化，以免已有会话、配置或凭据路径失联。设置页路由是 `/plugins/dsh-qwenwork-guard/*`。

### 如果曾安装旧版 `dsh-connect-qwenwork`

可以平滑并存迁移，不用先卸载旧版：

1. 在插件管理中安装并启用 **Qwenwork API**。旧插件仍持有 `qwenwork` provider 时，新插件会等待它释放，不会注册第二个冲突的适配器。
2. 禁用旧包 `dsh-connect-qwenwork`（不要急着卸载，可留作回滚）。
3. 新插件在旧适配器释放后接管 `qwenwork`。原有登录、模型目录缓存与逐模型设置都可以继续沿用；当前会话不需要更换模型名称。

**回滚顺序：** 先在插件管理禁用 `dsh-qwenwork-guard`，再启用 `dsh-connect-qwenwork@0.4.4`。不要反过来先启用旧版等待它接管——旧版没有等待释放的注册逻辑。若当前会话正用该 provider，建议切换到其他模型后再操作。

## 抗挂起默认值

| 配置 | 默认值 | 行为 |
| --- | ---: | --- |
| `firstOutputTimeoutMs` | `180000` | 等待首段有效输出的总预算；超时主动 abort，返回明确的人工接管错误 |
| `streamIdleTimeoutMs` | `180000` | 已开始输出后的有效进展间隔上限；有进展就重新计时 |
| `maxRetries` | `0` | 不自动重试；即使调大，`retryableCodes` 也仅有 `RATE_LIMIT`，不包含 `TIMEOUT` / `SERVER` / `TRANSPORT` |

时间预算按“插件最早停、传输兜底在后、SDK 最后”的层级设置：

| 层 | 预算 |
| --- | ---: |
| 插件首段/空闲早停 | 180 s |
| 内层 `node:http(s)` 响应头/流空闲兜底 | 210 s |
| DSH 流空闲看门狗 / OpenAI SDK timeout | 240 s |
| 外层 `node:http(s)`（SDK → 本机 shim） | 300 s |

错误行为：

- **未开始响应时超时：** HTTP `504`，错误码 `upstream_first_output_timeout`，说明已等待多少秒以及请人工决定是否重试、切换模型或压缩上下文。
- **已开始响应后停滞：** 流内 SSE error，错误码 `upstream_stream_idle_timeout`。
- 不再先等隐式 300 秒、再被 SDK 归类成可重试的 `TIMEOUT` 并发起多轮重试。上游如果永久不返回有效内容，插件不能保证成功，只能保证按预算停止并把选择交给人。
- 默认值在 [cordis.patch.yml](cordis.patch.yml) 的插件 `config` 中；`apply(ctx, config)` 直接读取它们，不依赖额外配置库。

### 为什么需要这层

原版在长会话、上下文很大时，Node 内嵌 undici 对回环 shim 的默认请求头计时器（300 秒）可能先于插件显式等待逻辑触发；而 shim 又要等上游首个有效输出后才发本地响应头。结果是用户看到裸的 `UND_ERR_HEADERS_TIMEOUT`，同时 DSH 还会把 `TIMEOUT` 自动重试多次。本版把两跳传输替换为有显式预算的 `node:http(s)` 实现，并在更早的 180 秒处给出可读、不可重试的错误。完整根因见 [开发记录](docs/RESILIENCE.md)。

## 自动上下文压缩

压缩由 DSH 原生 `compaction-basic` 与 token meter 完成，不是插件偷偷改写消息。本包的 patch 会：

1. 显式启用原本可能处于 disabled 的 `compaction-basic` 和 `command-compact`；
2. 只对 `qwenwork/deepseek-flash` 覆盖策略，不影响其他 route。

| 参数 | 值 | 含义 |
| --- | ---: | --- |
| `thresholdRatio` | `0.16` | 对 1,000,000 tokens 的声明窗口触发阈值约 **160,000**（原默认约 80 万） |
| `retainRatio` | `0.03` | 保留约 **29,016** tokens 的近期原文 |
| `summarizationProvider` | `qwenwork` | 摘要仍走账号授权 |
| `summarizationModel` | `qwen3.8-flash` | 摘要模型；属于公司账号消耗，实际积分扣减以账单为准 |

> [!TIP]
> `16 万 / 2.9 万` 是初始保守值，不是上游保证安全的硬边界。特别大的单条工具结果或图片仍可能让压力一步越线后再触发。可以根据组织账号的实际速度和额度在 `cordis.patch.yml` 调整。会话已持久化的摘要会替换较早上下文；追加式原始日志仍在本地；空闲时可手动用 `/compact`。

## 设置与日常使用

**设置 → Qwenwork API** 中可以：

- **账号：** 查看登录状态、套餐、有效期、积分余额与凭据状态；浏览器授权或退出登录。
- **模型：** 刷新账号目录；逐模型开关；覆盖上下文窗口、图片输入、思考强度。关掉的模型不会出现在 DSH 模型选择器；修改过的项可“跟随目录”撤回。
- **诊断：** 查看随附签名组件版本、凭据保存位置；运行探针。

| 探针 | 做什么 | 是否消耗积分 |
| --- | --- | --- |
| **测连接** | 只读账号接口，验证凭据与网关可达 | 否，不发聊天 |
| **测全部模型** / 每行 **测试** | 发一条极小的 `ping`，输出预算 8 tokens，读到第一字节即断开 | 是，少量；执行前会确认 |

详细的模型目录字段、逐模型覆盖语义、目录缓存、排障与配置示例见 [使用说明](docs/DETAIL.md)；凭据与回环围栏见 [SECURITY.md](SECURITY.md)。

## 隐私与安全

- 凭据文件默认位于 `$DSH_HOME/.qwenwork-auth.json`（0600），退出登录即删除；模型开关与目录缓存是另外的本地文件，仓库不包含这些文件。
- 设置页的浏览器半拿不到 token；回环路由要求宿主鉴权，并做回环 `Host` / 同源检查。
- 对话内容、工具结果、图片仍需发送给千问办公服务端处理，本插件不会把它们上传到别处；请按组织的审计、数据保留和模型使用政策决定能否使用。
- 插件不关闭 TLS 校验，不对公网开监听端口。它不把 DSH 会话同步到千问办公网页的聊天列表，也不读取官方桌面客户端的登录文件。
- **第三方组件合规：** `.qwenwork-runtime/qoder-auth-wasm/qoder_auth_wasm_bg.wasm` 是从千问办公官方桌面客户端提取的签名组件，**不在本仓库 MIT 许可内**。公开 fork、上传 GitHub 或发布安装包前，请确认你拥有再分发权利；否则从公开仓库移除该二进制，让用户通过 `QWENWORK_WASM_PATH` / `QWENWORK_APP_PATH` 使用自备官方组件。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 兼容性与已知限制

- 面向 DeepSeek Harness Desktop 的 host/client 插件契约；本机在 DSH `0.3.0-rc.4` 验证。DSH 小版本升级后若宿主 API 变化，可能需要调整。
- 千问办公服务端协议与官方签名组件可能随时变化；模型、上下文窗口和可用性以账号目录与实际网关为准，内置快照只是兜底。不支持海外站或企业 VPC 的非标准接口。
- 只提供单一“是否推理”开关的语义映射：DSH 任何非 `off` 的思考等级都映射为打开推理，不能保证不同等级对应不同推理预算。
- 大上下文是否稳定取决于上游当前状态；180 秒预算保护的是客户端不无限挂住，不保证上游一定在预算内回复。
- 原版 86 项离线测试继续保留，本 fork 新增 16 项超时/取消测试与 2 项品牌/图标回归测试，共 104 项。未验证项已在 [抗挂起与压缩说明](docs/RESILIENCE.md) 标明。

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
| `lib/index.js`、`lib/adapter.mjs`、`lib/shim.mjs` | DSH provider 注册、pi-ai 适配、进程内 OpenAI-compatible 回环入口 |
| `lib/transport.mjs`、`lib/resilience.mjs` | 两跳显式 Fetch、计时预算、看门狗与 retryPolicy |
| `lib/chat.mjs`、`lib/errors.mjs` | 签名请求、SSE 解析、首段/空闲计时、取消传播、错误归一化 |
| `lib/account.mjs`、`lib/store.mjs`、`lib/login.mjs`、`lib/probe.mjs` | OAuth、凭据存储、只读/模型探针 |
| `lib/catalog*.mjs`、`lib/model-*.mjs` | 模型目录、覆盖层、逐模型开关与能力 |
| `lib/panel*.mjs`、`lib/client.js`、`lib/http-fence.mjs` | 设置页宿主路由、载荷、React 浏览器半与安全围栏 |
| `cordis.patch.yml`、`locale/`、`icons/` | bundle 注册、压缩策略、显示名称与图标资源 |
| `test/`、`scripts/` | 离线回归、客户端契约、真实 DSH 运行检查脚本 |

## 致谢、来源与许可

Qwenwork API 是独立派生版：从 [dsh-connect-qwenwork@0.4.4](https://github.com/ponm3ay/dsh-connect-qwenwork) 的 MIT 代码出发，保留其模型接入、设置页与探针，并合并抗挂起、取消传播、零重试与原生压缩增强。更上游的协议适配来自 [pi-qwenwork-provider](https://github.com/ErkundenSie/pi-qwenwork-provider) 与 [qwenwork-magpie](https://github.com/tianyn1990/qwenwork-magpie/tree/v0.1.0)。原始版权声明保留于 [LICENSE](LICENSE)，其他来源、固定提交和组件权利说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本仓库自有代码采用 [MIT License](LICENSE)；官方 WASM 组件不在此许可范围内。QwenWork、千问办公、DeepSeek、DeepSeek Harness 等名称归各自权利人所有。
