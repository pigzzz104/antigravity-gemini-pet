# Antigravity Gemini Pet × Usage Monitor 联动与 MD3 净化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `pigzzz104/antigravity-gemini-pet` 中实现与 `usage-monitor` 的双通道按需查询与主动提醒联动，用 Material Design 3 统一净化重构全部桌宠前端 UI 并自动同步宿主皮肤配色，同时部署全量 106 款透明 WebM 动画包。

**Architecture:** 后端 `core/pet-server.mjs` 提供只读 `/api/usage-snapshot` 兜底接口并扩展偏好白名单；核心遥测归一化、告警去重、倒计时与文案格式化抽离至零依赖双栖纯模块 `core/usage-bridge.js`，由 `tools/boot-pet.cjs` 串联注入至 Antigravity 渲染窗口并在 `core/pet-widget.js` 中驱动 MD3 界面、动态桥接查询与宿主主题配色同步。

**Tech Stack:** Node.js 22+、零第三方 npm 依赖、原生 WebSocket CDP、原生 ES Modules / CommonJS、Material Design 3 CSS Tokens & `color-mix(in oklab, ...)`、`node:assert/strict` 回归测试。

**Spec:** `docs/superpowers/specs/2026-12-26-usage-monitor-integration-design.md`

## Global Constraints

- Node.js >= 22.0.0，零第三方 npm 依赖，零修改官方 `Antigravity.app` / `app.asar` 与 `usage-monitor` 源码。
- 不将 `gemini-chan-theme` 文件或 356 MB 的 106 款扩展 `.webm` 动画提交进 Git 仓库。
- 全部前端 UI 严格遵循 Material Design 3，彻底清除界面文本与气泡中的 Emoji、颜文字、紫光渐变与星形伪元素。
- 颜色派生统一使用 `color-mix(in oklab, ...)`，禁止使用 `in oklch` 与 `transition: all`，遵循 `prefers-reduced-motion: reduce` 与 `forced-colors: active`。
- 所有既有 `tests/regression.mjs` 回归测试持续 100% 通过。

## Review Focus

1. 非本机 `Origin` 访问 `GET /api/usage-snapshot` 时必须返回 `403`，防止外部网页读取本机消费与额度快照。
2. `usage-monitor` 返回缺失字段、空对象、`NaN` 或过期快照时，`normalizeTelemetrySnapshot` 与告警评估函数不得抛异常或误触发告警。
3. 多窗口同时打开不同会话时，其他窗口的 `waiting` 审批状态不得触发当前闲置窗口的 `work_wait` 与待确认徽章。
4. `promptCache` 配置 `ttlSec = 0` 或属于 `Other` 模型家族时不得误报 Prompt Cache 临期，且重复同一 `lastTouchMs` 周期内不重复提醒。
5. `showBubbles === false` 零文字气泡模式下，手动查询与已开启的 5 项 Usage 主动提醒必须通过 `.force-show` 正常显示结果气泡，而日常闲聊保持静默。

---

### Task 1: 后端 `/api/usage-snapshot` 兜底接口与偏好白名单扩展

**Files:**
- Modify: `core/pet-server.mjs:60-140`, `core/pet-server.mjs:290-335`
- Test: `tests/regression.mjs`

**Interfaces:**
- Consumes: `core/pet-server.mjs` 既有 `createPetServer({ runtimeRoot, prefsFile, usageSnapshotFile })` 与 `isLoopbackOrigin` / `isLoopbackHost`
- Produces:
  - `GET /api/usage-snapshot` 返回 `{ ok: true, available: boolean, snapshot: object | null, updatedAtMs: number | null, stale: boolean }`
  - `sanitizePetPrefs(input)` 支持白名单字段：`usageSyncEnabled`, `contextAlertEnabled`, `quotaAlertEnabled`, `cacheAlertEnabled`, `restReminderEnabled`, `restIntervalMin`, `dailyReportEnabled`, `dailyReportHour`, `themeSyncEnabled`

- [ ] **Step 1: 在 `tests/regression.mjs` 编写失败测试**

