<div align="center">
  <img src="icons/qwenwork-api.png" width="112" height="112" alt="Qwenwork API 图标">
  <h1>Qwenwork API</h1>
  <p><strong>把千问办公（QwenWork）接入 DeepSeek Harness：浏览器登录、传输守卫、DSH 原生自动重试、默认 131,072 输出上限与有界自动续跑。</strong></p>
  <p>
    <a href="https://github.com/yangfyustc/dsh-qwenwork-guard/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/yangfyustc/dsh-qwenwork-guard/actions/workflows/ci.yml/badge.svg"></a>
    <img alt="Version 0.7.1" src="https://img.shields.io/badge/version-0.7.1-4D6BFE?style=flat-square">
    <img alt="DSH version unpinned" src="https://img.shields.io/badge/DSH-unpinned-111827?style=flat-square">
    <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square">
    <img alt="offline test suite passing" src="https://img.shields.io/badge/offline_tests-suite%20passing-22C55E?style=flat-square">
  </p>
</div>

> [!IMPORTANT]
> **Qwenwork API 是社区第三方插件，不是千问办公或 DeepSeek 的官方产品。** 它通过你自己的公司授权账号使用千问办公的模型服务，不提供、不绕过账号权限或积分限制。使用前请确认组织允许该用法。

## 概述

Qwenwork API 用公司授权账号把千问办公模型接入 DSH，保留 DSH 的模型选择、工具调用、逐模型设置与设置页。插件只在本机启动回环 shim，把 DSH 的标准聊天请求改写成千问办公签名请求；不需要 API Key、常驻 magpie 或单独守护进程。

**当前版本 0.7.1**：默认输出上限提高到 **131,072**，并新增**有界自动续跑**；自动压缩与诊断账本仍默认关闭。

## 核心特性

- **账号与模型目录**：浏览器完成千问办公授权，凭据只保存在本机。支持刷新账号模型目录、逐模型开关，以及上下文窗口、图片输入、思考强度覆盖；可查看套餐、有效期与积分。测连接是只读账号探针，不消耗积分；逐模型测试会发送极小请求，消耗少量积分。
- **180 秒早停与取消传播**：首段有效输出和流中有效进展的等待预算均为 180 秒；空事件与保活流量不算进展。DSH 或用户取消时，取消信号沿请求链传播到上游。
- **交给 DSH 自动重试**：超时、断流、限流、空响应与工具参数错误等交给 `@deepseek-ai/dsh-llm-retry`，默认最多重试 5 次（含首试最多 6 次请求），指数退避 500 ms–10 s、10% 抖动。认证失败、额度不足、无效请求与上下文溢出不会自动重试；每次重试都是新的计费请求。
- **默认输出上限 131,072**：模型目录未显式给出更低 `max_output_tokens` 时，向 DSH 申报 131,072，并让请求头与压缩预留使用同一输出上限；目录显式更低值仍优先。这是单次请求预算，不保证网关接受或模型一定产出正文，本版没有自动降级。
- **有界自动续跑（默认开启）**：当 qwenwork 回合以 `max-tokens` 结束，且最后一条 assistant 只有 reasoning、没有正文或工具调用时，先在 `turn/end` 装填，等 agent 变为 `idle` 后在微任务中调用 `agent.followup()`；投递前重新确认状态、agent 身份、未中止与无待处理输入。默认连续最多 2 次（可设 0–5；`autoContinueEnabled: false` 或上限 0 关闭）；`user`、`user-question-reply`、`im` 人工输入或非 `max-tokens` 回合结束会清零。若已有待处理输入则让位。不调用 `compactNow()`、不改写请求、不换模型；每次续跑都是新的计费请求。
- **工具调用参数修复**：部分模型会把多个工具调用挤在同一个流式 index 下，插件将其拆回独立的合法调用；合法参数与真正残缺的参数保持原样。
- **可选自动压缩（默认关闭）**：在设置页「自动压缩」显式启用后，才把 qwenwork 已启用模型的策略写入 `compaction-basic`；默认阈值 16%、保留近期原文 3%、摘要模型跟随当前对话模型。插件不自动启用 `command-compact`，也不改其他 provider 的行或策略。profile 级只有一个 `compaction-basic` 行：一旦开启，其他 provider 也会按 DSH 默认策略参与自动压缩。
- **诊断账本（默认关闭）**：`telemetryEnabled: false` 时不注册监听、不写入、不创建文件；开启后只记录时间、阶段、错误分类、HTTP 状态、模型 id、耗时等白名单元数据，不含提示词、正文、工具参数、请求头或密钥。
- **跨 Host 重启恢复**：由 DSH 官方可选 bundle `@deepseek-ai/dsh-session-auto-resume` 负责；它与本插件在当前活跃会话中的自动续跑相互独立，本插件不依赖、也不随包分发它。

## 安装

**要求**：DeepSeek Harness Desktop，已验证 `0.4.0-rc.1` 与 `0.4.0-rc.2`。不锁定 DSH 版本；运行时共享包以 `"*"` peer 声明，由宿主提供，无需单独安装运行时依赖。开发测试使用 Node 22.19+ 或 24+。

1. 获取本仓库源码，或从 GitHub Releases 下载发布包。
2. 打开 DSH → **设置 → 插件 → 添加插件**，选择 `dsh-qwenwork-guard` 目录。
3. 确认插件列表出现 **Qwenwork API** 并启用。
4. 打开 **设置 → Qwenwork API → 登录**，在浏览器完成授权。
5. 新开会话，在模型选择器中选择千问办公模型。

