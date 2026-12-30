window.__ModuleLoader__.load({
	id: "dsh-qwenwork-guard",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		var React = require("react");
		var h = React.createElement;

		/**
		 * Qwenwork API settings panel (browser half).
		 *
		 * Registered into `settings.section`, the seat the Settings shell gives a
		 * plugin that owns its own page — the same seat dsh-connect-trae /
		 * workbuddy / qoder use. The shell draws the nav row, the title and the
		 * close control; this module draws only the page body.
		 *
		 * Design notes, learned from those three panels rather than invented here:
		 *   - a page header (title + one-line description) above the cards;
		 *   - cards on `bg-layer-3` with a `border-l2` hairline and 12px radius;
		 *   - status is a dot + word, never a colour alone;
		 *   - every metric is `font-variant-numeric: tabular-nums` so digits do not
		 *     jitter between polls;
		 *   - only tokens that exist in design-platform.css, each with a literal
		 *     fallback so a theme that drops one still renders;
		 *   - styles injected once through a `data-plugin-css` tag, the way the
		 *     Trae panel does it.
		 *
		 * The browser never sees a token: it asks the Host's loopback routes for
		 * "am I signed in", and opens the authorization page the Host hands back.
		 */

		var NS = "dsh-qwenwork-guard";
		var BASE = "/plugins/dsh-qwenwork-guard";
		var SECTION_ID = "qwenwork";

		/** Text, Chinese only — matching the plugin's other copy. */
		var TEXT = {
			pageTitle: "Qwenwork API",
			pageDesc: "把千问办公账号接入 DSH：在浏览器完成授权，然后在模型选择器里直接使用该账号的模型。",
			checking: "正在读取…",
			signedOut: "未登录",
			signedIn: "已登录",
			expired: "已过期",
			expiringSoon: "即将过期",
			account: "账号",
			plan: "套餐",
			balance: "办公积分",
			balanceLoading: "读取中…",
			balanceUnknown: "读不到",
			expiresAt: "有效期至",
			store: "凭据文件",
			runtime: "签名组件",
			runtimeOk: "{version} · {release}",
			runtimeMissing: "找不到",
			refresh: "刷新",
			refreshCredits: "查积分",
			login: "登录",
			loginStarting: "正在打开…",
			waiting: "等待浏览器授权",
			cancel: "取消",
			logout: "退出登录",
			logoutConfirm: "退出后需要重新在浏览器授权。",
			confirmLogout: "退出",
			confirm: "确认",
			models: "可用模型",
			modelsRefresh: "刷新列表",
			modelsRefreshing: "读取中…",
			modelsRefreshedAt: "上次刷新 {time}",
			modelsEmpty: "登录后这里会列出该账号可用的模型。",
			modelsNone: "该账号的目录里没有可用模型，试试刷新列表。",
			modelsSummary: "已开启 {on} / {total} 个；关掉的不会出现在模型选择器里。",
			modelOn: "开启",
			modelOff: "关闭",
			modelToggleFailed: "保存失败：{msg}",
			fieldContext: "上下文",
			fieldImage: "图片",
			fieldEffort: "思考强度",
			fieldOverridden: "已改",
			imageOn: "支持",
			imageOff: "不支持",
			reset: "跟随目录",
			resetToCatalog: "恢复为目录值：{value}",
			effortDefault: "跟随默认",
			effort_off: "关闭",
			effort_minimal: "最低",
			effort_low: "低",
			effort_medium: "中",
			effort_high: "高",
			effort_xhigh: "更高",
			effort_max: "最高",
			// testing
			testAccount: "测连接",
			testAccountRunning: "测试中…",
			testAccountHint: "只读账号信息，验证凭据和网络，不消耗积分。",
			testAll: "测全部模型",
			testAllRunning: "逐个测试中…",
			testModel: "测试",
			testModelHint: "发一条最小请求，读到第一个字就断开。会消耗少量积分。",
			testCostWarning: "「测连接」只读账号信息，不消耗积分；「测全部模型」和每个模型的「测试」会发真实请求，消耗少量积分。",
			testAllConfirm: "逐个测试 {n} 个已开启的模型？每个发一条最小请求，会消耗积分，且要跑一会儿。",
			testAccountOk: "连接正常（{ms}ms）",
			testAccountOkAccount: "连接正常：{account}（{ms}ms）",
			testAccountFail: "连接失败：{detail}",
			testSummary: "可用 {ok} / {total}",
			testSummaryFail: "可用 {ok} / {total}，{bad} 个有问题",
			verdict_available: "可用",
			verdict_empty: "无输出",
			verdict_unsupported: "不支持",
			verdict_auth: "登录失效",
			verdict_quota: "积分不足",
			verdict_rate_limited: "被限流",
			verdict_timeout: "超时",
			verdict_network: "网络失败",
			verdict_testing: "测试中",
			hint: "登录状态只保存在本机，浏览器那一半拿不到 token。",
			unavailable: "读不到插件接口",
			retry: "重试",
			loginStarted: "已在浏览器打开授权页，完成后回到这里，会自动继续。",
			loginDone: "授权完成",
			loginFailed: "授权失败：{msg}",
			modelsFailed: "刷新失败：{msg}",
			logoutFailed: "退出失败：{msg}",
			sectionAccount: "账号",
			sectionModels: "模型",
			sectionCompaction: "自动压缩",
			sectionDiagnostics: "诊断",
			reauth: "重新登录",
			// optional auto-compaction card
			compactDesc: "为已启用的 qwenwork 模型设置上下文压缩。默认关闭，修改后需点「应用设置」才会写入 DSH。",
			compactSwitch: "启用自动压缩",
			compactThreshold: "阈值比例",
			compactRetain: "保留近期原文比例",
			compactSummary: "摘要模型",
			compactFollowModel: "跟随当前对话模型",
			compactApply: "应用设置",
			compactApplying: "正在应用…",
			compactApplied: "自动压缩设置已应用。",
			compactDisabled: "已关闭自动压缩，并撤销本插件写入的 qwenwork 策略。",
			compactEstimate: "估算触发阈值：约 {range} tokens",
			compactEstimateNone: "没有可估算的已启用 qwenwork 模型。",
			compactEstimateNote: "按模型上下文窗口与 DSH 默认 32K 余量估算；实际以 DSH 运行为准。",
			compactScopeNote: "只写入 qwenwork 已启用模型的 modelPolicies；其他 provider 与其他 compaction-basic 字段保持不变。",
			compactOtherProviders: "compaction-basic 是 profile 级插件：行被打开后，其他 provider 也会按 DSH 默认策略参与自动压缩。",
			compactEnableNote: "关闭时只撤销本插件写入的 qwenwork 策略；只有该行是本插件打开时，才会恢复为禁用。",
			compactSummaryNote: "摘要模型只列当前已启用的 qwenwork 模型；被选模型关闭后，重新应用会回退为跟随当前对话模型。",
			compactManualNote: "不会启用 /compact 命令；手动压缩仍由 DSH 自己管理。",
			compactSaved: "已生效",
			compactOn: "开启",
			compactOff: "已关闭",
			compactPending: "待重启",
			compactNotApplied: "未生效",
			compactUnavailable: "当前宿主没有提供自动压缩设置接口。",
			compactSummaryMissing: "（当前已关闭）",
			compactHint: "不会直接编辑 profile 的 cordis.patch.yml。",
			compactNeedRefresh: "已保存，但尚未确认宿主状态，请稍后刷新页面查看。",
			compactNoModels: "没有已启用的 qwenwork 模型；启用自动压缩前请先在模型卡里开启至少一个模型。",
			compactInvalidThreshold: "阈值比例必须在 1% 到 90% 之间。",
			compactInvalidRetain: "保留近期原文比例必须在 0% 到 50% 之间，且小于阈值比例。",
			compactFailed: "保存失败：{msg}",
			// diagnostics ledger
			diagLedger: "诊断账本",
			diagSwitch: "启用诊断账本",
			diagSwitchOn: "已开启",
			diagSwitchOff: "已关闭",
			diagFile: "账本文件",
			diagNote: "关闭时不会注册请求监听、不会写入，也不会创建账本文件。开启后只记录元数据（不保存提示词、响应正文或密钥），用于排查；不提供自动恢复能力。",
			diagCanEditOff: "当前宿主没有提供 configEditor 服务，无法在页面修改；可手动编辑插件配置中的 telemetryEnabled。",
			diagSavedOn: "已开启诊断账本，插件已重新加载。",
			diagSavedOff: "已关闭诊断账本，不再注册监听或写入。",
			diagUnavailable: "当前宿主没有提供诊断账本设置。",
			diagFailed: "保存失败：{msg}",
			diagPending: "正在等待插件重新加载…",
		};

		function t(key, vars) {
			var text = TEXT[key] || key;
			if (vars === undefined) return text;
			return text.replace(/\{(\w+)\}/g, function (match, name) {
				return vars[name] === undefined ? match : String(vars[name]);
			});
		}

		/**
		 * The panel stylesheet.
		 *
		 * Every `var()` carries a literal fallback: a host theme that stops
		 * exporting a token degrades to a readable colour instead of `unset`.
		 * The prefix is `dsq-`, distinct from the `dsm-` the other connectors use
		 * so two panels open in one page cannot collide.
		 */
		var CSS = [
			'.dsq-root{display:flex;flex-direction:column;gap:18px;color:var(--dsw-alias-label-primary,#e6e6e6);font-size:13px;line-height:1.5}',
			// page header
			'.dsq-head{display:flex;flex-direction:column;gap:4px}',
			'.dsq-head-title{margin:0;font-size:20px;font-weight:600;line-height:1.4;letter-spacing:.1px}',
			'.dsq-head-desc{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#999)}',
			// card
			'.dsq-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,#36373b);border-radius:12px;background:var(--dsw-alias-bg-layer-3,#202126);transition:border-color .16s}',
			'.dsq-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;flex-wrap:wrap}',
			'.dsq-card-title{margin:0;font-size:15px;font-weight:600;line-height:1.4}',
			'.dsq-card-body{display:flex;flex-direction:column;gap:14px;margin:0 16px;padding:14px 0 16px;border-top:1px solid var(--dsw-alias-border-l2,#36373b)}',
			'.dsq-card-body>p{margin:0}',
			'.dsq-card-body:empty{display:none}',
			// status pill
			'.dsq-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#36373b);background:var(--dsw-alias-bg-layer-2,#24262c);font-size:11.5px;font-weight:600;line-height:18px;white-space:nowrap}',
			'.dsq-dot{width:7px;height:7px;border-radius:50%;flex:none;background:currentColor}',
			'.dsq-tone-on{color:var(--dsw-alias-state-success-primary,#22c55e)}',
			'.dsq-tone-off{color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-tone-warn{color:var(--dsw-alias-state-warn-primary,#f59e0b)}',
			'.dsq-tone-err{color:var(--dsw-alias-state-error-primary,#ef4444)}',
			'.dsq-pill.dsq-tone-on{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 34%,transparent)}',
			'.dsq-pill.dsq-tone-warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 34%,transparent)}',
			'.dsq-pill.dsq-tone-err{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 34%,transparent)}',
			'.dsq-dot-live{animation:dsq-pulse 2s ease-in-out infinite}',
			'@keyframes dsq-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
			// metric grid
			'.dsq-grid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 18px;align-items:baseline}',
			'.dsq-k{font-size:12.5px;color:var(--dsw-alias-label-secondary,#b4b4b4);white-space:nowrap}',
			'.dsq-v{min-width:0;overflow-wrap:anywhere;font-size:12.5px}',
			'.dsq-v code{font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11.5px;color:var(--dsw-alias-label-secondary,#b4b4b4)}',
			'.dsq-v-dim{color:var(--dsw-alias-label-tertiary,#999)}',
			// hero balance
			'.dsq-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap}',
			'.dsq-hero-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-hero-num{margin-top:2px;font-size:30px;font-weight:650;line-height:1.1;letter-spacing:.2px;font-variant-numeric:tabular-nums}',
			'.dsq-hero-num-sm{font-size:15px;font-weight:600}',
			'.dsq-hero-unit{margin-left:4px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-wallets{display:flex;flex-wrap:wrap;gap:6px}',
			'.dsq-wallet{padding:1px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#36373b);background:var(--dsw-alias-bg-layer-2,#24262c);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary,#b4b4b4)}',
			// buttons
			'.dsq-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
			'.dsq-btn{appearance:none;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:8px;padding:5px 14px;font-size:13px;line-height:1.5;transition:background .16s,border-color .16s,color .16s,opacity .16s}',
			'.dsq-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}',
			'.dsq-btn:disabled{opacity:.4;cursor:default}',
			'.dsq-btn-primary{background:var(--dsw-alias-label-primary,#e6e6e6);border-color:var(--dsw-alias-label-primary,#e6e6e6);color:var(--dsw-alias-bg-layer-3,#202126);font-weight:600}',
			'.dsq-btn-primary:hover:not(:disabled){opacity:.88}',
			'.dsq-btn-outline{border-color:var(--dsw-alias-border-l2,#36373b);color:var(--dsw-alias-label-secondary,#b4b4b4);background:transparent;font-weight:500}',
			'.dsq-btn-outline:hover:not(:disabled){color:var(--dsw-alias-label-primary,#e6e6e6);border-color:var(--dsw-alias-label-dimmed,#8a8a8a);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.04))}',
			'.dsq-btn-danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 45%,transparent);color:var(--dsw-alias-state-error-primary,#ef4444);background:transparent;font-weight:500}',
			'.dsq-btn-danger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 10%,transparent)}',
			// notes
			'.dsq-note{display:flex;gap:8px;padding:9px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#36373b);background:var(--dsw-alias-bg-layer-2,#24262c);font-size:12.5px;line-height:1.5}',
			'.dsq-note-ok{color:var(--dsw-alias-state-success-primary,#22c55e);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 30%,transparent)}',
			'.dsq-note-err{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 30%,transparent)}',
			'.dsq-note-warn{color:var(--dsw-alias-state-warn-primary,#f59e0b);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 30%,transparent)}',
			// login waiting block
			'.dsq-wait{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:10px;border:1px dashed var(--dsw-alias-border-l2,#36373b);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#5686fe) 5%,var(--dsw-alias-bg-layer-2,#24262c))}',
			'.dsq-wait-head{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600}',
			'.dsq-spinner{width:13px;height:13px;flex:none;border-radius:50%;border:2px solid color-mix(in srgb,var(--dsw-alias-label-primary,#e6e6e6) 22%,transparent);border-top-color:var(--dsw-alias-label-primary,#e6e6e6);animation:dsq-spin .8s linear infinite}',
			'@keyframes dsq-spin{to{transform:rotate(360deg)}}',
			'.dsq-link{color:var(--dsw-alias-link,var(--dsw-alias-brand-primary,#5686fe));text-decoration:none;overflow-wrap:anywhere;font-size:12px}',
			'.dsq-link:hover{text-decoration:underline}',
			// model chips
			'.dsq-chips{display:flex;flex-wrap:wrap;gap:6px}',
			'.dsq-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,#36373b);background:var(--dsw-alias-bg-layer-2,#24262c);font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,#b4b4b4)}',
			// model rows with a real switch
			'.dsq-models{display:flex;flex-direction:column;gap:0;border:1px solid var(--dsw-alias-border-l2,#36373b);border-radius:10px;overflow:hidden}',
			'.dsq-model{display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-2,#24262c);border-top:1px solid var(--dsw-alias-border-l2,#36373b)}',
			'.dsq-model:first-child{border-top:0}',
			'.dsq-model-head{display:flex;align-items:center;gap:10px;padding:9px 12px}',
			'.dsq-model-name{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:18px;overflow-wrap:anywhere}',
			'.dsq-model-id{font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary,#999);white-space:nowrap}',
			'.dsq-model-off .dsq-model-name{color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-model-off .dsq-model-body{display:none}',
			// per-model capability row: fixed columns so every row lines up, and the
			// optional reset button gets its own reserved column instead of pushing
			// the next field sideways.
			'.dsq-model-body{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 14px;padding:0 12px 12px;align-items:start}',
			'.dsq-field{display:flex;flex-direction:column;gap:4px;min-width:0}',
			'.dsq-field-label{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,#999);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
			'.dsq-field-row{display:flex;align-items:center;gap:6px;min-width:0;min-height:24px}',
			'.dsq-select{appearance:none;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary,#e6e6e6);background:var(--dsw-alias-bg-layer-3,#202126);border:1px solid var(--dsw-alias-border-l2,#36373b);border-radius:6px;padding:2px 22px 2px 8px;cursor:pointer;min-width:0;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 12px) 50%,calc(100% - 8px) 50%;background-size:4px 4px,4px 4px;background-repeat:no-repeat}',
			'.dsq-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}',
			'.dsq-select:disabled{opacity:.5;cursor:default}',
			// compact form controls
			'.dsq-input{font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary,#e6e6e6);background:var(--dsw-alias-bg-layer-3,#202126);border:1px solid var(--dsw-alias-border-l2,#36373b);border-radius:6px;padding:3px 8px;width:92px;box-sizing:border-box}',
			'.dsq-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}',
			'.dsq-input:disabled{opacity:.5;cursor:default}',
			'.dsq-unit{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-compact-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;align-items:start}',
			'.dsq-compact-grid .dsq-field-row{flex-wrap:wrap}',
			'.dsq-switch-line{display:flex;align-items:center;gap:8px;min-height:24px}',
			'@media (max-width:560px){.dsq-compact-grid{grid-template-columns:minmax(0,1fr)}}',
			'.dsq-over{color:var(--dsw-alias-state-warn-primary,#f59e0b)}',
			'.dsq-reset{appearance:none;font:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#999);background:transparent;border:0;padding:0 2px;cursor:pointer;text-decoration:underline;white-space:nowrap;flex:none}',
			'.dsq-reset:hover{color:var(--dsw-alias-label-primary,#e6e6e6)}',
			'.dsq-reset:disabled{opacity:.4;cursor:default;text-decoration:none}',
			'.dsq-sw-label{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,#b4b4b4);white-space:nowrap}',
			'@media (max-width:520px){.dsq-model-body{grid-template-columns:repeat(2,minmax(0,1fr))}}',
			// verdict badge on a model row
			'.dsq-verdict{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#36373b);font-size:11px;line-height:16px;white-space:nowrap}',
			'.dsq-verdict-available{color:var(--dsw-alias-state-success-primary,#22c55e);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 34%,transparent)}',
			'.dsq-verdict-unsupported{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 34%,transparent)}',
			'.dsq-verdict-empty,.dsq-verdict-timeout,.dsq-verdict-network,.dsq-verdict-rate_limited{color:var(--dsw-alias-state-warn-primary,#f59e0b);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 34%,transparent)}',
			'.dsq-verdict-auth,.dsq-verdict-quota{color:var(--dsw-alias-state-error-primary,#ef4444);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 34%,transparent)}',
			'.dsq-verdict-testing{color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-testbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 12px;border-radius:8px;border:1px dashed var(--dsw-alias-border-l2,#36373b);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#5686fe) 4%,transparent)}',
			'.dsq-testbar-copy{flex:1 1 200px;min-width:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-model-foot{display:flex;align-items:center;gap:8px;padding:0 12px 10px;flex-wrap:wrap;margin-top:-4px}',
			'.dsq-btn-sm{padding:1px 10px;font-size:11.5px;line-height:18px;border-radius:6px}',
			'.dsq-verdict-detail{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto}',
			// switch: a real checkbox with a painted track, the pattern the other
			// connectors use, so keyboard and screen-reader behaviour comes free.
			'.dsq-sw{position:relative;display:inline-block;width:36px;height:20px;flex:none;cursor:pointer}',
			'.dsq-sw input{position:absolute;opacity:0;width:0;height:0}',
			'.dsq-sw-track{position:absolute;inset:0;border-radius:999px;background:var(--dsw-alias-border-l2,#3a3d45);transition:background .18s}',
			'.dsq-sw-track::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-layer-3,#fff);transition:transform .18s;box-shadow:0 1px 3px rgba(0,0,0,.3)}',
			'.dsq-sw input:checked+.dsq-sw-track{background:var(--dsw-alias-state-success-primary,#22c55e)}',
			'.dsq-sw input:checked+.dsq-sw-track::after{transform:translateX(16px)}',
			'.dsq-sw input:focus-visible+.dsq-sw-track{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:2px}',
			'.dsq-sw input:disabled+.dsq-sw-track{opacity:.4;cursor:default}',
			'.dsq-chip-eye{opacity:.65;font-size:10px}',
			'.dsq-empty{margin:0;padding:2px 0;font-size:12.5px;color:var(--dsw-alias-label-tertiary,#999)}',
			'.dsq-foot{font-size:12px;color:var(--dsw-alias-label-tertiary,#999)}',
			'@media (prefers-reduced-motion:reduce){.dsq-btn{transition:none}.dsq-dot-live,.dsq-spinner{animation:none}}',
		].join('\n');

		/** Inject the stylesheet once per page, tagged so it is never doubled. */
		function injectCss() {
			if (typeof document === 'undefined') return;
			var id = 'dsh-qwenwork-guard/client.css';
			if (document.querySelector('style[data-plugin-css="' + id + '"]')) return;
			var tag = document.createElement('style');
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = id;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		/** One fetch against this plugin's routes; always resolves, never throws. */
		function call(path, options) {
			var init = Object.assign({ credentials: "same-origin", headers: { accept: "application/json" } }, options || {});
			return fetch(BASE + path, init)
				.then(function (response) {
					return response.text().then(function (text) {
						var payload;
						try {
							payload = text === "" ? {} : JSON.parse(text);
						} catch (error) {
							payload = { error: "响应不是 JSON（HTTP " + response.status + "）" };
						}
						if (!response.ok && payload.error === undefined) {
							payload.error = "HTTP " + response.status;
						}
						return payload;
					});
				})
				.catch(function (error) {
					return { error: error && error.message ? error.message : String(error) };
				});
		}

		function post(path) {
			return call(path, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: "{}" });
		}

		/** Mask an account for display: keep the local part's first two chars. */
		function maskAccount(value) {
			var text = String(value || "");
			var at = text.indexOf("@");
			if (at <= 2) return text;
			return text.slice(0, 2) + "***" + text.slice(at);
		}

		function when(iso) {
			if (typeof iso !== "string" || iso === "") return undefined;
			var date = new Date(iso);
			if (isNaN(date.getTime())) return undefined;
			return date.toLocaleString("zh-CN", { hour12: false });
		}

		function remaining(ms) {
			if (typeof ms !== "number" || !isFinite(ms)) return undefined;
			if (ms <= 0) return "已过期";
			var days = Math.floor(ms / 86400000);
			if (days >= 1) return days + " 天";
			var hours = Math.floor(ms / 3600000);
			if (hours >= 1) return hours + " 小时";
			return Math.max(1, Math.floor(ms / 60000)) + " 分钟";
		}

		/** A token count as the picker spells it: 1M, 500K, 200K. */
		function formatTokens(value) {
			var n = Number(value);
			if (!isFinite(n) || n <= 0) return String(value);
			if (n >= 1000000) {
				var millions = n / 1000000;
				return (Number.isInteger(millions) ? millions : millions.toFixed(1)) + "M";
			}
			if (n >= 1000) {
				var thousands = n / 1000;
				return (Number.isInteger(thousands) ? thousands : thousands.toFixed(0)) + "K";
			}
			return String(n);
		}

		function stateOf(status) {
			if (status === undefined) return { tone: "off", text: t("checking"), live: false };
			if (status.error !== undefined && status.loggedIn !== true) return { tone: "err", text: t("unavailable"), live: false };
			if (status.loggedIn !== true) return { tone: "off", text: t("signedOut"), live: false };
			if (status.expired === true) return { tone: "err", text: t("expired"), live: false };
			if (typeof status.expiresInMs === "number" && status.expiresInMs < 15 * 60000) return { tone: "warn", text: t("expiringSoon"), live: false };
			return { tone: "on", text: t("signedIn"), live: true };
		}

		/**
		 * Split a balance display like "剩余 1,234.5 积分" into the number, the text
		 * before it, and the unit after it, so the panel can set the number large
		 * and keep the words small. A display with no number at all stays whole.
		 */
		function splitBalance(text) {
			var value = String(text || "");
			var match = value.match(/^([^\d-]*?)(-?[\d,]+(?:\.\d+)?)([\s\S]*)$/);
			if (match === null) return { lead: "", num: value, suffix: "" };
			return { lead: match[1], num: match[2], suffix: match[3].trim() };
		}

		/** The dot + word pill. Colour is never the only signal — the word is always there. */
		function StatusPill(props) {
			var state = props.state;
			return h("span", { className: "dsq-pill dsq-tone-" + state.tone },
				h("span", { className: "dsq-dot" + (state.live ? " dsq-dot-live" : "") }),
				h("span", null, state.text));
		}

		function Card(props) {
			return h("section", { className: "dsq-card" },
				h("div", { className: "dsq-card-head" }, props.head),
				props.body === undefined ? null : h("div", { className: "dsq-card-body" }, props.body));
		}

		function formatCount(value) {
			var n = Number(value);
			if (!isFinite(n)) return String(value);
			return Math.round(n).toLocaleString("zh-CN");
		}

		function percentText(ratio) {
			var n = Number(ratio) * 100;
			if (!isFinite(n)) return "0";
			return String(Math.round(n * 100) / 100);
		}

		/**
		 * Client-side estimate of DSH's pressure trigger, shown while the user
		 * edits the threshold. It mirrors the documented default headroom but
		 * never drives DSH; the host remains the source of truth.
		 */
		function estimateThresholdRange(models, thresholdRatio) {
			if (!isFinite(thresholdRatio) || thresholdRatio <= 0) return undefined;
			var values = [];
			for (var i = 0; i < models.length; i++) {
				var model = models[i];
				if (model.enabled === false) continue;
				var windowSize = Number(model.contextWindow);
				if (!isFinite(windowSize) || windowSize <= 0) continue;
				values.push(Math.max(0, Math.floor(Math.min(windowSize * thresholdRatio, windowSize - 32768))));
			}
			if (values.length === 0) return undefined;
			return { min: Math.min.apply(null, values), max: Math.max.apply(null, values) };
		}

		function tokenRangeText(range) {
			if (range === undefined) return "";
			if (range.min === range.max) return formatCount(range.min);
			return formatCount(range.min) + " – " + formatCount(range.max);
		}

		function compactionStateOf(compaction) {
			if (compaction === undefined) return { tone: "off", text: t("checking"), live: false };
			if (compaction.error) return { tone: "err", text: t("compactNotApplied"), live: false };
			if (compaction.enabled !== true) return { tone: "off", text: t("compactOff"), live: false };
			if (compaction.applied === true) return { tone: "on", text: t("compactSaved"), live: true };
			if (typeof compaction.reason === "string" && compaction.reason.indexOf("尚未运行") >= 0) {
				return { tone: "warn", text: t("compactPending"), live: false };
			}
			return { tone: "err", text: t("compactNotApplied"), live: false };
		}

		/**
		 * Optional auto-compaction card.
		 *
		 * Everything is local until "应用设置": one explicit POST either applies
		 * the qwenwork model policies or revokes what this plugin previously
		 * wrote. The host answers with the resulting state; a missing host
		 * service becomes a visible "未生效" reason rather than a silent success.
		 */
		function CompactionCard(props) {
			var status = props.status;
			var compaction = status && status.compaction;
			var busyState = React.useState(false);
			var busy = busyState[0];
			var setBusy = busyState[1];
			var enabledState = React.useState(false);
			var enabled = enabledState[0];
			var setEnabled = enabledState[1];
			var thresholdState = React.useState("16");
			var threshold = thresholdState[0];
			var setThreshold = thresholdState[1];
			var retainState = React.useState("3");
			var retain = retainState[0];
			var setRetain = retainState[1];
			var summaryState = React.useState("");
			var summary = summaryState[0];
			var setSummary = summaryState[1];
			var noteState = React.useState(undefined);
			var note = noteState[0];
			var setNote = noteState[1];
			var syncRef = React.useRef(null);

			var signature = compaction === undefined
				? ""
				: [compaction.enabled, compaction.thresholdRatio, compaction.retainRatio, compaction.summaryModel].join("|");
			React.useEffect(function () {
				if (compaction === undefined) return;
				if (syncRef.current === signature) return;
				syncRef.current = signature;
				setEnabled(compaction.enabled === true);
				setThreshold(percentText(compaction.thresholdRatio));
				setRetain(percentText(compaction.retainRatio));
				setSummary(typeof compaction.summaryModel === "string" ? compaction.summaryModel : "");
			}, [signature]);

			var models = Array.isArray(status && status.models) ? status.models : [];
			var enabledModels = models.filter(function (model) { return model.enabled !== false; });
			var thresholdNumber = Number(threshold);
			var retainNumber = Number(retain);
			var range = estimateThresholdRange(enabledModels, thresholdNumber / 100);
			var summaryChoices = [h("option", { key: "", value: "" }, t("compactFollowModel"))];
			enabledModels.forEach(function (model) {
				summaryChoices.push(h("option", { key: model.id, value: model.id }, model.name || model.id));
			});
			if (summary !== "" && !enabledModels.some(function (model) { return model.id === summary; })) {
				var savedSummary = models.filter(function (model) { return model.id === summary; })[0];
				summaryChoices.push(h("option", { key: "saved-" + summary, value: summary },
					(savedSummary && savedSummary.name ? savedSummary.name : summary) + " " + t("compactSummaryMissing")));
			}

			function applyCompaction() {
				setNote(undefined);
				if (!isFinite(thresholdNumber) || thresholdNumber < 1 || thresholdNumber > 90) {
					setNote({ tone: "err", text: t("compactInvalidThreshold") });
					return;
				}
				if (!isFinite(retainNumber) || retainNumber < 0 || retainNumber > 50 || retainNumber >= thresholdNumber) {
					setNote({ tone: "err", text: t("compactInvalidRetain") });
					return;
				}
				if (enabled && enabledModels.length === 0) {
					setNote({ tone: "err", text: t("compactNoModels") });
					return;
				}
				setBusy(true);
				call("/compaction", {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify({
						enabled: enabled,
						thresholdRatio: thresholdNumber / 100,
						retainRatio: retainNumber / 100,
						summaryModel: summary,
					}),
				}).then(function (payload) {
					setBusy(false);
					if (payload.error !== undefined) {
						setNote({ tone: "err", text: t("compactFailed", { msg: String(payload.error) }) });
						props.onRefresh();
						return;
					}
					setNote({
						tone: payload.needsRestart === true || payload.notice ? "warn" : "ok",
						text: payload.notice ? String(payload.notice) : (enabled ? t("compactApplied") : t("compactDisabled")),
					});
					props.onRefresh();
				});
			}

			var body = [];
			body.push(h("p", { key: "desc", className: "dsq-foot" }, t("compactDesc")));
			if (status === undefined) {
				body.push(h("p", { key: "checking", className: "dsq-empty" }, t("checking")));
				return h(Card, {
					key: "compaction",
					head: [h("h3", { key: "t", className: "dsq-card-title" }, t("sectionCompaction")),
						h(StatusPill, { key: "p", state: compactionStateOf(compaction) })],
					body: body,
				});
			}
			if (compaction === undefined) {
				body.push(h("div", { key: "unavailable", className: "dsq-note dsq-note-err" },
					t("compactUnavailable") + (status.error ? "：" + String(status.error) : "")));
				return h(Card, {
					key: "compaction",
					head: [h("h3", { key: "t", className: "dsq-card-title" }, t("sectionCompaction")),
						h(StatusPill, { key: "p", state: compactionStateOf(compaction) })],
					body: body,
				});
			}

			body.push(h("div", { key: "controls", className: "dsq-compact-grid" },
				h("div", { key: "enabled", className: "dsq-field" },
					h("label", { className: "dsq-field-label", htmlFor: "dsq-compaction-enabled" }, t("compactSwitch")),
					h("div", { className: "dsq-field-row dsq-switch-line" },
						h("label", { className: "dsq-sw", title: t("compactSwitch") },
							h("input", {
								id: "dsq-compaction-enabled",
								type: "checkbox",
								checked: enabled,
								disabled: busy,
								"aria-label": t("compactSwitch"),
								onChange: function (event) { setNote(undefined); setEnabled(event.target.checked); },
							}),
							h("span", { className: "dsq-sw-track" })),
						h("span", { className: "dsq-sw-label" }, enabled ? t("compactOn") : t("compactOff")))),
				h("div", { key: "threshold", className: "dsq-field" },
					h("label", { className: "dsq-field-label", htmlFor: "dsq-compaction-threshold" }, t("compactThreshold")),
					h("div", { className: "dsq-field-row" },
						h("input", {
							id: "dsq-compaction-threshold",
							type: "number",
							className: "dsq-input",
							min: "1",
							max: "90",
							step: "0.5",
							value: threshold,
							disabled: busy,
							onChange: function (event) { setNote(undefined); setThreshold(event.target.value); },
						}),
						h("span", { className: "dsq-unit" }, "%"))),
				h("div", { key: "retain", className: "dsq-field" },
					h("label", { className: "dsq-field-label", htmlFor: "dsq-compaction-retain" }, t("compactRetain")),
					h("div", { className: "dsq-field-row" },
						h("input", {
							id: "dsq-compaction-retain",
							type: "number",
							className: "dsq-input",
							min: "0",
							max: "50",
							step: "0.5",
							value: retain,
							disabled: busy,
							onChange: function (event) { setNote(undefined); setRetain(event.target.value); },
						}),
						h("span", { className: "dsq-unit" }, "%"))),
				h("div", { key: "summary", className: "dsq-field" },
					h("label", { className: "dsq-field-label", htmlFor: "dsq-compaction-summary" }, t("compactSummary")),
					h("div", { className: "dsq-field-row" },
						h("select", {
							id: "dsq-compaction-summary",
							className: "dsq-select",
							value: summary,
							disabled: busy,
							onChange: function (event) { setNote(undefined); setSummary(event.target.value); },
						}, summaryChoices)))));

			body.push(h("p", { key: "estimate", className: "dsq-foot" },
				range === undefined
					? t("compactEstimateNone")
					: t("compactEstimate", { range: tokenRangeText(range) }) + " · " + t("compactEstimateNote")));
			body.push(h("div", { key: "notes", className: "dsq-grid" },
				h("div", { key: "k-scope", className: "dsq-k" }, "写入范围"),
				h("div", { key: "v-scope", className: "dsq-v" }, t("compactScopeNote")),
				h("div", { key: "k-providers", className: "dsq-k" }, "其他模型"),
				h("div", { key: "v-providers", className: "dsq-v" }, t("compactOtherProviders")),
				h("div", { key: "k-enable", className: "dsq-k" }, "开关行为"),
				h("div", { key: "v-enable", className: "dsq-v" }, t("compactEnableNote")),
				h("div", { key: "k-summary", className: "dsq-k" }, "摘要模型"),
				h("div", { key: "v-summary", className: "dsq-v" }, t("compactSummaryNote"))));

			body.push(h("div", { key: "actions", className: "dsq-row" },
				h("button", {
					type: "button",
					className: "dsq-btn dsq-btn-primary",
					disabled: busy || compaction.canApply === false,
					onClick: applyCompaction,
				}, busy ? t("compactApplying") : t("compactApply")),
				h("span", { className: "dsq-foot" }, t("compactHint") + " " + t("compactManualNote"))));

			var seen = {};
			function pushNote(list, key, tone, text) {
				var value = text === undefined || text === null ? "" : String(text);
				if (value === "" || seen[value]) return;
				seen[value] = true;
				list.push(h("div", {
					key: key,
					className: "dsq-note " + (tone === "err" ? "dsq-note-err" : tone === "warn" ? "dsq-note-warn" : "dsq-note-ok"),
					role: "status",
					"aria-live": "polite",
				}, value));
			}
			var notes = [];
			if (compaction.error) pushNote(notes, "error", "err", compaction.error);
			if (compaction.reason && compaction.reason !== compaction.error) pushNote(notes, "reason", "err", compaction.reason);
			if (compaction.summaryWarning && compaction.summaryWarning !== compaction.reason && compaction.summaryWarning !== compaction.notice) {
				pushNote(notes, "summary", "warn", compaction.summaryWarning);
			}
			if (compaction.notice && compaction.notice !== compaction.reason) pushNote(notes, "notice", "warn", compaction.notice);
			if (note) pushNote(notes, "local", note.tone, note.text);
			for (var i = 0; i < notes.length; i++) body.push(notes[i]);

			return h(Card, {
				key: "compaction",
				head: [h("h3", { key: "t", className: "dsq-card-title" }, t("sectionCompaction")),
					h(StatusPill, { key: "p", state: compactionStateOf(compaction) })],
				body: body,
			});
		}

		/**
		 * Diagnostics card: account-independent facts plus the opt-in ledger
		 * switch. Toggling telemetry reloads this plugin, so the handler waits
		 * for the new instance's /status before reporting success.
		 */
		function DiagnosticsCard(props) {
			var status = props.status;
			var telemetry = status && status.telemetry;
			var enabledState = React.useState(false);
			var enabled = enabledState[0];
			var setEnabled = enabledState[1];
			var busyState = React.useState(false);
			var busy = busyState[0];
			var setBusy = busyState[1];
			var noteState = React.useState(undefined);
			var note = noteState[0];
			var setNote = noteState[1];
			var syncRef = React.useRef(null);
			var telemetryKey = telemetry === undefined ? "" : String(telemetry.enabled === true);

			React.useEffect(function () {
				if (telemetry === undefined) return;
				if (syncRef.current === telemetryKey) return;
				syncRef.current = telemetryKey;
				setEnabled(telemetry.enabled === true);
			}, [telemetryKey]);

			function toggleTelemetry(event) {
				var next = event.target.checked;
				if (busy || telemetry === undefined || telemetry.canEdit !== true) return;
				setEnabled(next);
				setBusy(true);
				setNote(undefined);
				call("/telemetry", {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify({ enabled: next }),
				}).then(function (payload) {
					var attempts = 0;
					function settle() {
						call("/status").then(function (fresh) {
							var current = fresh && fresh.telemetry;
							var actual = current !== undefined && current.enabled === true;
							if (current !== undefined && actual === next) {
								setBusy(false);
								setEnabled(next);
								setNote({ tone: "ok", text: next ? t("diagSavedOn") : t("diagSavedOff") });
								props.onRefresh();
								return;
							}
							// During the config reload the route can briefly be absent.
							var reloading = payload.error !== undefined && fresh && fresh.error !== undefined;
							if (payload.error !== undefined && !reloading && (!fresh || fresh.error === undefined)) {
								setBusy(false);
								setEnabled(actual);
								setNote({ tone: "err", text: t("diagFailed", { msg: String(payload.error) }) });
								props.onRefresh();
								return;
							}
							attempts += 1;
							if (attempts < 20) {
								window.setTimeout(settle, 400);
								return;
							}
							setBusy(false);
							setEnabled(actual);
							setNote({
								tone: "err",
								text: payload.error !== undefined
									? t("diagFailed", { msg: String(payload.error) })
									: t("compactNeedRefresh"),
							});
							props.onRefresh();
						});
					}
					settle();
				});
			}

			var rows = [];
			if (status && status.store) {
				rows.push(h("div", { key: "k-store", className: "dsq-k" }, t("store")));
				rows.push(h("div", { key: "v-store", className: "dsq-v" }, h("code", null, String(status.store))));
			}
			if (status && status.runtime) {
				rows.push(h("div", { key: "k-rt", className: "dsq-k" }, t("runtime")));
				rows.push(h("div", { key: "v-rt", className: "dsq-v" + (status.runtime.available === true ? "" : " dsq-v-dim") },
					status.runtime.available === true
						? t("runtimeOk", { version: status.runtime.version, release: status.runtime.releaseVersion })
						: t("runtimeMissing") + (status.runtime.error ? "：" + String(status.runtime.error) : "")));
			}
			if (telemetry !== undefined && telemetry.file) {
				rows.push(h("div", { key: "k-ledger", className: "dsq-k" }, t("diagFile")));
				rows.push(h("div", { key: "v-ledger", className: "dsq-v" }, h("code", null, String(telemetry.file))));
			}

			var body = [];
			if (status === undefined) {
				body.push(h("p", { key: "checking", className: "dsq-empty" }, t("checking")));
			} else {
				if (rows.length > 0) body.push(h("div", { key: "grid", className: "dsq-grid" }, rows));
				if (telemetry === undefined) {
					body.push(h("div", { key: "unavailable", className: "dsq-note dsq-note-warn" }, t("diagUnavailable")));
				} else {
					body.push(h("div", { key: "switch", className: "dsq-field" },
						h("label", { className: "dsq-field-label", htmlFor: "dsq-diag-enabled" }, t("diagSwitch")),
						h("div", { className: "dsq-field-row dsq-switch-line" },
							h("label", { className: "dsq-sw", title: t("diagSwitch") },
								h("input", {
									id: "dsq-diag-enabled",
									type: "checkbox",
									checked: enabled,
									disabled: busy || telemetry.canEdit !== true,
									"aria-label": t("diagSwitch"),
									onChange: toggleTelemetry,
								}),
								h("span", { className: "dsq-sw-track" })),
							h("span", { className: "dsq-sw-label" },
								busy ? t("diagPending") : enabled ? t("diagSwitchOn") : t("diagSwitchOff")))));
					if (telemetry.canEdit !== true) {
						body.push(h("div", { key: "cannot-edit", className: "dsq-note dsq-note-warn" }, t("diagCanEditOff")));
					}
					if (note) {
						body.push(h("div", {
							key: "note",
							className: "dsq-note " + (note.tone === "err" ? "dsq-note-err" : note.tone === "warn" ? "dsq-note-warn" : "dsq-note-ok"),
							role: "status",
							"aria-live": "polite",
						}, note.text));
					}
				}
				body.push(h("p", { key: "ledger-note", className: "dsq-foot" }, t("diagNote")));
			}
			var pill = telemetry === undefined
				? { tone: "off", text: t("checking"), live: false }
				: { tone: enabled ? "on" : "off", text: enabled ? t("diagSwitchOn") : t("diagSwitchOff"), live: false };
			return h(Card, {
				key: "diagnostics",
				head: [h("h3", { key: "t", className: "dsq-card-title" }, t("sectionDiagnostics")),
					h(StatusPill, { key: "p", state: pill })],
				body: body,
			});
		}

		function QwenWorkSection() {
			var statusState = React.useState(undefined);
			var status = statusState[0];
			var setStatus = statusState[1];
			var busyState = React.useState(false);
			var busy = busyState[0];
			var setBusy = busyState[1];
			var noteState = React.useState(undefined);
			var note = noteState[0];
			var setNote = noteState[1];
			var confirmingState = React.useState(false);
			var confirming = confirmingState[0];
			var setConfirming = confirmingState[1];
			var modelsNoteState = React.useState(undefined);
			var modelsNote = modelsNoteState[0];
			var setModelsNote = modelsNoteState[1];
			var loginState = React.useState(undefined);
			var login = loginState[0];
			var setLogin = loginState[1];
			// Probe state: per-model verdicts by id, and whether a run is in flight.
			var verdictsState = React.useState({});
			var verdicts = verdictsState[0];
			var setVerdicts = verdictsState[1];
			var testingState = React.useState(undefined);
			var testing = testingState[0];
			var setTesting = testingState[1];
			var testNoteState = React.useState(undefined);
			var testNote = testNoteState[0];
			var setTestNote = testNoteState[1];
			var confirmingTestState = React.useState(undefined);
			var confirmingTest = confirmingTestState[0];
			var setConfirmingTest = confirmingTestState[1];

			/** Read /status; `credits` also asks the Host for the credit balance. */
			function load(withCredits) {
				var target = BASE + "/status" + (withCredits === true ? "?credits=1" : "");
				fetch(target, { credentials: "same-origin", headers: { accept: "application/json" } })
					.then(function (response) {
						return response.json().catch(function () { return { error: "HTTP " + response.status }; });
					})
					.then(function (payload) { setStatus(payload); })
					.catch(function (error) {
						setStatus({ error: error && error.message ? error.message : String(error) });
					});
			}

			React.useEffect(function () { load(false); }, []);

			/** Start one browser authorization, then poll until it lands. */
			function startLogin() {
				setBusy(true);
				setNote(undefined);
				post("/login").then(function (payload) {
					setBusy(false);
					if (payload.error !== undefined) {
						setNote({ tone: "err", text: String(payload.error) });
						return;
					}
					setLogin({ url: payload.url, instructions: payload.instructions });
					if (typeof payload.url === "string" && payload.url !== "") {
						try { window.open(payload.url, "_blank", "noopener,noreferrer"); } catch (error) { /* the link is shown too */ }
					}
				});
			}

			function cancelLogin() {
				post("/cancel").then(function () {
					setLogin(undefined);
					load(false);
				});
			}

			function logout() {
				post("/logout").then(function (payload) {
					setConfirming(false);
					setLogin(undefined);
					if (payload.error !== undefined) {
						setNote({ tone: "err", text: t("logoutFailed", { msg: String(payload.error) }) });
						return;
					}
					setNote(undefined);
					load(false);
				});
			}

			function refreshModels() {
				setBusy(true);
				setModelsNote(undefined);
				post("/models").then(function (payload) {
					setBusy(false);
					if (payload.error !== undefined) {
						setModelsNote({ tone: "err", text: t("modelsFailed", { msg: String(payload.error) }) });
						return;
					}
					setModelsNote({ tone: "ok", text: t("modelsRefreshedAt", { time: when(new Date().toISOString()) }) });
					load(false);
				});
			}

			/**
			 * Test the connection: read-only, so no confirmation and no credits.
			 *
			 * The Host asks the gateway's account endpoint, which proves the
			 * credential, the network and the account state without generating
			 * anything.
			 */
			function testAccount() {
				setConfirmingTest(undefined);
				setTesting("account");
				setTestNote(undefined);
				post("/test-account").then(function (payload) {
					setTesting(undefined);
					if (payload.error !== undefined) {
						setTestNote({ tone: "err", text: t("testAccountFail", { detail: String(payload.error) }) });
						return;
					}
					if (payload.ok === true) {
						var who = payload.account && (payload.account.email || payload.account.name);
						setTestNote({
							tone: "ok",
							text: who
								? t("testAccountOkAccount", { account: maskAccount(who), ms: payload.ms })
								: t("testAccountOk", { ms: payload.ms }),
						});
						return;
					}
					setTestNote({ tone: "err", text: t("testAccountFail", { detail: payload.detail || t("verdict_" + payload.verdict) }) });
				});
			}

			/**
			 * Test every enabled model, or one when `only` is given.
			 *
			 * The Host probes sequentially and answers once at the end, so this
			 * marks the rows as testing while it runs and paints the verdicts after.
			 */
			function testModels(only) {
				setConfirmingTest(undefined);
				setTesting(only === undefined ? "all" : only);
				setTestNote(undefined);
				var marks = {};
				if (only === undefined) {
					for (var i = 0; i < models.length; i++) {
						if (models[i].enabled !== false) marks[models[i].id] = { verdict: "testing" };
					}
				} else {
					marks[only] = { verdict: "testing" };
				}
				setVerdicts(function (previous) { return Object.assign({}, previous, marks); });
				call("/test-model", {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify(only === undefined ? {} : { id: only }),
				}).then(function (payload) {
					setTesting(undefined);
					if (payload.error !== undefined) {
						setTestNote({ tone: "err", text: t("modelsFailed", { msg: String(payload.error) }) });
						return;
					}
					var next = {};
					var results = Array.isArray(payload.results) ? payload.results : [];
					for (var j = 0; j < results.length; j++) {
						next[results[j].id] = results[j];
					}
					setVerdicts(function (previous) { return Object.assign({}, previous, next); });
					var summary = payload.summary || {};
					var bad = typeof summary.failed === "number" ? summary.failed : 0;
					setTestNote({
						tone: bad === 0 ? "ok" : "err",
						text: bad === 0
							? t("testSummary", { ok: summary.available, total: summary.total })
							: t("testSummaryFail", { ok: summary.available, total: summary.total, bad: bad }),
					});
				});
			}

			/**
			 * Change one model: its switch, or one of its three capabilities.
			 *
			 * The Host owns the write and answers with the whole list, so the panel
			 * repaints from its truth instead of from an optimistic guess. A `null`
			 * field means "follow the catalog again". A failed write leaves the
			 * previous state in place and says why.
			 */
			function patchModel(model, patch) {
				setModelsNote(undefined);
				call("/model", {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify(Object.assign({ id: model.id }, patch)),
				}).then(function (payload) {
					if (payload.error !== undefined) {
						setModelsNote({ tone: "err", text: t("modelToggleFailed", { msg: String(payload.error) }) });
						return;
					}
					setStatus(function (previous) {
						if (previous === undefined) return previous;
						return Object.assign({}, previous, { models: payload.models });
					});
				});
			}

			// Poll while an authorization is pending. The Host owns the poll loop;
			// this only asks whether it landed, once a second.
			React.useEffect(function () {
				if (login === undefined) return undefined;
				var stopped = false;
				var timer = window.setInterval(function () {
					call("/login").then(function (payload) {
						if (stopped) return;
						if (payload.loggingIn === true) return;
						window.clearInterval(timer);
						if (payload.done === true || payload.loggedIn === true) {
							setLogin(undefined);
							setNote({ tone: "ok", text: t("loginDone") });
							load(false);
							return;
						}
						setLogin(undefined);
						setNote({ tone: "err", text: t("loginFailed", { msg: String(payload.error || "未完成") }) });
					});
				}, 1000);
				return function () { stopped = true; window.clearInterval(timer); };
			}, [login === undefined ? "" : login.url]);

			var state = stateOf(status);
			var signedIn = status !== undefined && status.loggedIn === true;
			var models = Array.isArray(status && status.models) ? status.models : [];
			var cards = [];

			// ---- account card -------------------------------------------------
			var accountBody = [];
			if (signedIn) {
				var rows = [];
				if (status.account) {
					rows.push(h("div", { key: "k-account", className: "dsq-k" }, t("account")));
					rows.push(h("div", { key: "v-account", className: "dsq-v" }, maskAccount(status.account)));
				}
				if (status.plan) {
					rows.push(h("div", { key: "k-plan", className: "dsq-k" }, t("plan")));
					rows.push(h("div", { key: "v-plan", className: "dsq-v" }, String(status.plan)));
				}
				if (status.expires) {
					rows.push(h("div", { key: "k-exp", className: "dsq-k" }, t("expiresAt")));
					rows.push(h("div", { key: "v-exp", className: "dsq-v" },
						when(status.expires),
						remaining(status.expiresInMs) === undefined
							? null
							: h("span", { className: "dsq-v-dim" }, " · 剩 " + remaining(status.expiresInMs))));
				}
				if (rows.length > 0) accountBody.push(h("div", { key: "grid", className: "dsq-grid" }, rows));

				// balance hero
				var balance = status.balance;
				var balanceText = balance === undefined
					? t("balanceLoading")
					: balance.unavailable === true
						? t("balanceUnknown")
						: balance.balance || t("balanceUnknown");
				var split = splitBalance(balanceText);
				var wallets = balance && Array.isArray(balance.windows) ? balance.windows : [];
				var known = balance !== undefined && balance.unavailable !== true;
				// Only a second wallet is worth a chip: repeating the hero number as a
				// pill is noise. The hero already carries the primary balance.
				var extraWallets = wallets.slice(1);
				accountBody.push(h("div", { key: "hero", className: "dsq-hero" },
					h("div", null,
						h("div", { className: "dsq-hero-label" }, t("balance")),
						h("div", { className: "dsq-hero-num" + (known ? "" : " dsq-hero-num-sm") },
							split.num,
							split.suffix === "" ? null : h("span", { className: "dsq-hero-unit" }, " " + split.suffix))),
					extraWallets.length > 0
						? h("div", { className: "dsq-wallets" }, extraWallets.map(function (row, index) {
							return h("span", { key: "w" + index, className: "dsq-wallet", title: String(row.display || "") },
								(row.name || "积分") + " " + String(row.display || ""));
						}))
						: null));

				accountBody.push(h("div", { key: "actions", className: "dsq-row" },
					h("button", { type: "button", className: "dsq-btn dsq-btn-outline", onClick: function () { load(true); } }, t("refreshCredits")),
					h("button", { type: "button", className: "dsq-btn dsq-btn-outline", onClick: startLogin, disabled: busy },
						busy ? t("loginStarting") : t("reauth")),
					confirming
						? h("span", { className: "dsq-row" },
							h("span", { className: "dsq-foot" }, t("logoutConfirm")),
							h("button", { type: "button", className: "dsq-btn dsq-btn-danger", onClick: logout }, t("confirmLogout")),
							h("button", { type: "button", className: "dsq-btn dsq-btn-outline", onClick: function () { setConfirming(false); } }, t("cancel")))
						: h("button", { type: "button", className: "dsq-btn dsq-btn-danger", onClick: function () { setConfirming(true); } }, t("logout"))));
			} else {
				accountBody.push(h("p", { key: "lead", className: "dsq-head-desc" }, t("hint")));
				if (login === undefined) {
					accountBody.push(h("div", { key: "cta", className: "dsq-row" },
						h("button", { type: "button", className: "dsq-btn dsq-btn-primary", disabled: busy, onClick: startLogin },
							busy ? t("loginStarting") : t("login"))));
				} else {
					accountBody.push(h("div", { key: "wait", className: "dsq-wait" },
						h("div", { className: "dsq-wait-head" },
							h("span", { className: "dsq-spinner" }),
							h("span", null, t("waiting"))),
						h("div", { className: "dsq-foot" }, login.instructions || t("loginStarted")),
						typeof login.url === "string" && login.url !== ""
							? h("a", { className: "dsq-link", href: login.url, target: "_blank", rel: "noopener noreferrer" }, login.url)
							: null,
						h("div", { className: "dsq-row" },
							h("button", { type: "button", className: "dsq-btn dsq-btn-outline", onClick: cancelLogin }, t("cancel")))));
				}
			}
			if (note) accountBody.push(h("div", { key: "note", className: "dsq-note " + (note.tone === "ok" ? "dsq-note-ok" : "dsq-note-err") }, note.text));
			if (status && status.note) accountBody.push(h("div", { key: "statusNote", className: "dsq-note dsq-note-err" }, String(status.note)));

			cards.push(h(Card, {
				key: "account",
				head: [h("h3", { key: "t", className: "dsq-card-title" }, t("sectionAccount")), h(StatusPill, { key: "p", state: state })],
				body: accountBody,
			}));

			// ---- models card --------------------------------------------------
			// A signed-out install must not advertise models it cannot serve: the
			// fallback catalog is a snapshot, not a claim about this account. The
			// card is only worth drawing once there is an account behind it.
			var modelsBody = [];
			if (signedIn) {
				if (models.length === 0) {
					modelsBody.push(h("p", { key: "empty", className: "dsq-empty" }, t("modelsNone")));
				} else {
					var choices = (status && status.choices) || {};
					var contextChoices = Array.isArray(choices.contextWindows) && choices.contextWindows.length > 0
						? choices.contextWindows
						: [200000, 500000, 1000000, 2000000];
					var effortChoices = Array.isArray(choices.efforts) && choices.efforts.length > 0
						? choices.efforts
						: ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
					var defaultContext = typeof choices.defaultContextWindow === "number" ? choices.defaultContextWindow : 1000000;
					var onCount = models.filter(function (model) { return model.enabled !== false; }).length;
					modelsBody.push(h("p", { key: "summary", className: "dsq-foot" }, t("modelsSummary", { on: onCount, total: models.length })));

					// The test bar. "测连接" is read-only, so it runs immediately;
					// the model probes spend credits, so they ask first.
					var testActions;
					if (confirmingTest === "all") {
						testActions = h("div", { key: "confirm", className: "dsq-testbar" },
							h("span", { className: "dsq-testbar-copy" }, t("testAllConfirm", { n: onCount })),
							h("button", { type: "button", className: "dsq-btn dsq-btn-primary", onClick: function () { testModels(undefined); } }, t("confirm")),
							h("button", { type: "button", className: "dsq-btn dsq-btn-outline", onClick: function () { setConfirmingTest(undefined); } }, t("cancel")));
					} else {
						testActions = h("div", { key: "bar", className: "dsq-testbar" },
							h("span", { className: "dsq-testbar-copy" }, t("testCostWarning")),
							h("button", {
								type: "button",
								className: "dsq-btn dsq-btn-outline",
								disabled: testing !== undefined,
								title: t("testAccountHint"),
								onClick: testAccount,
							}, testing === "account" ? t("testAccountRunning") : t("testAccount")),
							h("button", {
								type: "button",
								className: "dsq-btn dsq-btn-outline",
								disabled: testing !== undefined || onCount === 0,
								onClick: function () { setConfirmingTest("all"); },
							}, testing === "all" ? t("testAllRunning") : t("testAll")));
					}
					modelsBody.push(testActions);
					// The result of the last test. Without this the buttons wrote their
					// verdict into state and painted nothing, which is exactly what
					// "I click and nothing comes back" looked like.
					if (testNote) {
						modelsBody.push(h("div", {
							key: "testNote",
							className: "dsq-note " + (testNote.tone === "ok" ? "dsq-note-ok" : "dsq-note-err"),
							role: "status",
							"aria-live": "polite",
						}, testNote.text));
					}

					modelsBody.push(h("div", { key: "list", className: "dsq-models" }, models.map(function (model) {
						var on = model.enabled !== false;
						var overridden = model.overridden || {};
						var verdict = verdicts[model.id];
						var head = h("div", { key: "head", className: "dsq-model-head" },
							h("label", { className: "dsq-sw", title: on ? t("modelOff") : t("modelOn") },
								h("input", {
									type: "checkbox",
									checked: on,
									disabled: busy,
									"aria-label": (model.name || model.id) + " " + (on ? t("modelOn") : t("modelOff")),
									onChange: function (event) { patchModel(model, { enabled: event.target.checked }); },
								}),
								h("span", { className: "dsq-sw-track" })),
							h("span", { className: "dsq-model-name" }, model.name || model.id),
							verdict === undefined
								? null
								: h("span", {
									key: "verdict",
									className: "dsq-verdict dsq-verdict-" + verdict.verdict,
									title: verdict.detail || "",
								}, t("verdict_" + verdict.verdict) + (typeof verdict.ms === "number" ? " · " + verdict.ms + "ms" : "")),
							h("span", { className: "dsq-model-id" }, model.id));

						// The three capability fields, each naming what it follows.
						var fields = [];

						// context window
						var ctxValue = typeof model.contextWindow === "number" ? model.contextWindow : defaultContext;
						var ctxOptions = contextChoices.indexOf(ctxValue) >= 0 ? contextChoices : contextChoices.concat([ctxValue]);
						fields.push(h("div", { key: "ctx", className: "dsq-field" },
							h("label", { className: "dsq-field-label" + (overridden.contextWindow ? " dsq-over" : "") },
								t("fieldContext") + (overridden.contextWindow ? " · " + t("fieldOverridden") : "")),
							h("div", { className: "dsq-field-row" },
								h("select", {
									className: "dsq-select",
									disabled: busy,
									value: String(ctxValue),
									"aria-label": (model.name || model.id) + " " + t("fieldContext"),
									onChange: function (event) { patchModel(model, { contextWindow: Number(event.target.value) }); },
								}, ctxOptions.map(function (size) {
									return h("option", { key: size, value: String(size) }, formatTokens(size));
								})),
								overridden.contextWindow
									? h("button", {
										type: "button",
										className: "dsq-reset",
										disabled: busy,
										title: t("resetToCatalog", { value: formatTokens(model.catalogContextWindow || defaultContext) }),
										onClick: function () { patchModel(model, { contextWindow: null }); },
									}, t("reset"))
									: null)));

						// image input
						var imageOn = model.vision === true;
						fields.push(h("div", { key: "img", className: "dsq-field" },
							h("label", { className: "dsq-field-label" + (overridden.image ? " dsq-over" : "") },
								t("fieldImage") + " · " + (imageOn ? t("imageOn") : t("imageOff")) + (overridden.image ? " · " + t("fieldOverridden") : "")),
							h("div", { className: "dsq-field-row" },
								h("label", { className: "dsq-sw", title: imageOn ? t("imageOn") : t("imageOff") },
									h("input", {
										type: "checkbox",
										checked: imageOn,
										disabled: busy,
										"aria-label": (model.name || model.id) + " " + t("fieldImage"),
										onChange: function (event) { patchModel(model, { image: event.target.checked }); },
									}),
									h("span", { className: "dsq-sw-track" })),
								overridden.image
									? h("button", {
										type: "button",
										className: "dsq-reset",
										disabled: busy,
										title: t("resetToCatalog", { value: model.catalogVision ? t("imageOn") : t("imageOff") }),
										onClick: function () { patchModel(model, { image: null }); },
									}, t("reset"))
									: null)));

						// thinking level
						if (model.reasoning === true) {
							var effortValue = typeof model.effort === "string" ? model.effort : "";
							fields.push(h("div", { key: "eff", className: "dsq-field" },
								h("label", { className: "dsq-field-label" + (overridden.effort ? " dsq-over" : "") },
									t("fieldEffort") + (overridden.effort ? " · " + t("fieldOverridden") : "")),
								h("div", { className: "dsq-field-row" },
									h("select", {
										className: "dsq-select",
										disabled: busy,
										value: effortValue,
										"aria-label": (model.name || model.id) + " " + t("fieldEffort"),
										onChange: function (event) { patchModel(model, { effort: event.target.value === "" ? null : event.target.value }); },
									},
									h("option", { key: "", value: "" }, t("effortDefault")),
									effortChoices.map(function (level) {
										return h("option", { key: level, value: level }, t("effort_" + level));
									})),
									overridden.effort
										? h("button", {
											type: "button",
											className: "dsq-reset",
											disabled: busy,
											title: t("resetToCatalog", { value: t("effortDefault") }),
											onClick: function () { patchModel(model, { effort: null }); },
										}, t("reset"))
										: null)));
						}

						return h("div", { key: model.id, className: "dsq-model" + (on ? "" : " dsq-model-off") },
							head,
							h("div", { key: "body", className: "dsq-model-body" }, fields),
							on
								? h("div", { key: "foot", className: "dsq-model-foot" },
									h("button", {
										type: "button",
										className: "dsq-btn dsq-btn-outline dsq-btn-sm",
										disabled: testing !== undefined,
										title: t("testModelHint"),
										onClick: function () { testModels(model.id); },
									}, testing === model.id ? t("verdict_testing") : t("testModel")),
									verdict === undefined || verdict.detail === undefined
										? null
										: h("span", { className: "dsq-foot dsq-verdict-detail", title: verdict.detail }, String(verdict.detail).slice(0, 120)))
								: null);
					})));
				}
				modelsBody.push(h("div", { key: "actions", className: "dsq-row" },
					h("button", { type: "button", className: "dsq-btn dsq-btn-outline", disabled: busy, onClick: refreshModels },
						busy ? t("modelsRefreshing") : t("modelsRefresh")),
					h("span", { className: "dsq-foot" },
						status && status.modelsRefreshedAt
							? t("modelsRefreshedAt", { time: when(new Date(status.modelsRefreshedAt).toISOString()) })
							: "")));
				if (modelsNote) modelsBody.push(h("div", { key: "note", className: "dsq-note " + (modelsNote.tone === "ok" ? "dsq-note-ok" : "dsq-note-err") }, modelsNote.text));

				var onTotal = models.filter(function (model) { return model.enabled !== false; }).length;
				cards.push(h(Card, {
					key: "models",
					head: h("h3", { className: "dsq-card-title" }, t("models") + "（" + onTotal + "/" + models.length + "）"),
					body: modelsBody,
				}));
			}

			// ---- optional auto-compaction + diagnostics ----------------------
			cards.push(h(CompactionCard, {
				key: "compaction",
				status: status,
				onRefresh: function () { load(false); },
			}));
			cards.push(h(DiagnosticsCard, {
				key: "diagnostics",
				status: status,
				onRefresh: function () { load(false); },
			}));

			return h("div", { className: "dsq-root" },
				h("header", { className: "dsq-head" },
					h("h2", { className: "dsq-head-title" }, t("pageTitle")),
					h("p", { className: "dsq-head-desc" }, t("pageDesc"))),
				cards);
		}

		var inject = ["slots"];

		function apply(ctx) {
			try {
				injectCss();
			} catch (error) {
				console.error("[dsh-qwenwork-guard] stylesheet injection failed:", error);
			}
			try {
				ctx.slots.inject("settings.section", function () {
					return ctx.slots.register({
						name: "settings.section",
						id: SECTION_ID,
						order: 37,
						label: function () { return TEXT.pageTitle; },
					}, QwenWorkSection);
				});
			} catch (error) {
				console.error("[dsh-qwenwork-guard] settings panel failed to register (host provider unaffected):", error);
			}
		}

		module.exports = {
			inject: inject,
			apply: apply,
			__test: {
				t: t,
				stateOf: stateOf,
				remaining: remaining,
				when: when,
				maskAccount: maskAccount,
				splitBalance: splitBalance,
				formatTokens: formatTokens,
				SECTION_ID: SECTION_ID,
			},
		};
		return module.exports;
	},
});