添加以下断言用例：
- `sanitizePetPrefs` 接受上述 9 个新字段，将 `restIntervalMin` 钳制至 `20..180` 整数、`dailyReportHour` 钳制至 `0..23` 整数，过滤非布尔/非数值输入。
- `GET /api/usage-snapshot` 在 `usageSnapshotFile` 不存在或内容为非法 JSON 时返回 `200` 且 `{ ok: true, available: false, snapshot: null, stale: true }`。
- `GET /api/usage-snapshot` 在有效 JSON 且 `updatedAtMs` 在 10 分钟内返回 `available: true, stale: false`；超过 10 分钟返回 `available: true, stale: true`。
- 非本机 `Origin: https://evil.example` 请求 `GET /api/usage-snapshot` 返回 `403`。

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/regression.mjs`
Expected: FAIL，因 `/api/usage-snapshot` 返回 404 且 `sanitizePetPrefs` 未保留新字段。

- [ ] **Step 3: 实现 `core/pet-server.mjs` 快照读取与白名单扩展**

1. 在 `sanitizePetPrefs()` 的 `boolKeys` 加入 7 个新布尔键；增加 `restIntervalMin` 钳制 `Math.max(20, Math.min(180, Math.round(n)))` 与 `dailyReportHour` 钳制 `Math.max(0, Math.min(23, Math.round(n)))`。
2. 新增辅助函数 `resolveUsageSnapshotPath(explicitPath)` 按顺序探测 `explicitPath`、`process.env.AGY_USAGE_SNAPSHOT_FILE`、`~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json`、`~/.gemini/antigravity-cli/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json`，多文件存在时选取 `mtimeMs` 最新者。
3. 在 `createPetServer(options)` 支持可选 `options.usageSnapshotFile`，新增 `GET / HEAD /api/usage-snapshot` 路由，非 GET/HEAD 返回 `405`，按 `STALE_MS = 600000` 计算 `stale`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/regression.mjs`
Expected: PASS，全部既有与新增服务端用例通过。

- [ ] **Step 5: 提交 Task 1**

```bash
git add core/pet-server.mjs tests/regression.mjs
git commit -m "feat(server): add /api/usage-snapshot endpoint and usage pref fields"
```

---

### Task 2: 零依赖纯逻辑模块 `core/usage-bridge.js`

**Files:**
- Create: `core/usage-bridge.js`
- Test: `tests/regression.mjs`

**Interfaces:**
- Consumes: `usage-monitor` 的 `/api/telemetry` 与 `/api/usage-snapshot` JSON 载荷
- Produces: 浏览器挂载 `window.__agyUsageBridge` 与 Node `module.exports` 同步导出以下纯函数：
  - `resolvePromptCacheTtlSec(promptCache, settings)`
  - `normalizeTelemetrySnapshot(payload, fallbackSnapshot, nowMs, targetCascadeId)`
  - `evaluateContextAlert(state, ctx, cascadeId)`
  - `evaluateQuotaAlert(state, quota)`
  - `evaluatePromptCacheAlert(state, promptCache)`
  - `computePromptCacheAlarmDelayMs(promptCache, nowMs)`
  - `advanceRestTracker(state, isActive, nowMs, intervalMin)`
  - `evaluateDailyReportTrigger(state, todayData, isRunning, nowMs, targetHour)`
  - `pickUsageStatusAction(normalized)`
  - `formatCompactTokens(n)`、`formatStatusBubble(normalized, isZh)`、`formatDailyReportBubble(todayData, isZh)`

- [ ] **Step 1: 在 `tests/regression.mjs` 编写 `core/usage-bridge.js` 失败单元测试**

导入 `core/usage-bridge.js` 并覆盖：
- `normalizeTelemetrySnapshot`：
  - 正常 bridge 载荷提取 `context`、`quota`、`promptCache`、`today` 与按 `targetCascadeId` 过滤的 `waiting`，断言另一窗口的 `waiting` 不影响当前窗口。
  - bridge 带 `includeSteps=0` 省略 `recentSteps` 时，同 `cascadeId` 的 `fallbackSnapshot.activeConversation.latestAnomaly` 被正确合并。
  - 空对象、字段缺失、`NaN` 数值与过期快照均返回安全默认值且不抛异常。