技术包名/目录名仍是 `dsh-qwenwork-guard`，provider id 是 `qwenwork`，设置页路由是 `/plugins/dsh-qwenwork-guard/*`。若曾安装旧包 `dsh-connect-qwenwork`，先在插件管理禁用它，再启用本插件；旧包占用路由时会一次性报 `DUPLICATE_ADAPTER`，禁用旧包后重新启用或重启 DSH 即可。

## 配置与默认值

| 配置 | 默认值 | 说明 |
| --- | ---: | --- |
| `firstOutputTimeoutMs` / `streamIdleTimeoutMs` | `180000` / `180000` | 单次尝试的首段与流中空闲等待预算 |
| `maxRetries` | `5` | 交给 DSH `llm-retry` 的重试次数；`0` 可关闭 |
| `retryInitialDelayMs` / `retryMaxDelayMs` / `retryJitterRatio` | `500` / `10000` / `0.1` | 退避起点、单次等待上限与抖动 |
| `autoContinueEnabled` / `autoContinueMaxAttempts` | `true` / `2` | 仅 reasoning 的 `max-tokens` 回合自动续跑；上限 `0–5`，`0` 等价关闭 |
| `telemetryEnabled` / `telemetryMaxBytes` | `false` / `1048576` | 诊断账本开关与轮转阈值；关闭时不监听、不写入 |
| 自动压缩 | 关闭 | 在设置页显式启用；默认阈值 16%、保留近期原文 3% |

这些默认值写在 `cordis.patch.yml`，可在插件配置中覆盖；`telemetryEnabled`、`telemetryMaxBytes` 由运行期默认值生效。自动压缩与诊断账本默认关闭，插件默认不写入 `compaction-basic` 覆盖，也不启用 `command-compact`。需要恢复 0.6.2 旧压缩默认的用户自担迁移片段见 [RESILIENCE.md](docs/RESILIENCE.md#恢复-062-的旧行为用户自担的手动配置)。

1M 窗口、阈值 16% 下，触发点约为 **160,000** tokens；默认输出预留 131,072 时，3% 的近期原文保留约为 **26,067** tokens。压缩仍由 DSH 原生 `compaction-basic` 与 token meter 执行。

## 验证与已知限制

- 离线测试 **157/157** 通过，`scripts/validate-manifest.mjs` 与 `scripts/client.mjs` 通过。历史 0.7.0 已在 DSH `0.4.0-rc.2` 完成真实模型调用；0.7.1 仅完成离线测试与 DSH 源码核对。
- **0.7.1 尚未实测**：`max_tokens: 131072` 的真实网关接受度、真实回合中的自动续跑触发/上限/计费、`configuredMaxTokens` 在真实请求头与压缩预留中的链路，以及 0.7.1 的 DSH 重载与设置页端到端。
- 131,072 只是向 DSH 申报的预算，不保证上游接受、不保证模型产生正文，也不保证自动续跑一定触发；网关拒绝超长 `max_tokens` 时按 DSH 错误路径失败。
- 自动续跑只处理当前活跃会话中“仅 reasoning 的 `max-tokens`”这一种停滞，不替代跨重启恢复、不更换模型，也不替代用户决定下一步。
- 上游协议与签名组件可能变化；模型、上下文窗口与可用性以账号目录和实际网关为准。只提供单一“是否推理”开关映射；不支持海外站或非标准企业 VPC 接口。
- 完整证据、时序依据与未验证项见 [RESILIENCE.md](docs/RESILIENCE.md)；更细的使用与设置说明见 [DETAIL.md](docs/DETAIL.md)，历史变更见 [CHANGELOG.md](CHANGELOG.md)。

## 开发与测试

```sh
npm test              # 离线测试
npm run manifest      # package / patch / 语法自检
npm run client        # 浏览器半契约与渲染检查
npm run check         # 以上三项
```

测试不调用真实模型、不消耗积分。CI 在 Ubuntu/Windows、Node 22/24 上运行测试与 manifest 校验；贡献约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 隐私与安全

- 登录凭据保存在 `$DSH_HOME/.qwenwork-auth.json`（0600），退出登录即删除；模型目录缓存与逐模型设置也保存在 `$DSH_HOME` 下，不进入仓库。
- 自动压缩设置与撤销状态保存在 `$DSH_HOME/.qwenwork-compaction.json`；自动续跑会追加一条固定中文提示并持久化到会话日志；诊断账本默认关闭，详见上文。
- 设置页浏览器半拿不到 token；回环路由要求宿主鉴权并做 Host/同源检查；插件不关闭 TLS 校验，不对公网开放监听端口。
- 对话内容、工具结果与图片会发送给千问办公服务端处理；请按组织的审计与数据保留政策使用。详见 [SECURITY.md](SECURITY.md)。

## 许可证与来源

Qwenwork API 是社区独立派生实现：协议与登录适配参考 [pi-qwenwork-provider](https://github.com/ErkundenSie/pi-qwenwork-provider)、[qwenwork-magpie](https://github.com/tianyn1990/qwenwork-magpie/tree/v0.1.0) 与 [dsh-connect-qwenwork](https://github.com/ponm3ay/dsh-connect-qwenwork)，并合并本仓库的传输、重试、自动续跑与压缩增强。

本仓库自有代码及修改采用 [MIT License](LICENSE)：`Copyright (c) 2026 yangfyustc`；上游 MIT 代码保留原版权声明（`Copyright (c) 2026 tianyn1990`；`wasm-bindgen` 桥接部分 `Copyright (c) 2026 Jet`）。完整条款与版权行见 [LICENSE](LICENSE)。

官方 WASM 组件 `.qwenwork-runtime/qoder-auth-wasm/qoder_auth_wasm_bg.wasm` **不在 MIT 许可范围内**，权利归原权利人所有。其来源、固定提交与其他第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。QwenWork、千问办公、DeepSeek、DeepSeek Harness 等名称归各自权利人所有。