- `evaluateContextAlert`：`79%` 无告警、`80%` 触发 `warn`、同会话 `85%` 不重复、`90%` 升级 `critical`、回落 `74%` 重置后再次 `82%` 重新触发、切换 `cascadeId` 重置。
- `evaluateQuotaAlert`：5h `85%` 且周 `18%` 取较小值触发 `low` 对应 `bal_frown`、跌破 `10%` 升级 `empty` 对应 `bal_empty`、`0%` 升级 `zero` 对应 `bal_zero`、按 `poolKey` 独立去重、回升 `26%` 重置。
- `evaluatePromptCacheAlert` 与 `computePromptCacheAlarmDelayMs`：
  - `Other` 家族或 `settings.promptCacheFamilyTtlSec` 显式为 `0` 时不触发、延迟返回 `null`。
  - `contextTokens >= 100000` 或 `contextPct >= 35` 且剩余 `45s` 时触发一次，相同 `cycleKey` 不重复；剩余 `180s` 时 `computePromptCacheAlarmDelayMs` 返回 `120000`。
- `advanceRestTracker`：活跃持续 `45m` 后切空闲触发休息提醒并清零 `streakStartMs`；中间间隔 `>= 10m` 重置起点。
- `evaluateDailyReportTrigger`：20:59 不触发、21:05 空闲且 `calls > 0` 触发一次、同自然日不重复、次日 21:00 后再次触发。
- `formatStatusBubble` 与 `formatDailyReportBubble`：输出包含紧凑 Token、百分比与费用且不含任何 Emoji 字符。

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/regression.mjs`
Expected: FAIL，因 `core/usage-bridge.js` 尚未创建。

- [ ] **Step 3: 实现 `core/usage-bridge.js`**

采用 UMD 风格包裹，同时适配浏览器 IIFE 注入挂载 `window.__agyUsageBridge` 与 Node CommonJS/ESM 导入。严格实现全部纯函数及边界防护，文案完全不含 Emoji 与颜文字。

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/regression.mjs`
Expected: PASS，全部 `usage-bridge` 单元测试通过。

- [ ] **Step 5: 提交 Task 2**

```bash
git add core/usage-bridge.js tests/regression.mjs
git commit -m "feat(core): add usage-bridge telemetry normalization and alert logic"
```

---

### Task 3: CDP 双脚本串联注入与升级热重载

**Files:**
- Modify: `tools/boot-pet.cjs:165-260`
- Modify: `tools/install-pet.cjs:145-170`
- Test: `tests/regression.mjs`

**Interfaces:**
- Consumes: `core/usage-bridge.js` 与 `core/pet-widget.js`
- Produces:
  - `buildInjectionExpression(widgetSource, assetPort, bridgeSource)` 串联注入 `usage-bridge.js` + `pet-widget.js`
  - `injectPetIntoAntigravity({ ..., forceReinject })` 与 `bootPet({ ..., forceReinject })` 支持清理旧实例后热重载

- [ ] **Step 1: 在 `tests/regression.mjs` 编写失败测试**

- 验证 `buildInjectionExpression` 串联输出包含 `usage-bridge.js` 与 `pet-widget.js` 且通过 `new Function(...)` 语法解析。
- 验证 `installPet` 隔离安装测试会把 `core/usage-bridge.js` 同步复制到目标运行时的 `core/` 目录。

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/regression.mjs`
Expected: FAIL，因 `buildInjectionExpression` 尚未导出或未注入 `bridgeSource`。

- [ ] **Step 3: 更新 `tools/boot-pet.cjs` 与 `tools/install-pet.cjs`**

1. 在 `tools/boot-pet.cjs` 新增 `BRIDGE_SCRIPT = path.join(ROOT_DIR, 'core', 'usage-bridge.js')`，扩展 `buildInjectionExpression(widgetSource, assetPort, bridgeSource)` 在 `widgetSource` 之前拼接 `bridgeSource` 并导出该函数。
2. 在 `injectPetIntoAntigravity()` 中支持 `forceReinject === true`：若检测到页面已有旧实例，先通过 `Runtime.evaluate` 调用 `window.__agyGeminiPetCleanup?.()` 再注入新脚本；`bootPet()` 透传 `forceReinject`。
3. 在 `tools/install-pet.cjs` 的热挂载调用处传入 `forceReinject: true`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/regression.mjs`
Expected: PASS。

- [ ] **Step 5: 提交 Task 3**

```bash
git add tools/boot-pet.cjs tools/install-pet.cjs tests/regression.mjs
git commit -m "feat(boot): inject usage-bridge and support live hot-reinject on install"
```

---

### Task 4: 前端 `usage-monitor` 双通道联调、主动提醒与工作态同步

**Files:**
- Modify: `core/pet-widget.js`
- Test: `tests/regression.mjs`

**Interfaces:**
- Consumes: `window.__agyUsageBridge` 全部纯函数、`window.__AGUsageMonitorBridge`、`GET /api/usage-snapshot`
- Produces:
  - `window.__agyGeminiPet.queryUsageStatus()` 与 `window.__agyGeminiPet.queryDailyReport()`
  - `showBubble(text, durationMs, { force })` 覆盖零气泡隐藏规则
  - 60s 后台同步、2s 空闲同步、本地一次性 Prompt Cache `setTimeout`、优先级提醒调度与 `waiting`/`anomaly` 精确工作态同步

- [ ] **Step 1: 在 `tests/regression.mjs` 编写静态与行为契约测试**

- 验证 `core/pet-widget.js` 语法合法，包含 `window.__AGUsageMonitorBridge` 动态读取、`includeSteps=0`、`/api/usage-snapshot` 兜底、`computePromptCacheAlarmDelayMs` 定时器清理、`queryUsageStatus` 与 `queryDailyReport` 公开 API。
- 验证不再包含 `/api/accounts` 定时轮询和“开启多账号模块后可实时洞察”提示文案。

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/regression.mjs`
Expected: FAIL。

- [ ] **Step 3: 在 `core/pet-widget.js` 接入双通道查询与主动联动**

1. 在 `DEFAULT_PREFS` 与偏好持久化流程中加入 9 个新字段默认值。
2. 实现动态 `readUsageMonitorBridge()` 与 `resolveCurrentCascadeId()`，实现 `fetchUsageTelemetry({ includeToday, needAnomalyFallback })`：
   - 主通道按 `window.__AGUsageMonitorBridge` 实时请求 `http://127.0.0.1:${port}/api/telemetry?convId=${cid}&includeSteps=0`，单次请求超时 `2500ms`。
   - 需要今日战报且主响应不含 `consumption.presets.today.account` 时追加请求 `scope=consumption&range=today`。
   - 需要异常信息或主通道不可用时请求 `${LOOPBACK_API}/api/usage-snapshot`。
3. 扩展 `showBubble(text, durationMs, options)` 支持 `options.force === true`，切换 `.force-show` 类。
4. 实现 `queryUsageStatus()` 与 `queryDailyReport()` 替换原 `checkQuota()`。
5. 实现 `runUsageBackgroundSync()`，以 60s 周期运行并在对话转空闲后 2s 触发一次同步：
   - `usageSyncEnabled && !prefs.dndMode` 下按 6 级优先级调度单条主动提醒，以 `{ force: true }` 展示气泡。
   - 根据 `computePromptCacheAlarmDelayMs()` 管理本地一次性 `cacheAlarmTimer`，并在活跃、切会话与 `cleanup()` 时清理。
   - 每日播报状态持久化在 `localStorage` 键 `agp_daily_report_date_v1`。
   - `prefs.autoReact` 开启时按当前窗口 `waiting.hasWaiting` 与新增 `anomaly` 驱动 `work_wait` / `work_error`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/regression.mjs`
Expected: PASS。

- [ ] **Step 5: 提交 Task 4**

```bash
git add core/pet-widget.js tests/regression.mjs
git commit -m "feat(widget): integrate Usage Monitor bridge, queries, and proactive alerts"
```

---

### Task 5: Material Design 3 界面净化重构与宿主主题配色同步

**Files:**
- Modify: `core/pet-widget.js`
- Test: `tests/regression.mjs`

**Interfaces:**
- Consumes: 宿主 CSS 变量 `--background`、`--card`、`--foreground`、`--primary`、`--border` 及 `prefs.themeSyncEnabled`
- Produces: 全套 MD3 CSS Token、MD3 组件结构、无 Emoji 界面与文案、`syncHostThemeTokens()` 实时监听

- [ ] **Step 1: 在 `tests/regression.mjs` 编写 UI 净化与 MD3 规范校验测试**

- 验证 `core/pet-widget.js` 样式定义：
  - 包含 `--md-sys-color-surface`、`--md-sys-color-primary`、`color-mix(in oklab`、`prefers-reduced-motion`、`forced-colors: active`、`tabular-nums` 与 `.agp-bubble.force-show`。
  - 禁止出现 `transition: all`、`in oklch` 与 `content: "✦"`。
- 验证右键面板 HTML 模板、快捷操作、分类标签与 `ACTIONS` 展示文案中不再拼接 Emoji 图标或出现 `agp-m-aff` 粉色好感度角标。

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/regression.mjs`
Expected: FAIL，因现有样式仍含紫光渐变、`transition: all`、Emoji 与 `agp-m-aff`。

- [ ] **Step 3: 重构 `core/pet-widget.js` 样式、图标与右键面板模板**

1. 引入极简 `15px` 单色线性内联 SVG 图标集，覆盖关闭、播放、查询、战报、随机、停靠与刷新，替换全部 UI 中的 Emoji。
2. 清理所有 UI 标题、Tab、按钮、开关行、动作列表、分类芯片、气泡提示、节日与待办文案中的 Emoji 和颜文字。
3. 重写组件 CSS 为严格 MD3 体系：
   - 定义完整 `--md-sys-color-*` 令牌与深浅两套克制基准色板；开启 `themeSyncEnabled` 时 `syncHostThemeTokens()` 读取宿主变量并经由 `color-mix(in oklab, ...)` 派生容器与描边阶梯色，同步更新 `color-scheme`。
   - 锁定 3 阶字号 `11px` / `12.5px` / `14px` 与 `tabular-nums`。
   - 实现 MD3 Primary Tabs、MD3 Segmented Button、MD3 Switch 语义 `role="switch"` 与 `:focus-visible`、MD3 Filter Chips、MD3 Filled Tonal Button 与极简 MD3 磨砂气泡，移除紫水晶径向渐变、`✦` 伪元素与粉色好感度角标。
   - 全部过渡改为显式属性 `180ms cubic-bezier(0.2, 0, 0, 1)`，补充 `prefers-reduced-motion: reduce` 与 `forced-colors: active` 规则。
4. 按设计文档 4.5 重组 3 个 Tab：`动作与查询`、`随机动作池`、`联动与外观`，涵盖全部 Usage 联动开关、休息间隔与晚报时间分段控件、以及 `themeSyncEnabled` 与 `useWebm`。
5. 在 `MutationObserver` 中监听 `document.documentElement` 与 `document.body` 的 `class` / `style` 变更并节流调用 `syncHostThemeTokens()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/regression.mjs`
Expected: PASS。

- [ ] **Step 5: 提交 Task 5**

```bash
git add core/pet-widget.js tests/regression.mjs
git commit -m "feat(ui): redesign pet panel and bubbles with Material Design 3 and host theme sync"
```

---

### Task 6: 全量 106 款动画安装、本地部署热重载与实机验证

**Files:**
- Runtime target: `~/.gemini/antigravity-gemini-pet`

- [ ] **Step 1: 运行完整回归测试**

Run: `npm test`
Expected: 全部测试用例通过，退出码 0。

- [ ] **Step 2: 同步代码至运行时目录并热重载到当前 Antigravity 窗口**

Run: `bash ./install.sh`
Expected: 输出 `[4/4] 已成功热挂载到当前 Antigravity 窗口`，退出码 0。

- [ ] **Step 3: 安装全量 106 款 720p 透明 WebM 动画包**

Run: `bash ./install-full-pack.sh --runtime ~/.gemini/antigravity-gemini-pet`
Expected: 下载并解压完成，运行时 `assets/webm/` 达到 `106` 个 `.webm` 文件。

- [ ] **Step 4: 实机接口与资源占用核验**

Run:
```bash
curl -sS http://127.0.0.1:19823/api/health
curl -sS http://127.0.0.1:19823/api/usage-snapshot | head -c 400
curl -sS http://127.0.0.1:19823/api/suite/pet-assets | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log('webm:', Object.keys(d.assets.webm).length)"
ps -eo pid,pcpu,rss,args | grep -i 'antigravity-gemini-pet' | grep -v grep
```
Expected: `/api/health` 正常、`/api/usage-snapshot` 返回 `available: true`、`webm: 106`、后台仅 1 个轻量 Node 进程。

- [ ] **Step 5: 检查仓库状态**

Run: `git status --short && git log -n 6 --oneline`
Expected: 工作树干净，无 106 款大动画或临时文件混入 Git 仓库。
