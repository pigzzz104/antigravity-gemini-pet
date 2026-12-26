# Antigravity Gemini Pet × Usage Monitor 联动设计方案

## 1. 背景与目标

本设计面向 fork 仓库 `pigzzz104/antigravity-gemini-pet`，目标是在保留 Gemini 娘 720p 透明 WebM 桌宠交互与零 Electron 轻量架构的前提下，将桌宠与本机 `usage-monitor` 插件完整联动，同时安装全量 106 款动画包并实现宿主皮肤配色自适应。

核心设计原则：
- 桌宠界面不常驻数字仪表盘，平时仅呈现角色与动作，信息通过按需查询气泡与必要阈值提醒呈现。
- 数据完全复用 `usage-monitor`，零修改 `usage-monitor` 源码，不额外调用 Antigravity Language Server 或 `agy usage`。
- 皮肤插件 `gemini-chan-theme` 保持独立安装与独立更新，桌宠通过读取宿主 CSS 变量自动同步视觉配色。

## 2. 范围、非目标与反目标

### 目标
1. 双通道接入 `usage-monitor`：优先直连同窗口 `window.__AGUsageMonitorBridge` 的 `/api/telemetry`，桥接不可用时降级读取 `pet-server.mjs` 提供的只读快照接口 `/api/usage-snapshot`。
2. 右键「快捷操作」提供两个手动查询入口：`查 Usage 状态` 与 `今日战报`。
3. 5 项可控的主动联动，各自具备独立开关并在勿扰模式 `dndMode` 下统一静默：
   - 上下文快满提醒
   - 额度快用完提醒
   - 每日 Token 与费用晚间播报
   - 连续工作提醒休息
   - Prompt Cache 即将过期提醒
4. 精准运行态同步：基于 `usage-monitor` 的 `runningConversations` 与 `latestAnomaly` 驱动 `work_wait` 与 `work_error`，无遥测数据时回退至原有 DOM 监听。
5. 采用 Material Design 3 统一重构桌宠全部界面元素，彻底清理右键面板、气泡、状态徽章与提示文案中的 Emoji 与紫光渐变装饰，并通过 `color-mix(in oklab, ...)` 自动派生并跟随宿主皮肤配色。
6. 安装全量 106 款 `.webm` 动画包至运行时目录 `~/.gemini/antigravity-gemini-pet/assets/webm/`，不将大体积动画纳入 Git 仓库。

### 非目标
- 不将 `gemini-chan-theme` 壁纸与主题文件合并进本仓库。
- 不修改 `usage-monitor` 插件文件，不引入 Electron 或第三方 npm 依赖。
- 不在桌宠周围常驻显示数字进度环或常驻统计卡片。
- 不删除原有物理拖拽、缩放、音频、随机池、节日装扮与轻量待办功能。

### 反目标
- `usage-monitor` 未启动、热重载切换端口或快照文件缺失时，桌宠必须静默降级，不得报错弹窗或死循环重试。
- 主动提醒必须严格按档位、缓存周期或自然日去重，不得重复刷屏。
- 不可破坏既有回归测试与 `install.sh` 覆盖安装时保留已下载动画包与偏好的行为。

## 3. 架构方案对比

| 方案 | 实现方式 | 权衡 | 结论 |
| --- | --- | --- | --- |
| 方案 A：双通道复用 `usage-monitor` | 同窗口动态读取 `window.__AGUsageMonitorBridge` 调用 `/api/telemetry`，降级走 `pet-server.mjs` 只读 `/api/usage-snapshot` | 零侵入 `usage-monitor`，支持多窗口精确会话，关闭监控胶囊时仍有快照兜底 | 选用 |
| 方案 B：仅读 `cli-status-snapshot.json` | 后端定时读取落盘快照文件 | 多窗口并行时无法区分各窗口当前会话，且缺少 `consumption` 每日聚合与 `promptCache` 倒计时 | 放弃 |
| 方案 C：桌宠直连 Language Server / `agy usage` | 桌宠自行轮询上游接口 | 与 `usage-monitor` 重复请求且统计口径容易漂移 | 放弃 |

## 4. 详细设计

### 4.1 后端兜底接口与偏好白名单

涉及文件：`core/pet-server.mjs`。

#### 只读快照接口 `GET /api/usage-snapshot`
- 复用服务端既有的本机 `Host` 与 `Origin` 回环校验。
- 快照文件探测顺序：
  1. 环境变量 `AGY_USAGE_SNAPSHOT_FILE` 指定的绝对路径
  2. `~/.gemini/antigravity/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json`
  3. `~/.gemini/antigravity-cli/sidecar_data/usage-monitor/panel/data/cli-status-snapshot.json`
  当多个默认路径同时存在时，选取 `mtimeMs` 最新的文件。
- 响应格式：
  - 文件不存在或 JSON 非法：`200 { ok: true, available: false, snapshot: null, stale: true }`
  - 读取成功：`200 { ok: true, available: true, snapshot, updatedAtMs, stale }`，其中 `stale = (Date.now() - updatedAtMs) > 600000`。

#### 偏好白名单扩展 `sanitizePetPrefs()`
在既有偏好对象中扩展以下字段并做严格类型与边界校验：

| 字段 | 类型 | 默认值 | 校验规则 |
| --- | --- | --- | --- |
| `usageSyncEnabled` | boolean | `true` | 联动总开关 |
| `contextAlertEnabled` | boolean | `true` | 上下文快满提醒开关 |
| `quotaAlertEnabled` | boolean | `true` | 额度快用完提醒开关 |
| `cacheAlertEnabled` | boolean | `true` | Prompt Cache 临期提醒开关 |
| `restReminderEnabled` | boolean | `true` | 连续工作休息提醒开关 |
| `restIntervalMin` | number | `45` | 整数，钳制在 `20..180` |
| `dailyReportEnabled` | boolean | `true` | 每日晚间战报开关 |
| `dailyReportHour` | number | `21` | 整数，钳制在 `0..23` |
| `themeSyncEnabled` | boolean | `true` | 宿主主题配色同步开关 |

### 4.2 独立纯逻辑模块

涉及文件：`core/usage-bridge.js`、`tools/boot-pet.cjs`、`tools/install-pet.cjs`。

将所有数据归一化、告警判定、倒计时与文案格式化逻辑抽离至零依赖模块 `core/usage-bridge.js`，采用浏览器与 Node 双兼容包装：
- 浏览器渲染进程中挂载至 `window.__agyUsageBridge` 供 `core/pet-widget.js` 调用。
- Node 环境下导出全部纯函数，供 `tests/regression.mjs` 直接执行单元测试。
- `tools/boot-pet.cjs` 在构建 CDP 注入表达式时将 `core/usage-bridge.js` 串联在 `core/pet-widget.js` 之前；`tools/install-pet.cjs` 同步复制该文件至运行时 `core/` 目录。

核心纯函数职责：
1. `normalizeTelemetrySnapshot(payload, fallbackSnapshot, nowMs, targetCascadeId)`：将 `/api/telemetry` 或 `/api/usage-snapshot` 归一化为统一结构：
   - `source`: `'bridge' | 'snapshot'`
   - `cascadeId`: string
   - `isRunning`: boolean
   - `context`: `{ totalTokens, limitTokens, usedPct, cacheHitPct }`
   - `quota`: `{ poolKey, poolLabel, remaining5hPct, remainingWeeklyPct, minRemainingPct, resetTime, weeklyResetTime }`
   - `promptCache`: `{ cascadeId, lastTouchMs, contextTokens, contextPct, ttlSec, remainingSec, isMainRunning, lastStepIsCompaction, cycleKey }`
   - `waiting`: `{ hasWaiting, runningSubCount }`
   - `anomaly`: `{ stepCount, count, primaryKind, severity, totalDelaySec } | null`
   - `today`: `{ calls, totalTokens, costUsd, savedCostUsd, cacheHitPct } | null`
   其中 `waiting.hasWaiting` 严格按当前窗口的 `targetCascadeId` 过滤，仅在匹配当前会话的主活动或运行中子代理处于 `waiting` 时为真，避免多窗口间串扰；`anomaly` 优先取 `activeConversation.recentSteps[0]?.anomaly`，当主通道采用轻量参数省略 `recentSteps` 时，若 `fallbackSnapshot` 的 `cascadeId` 与当前会话一致则复用其 `latestAnomaly`；`promptCache.ttlSec` 优先按 `payload.settings.promptCacheModelTtlSec` 与 `promptCacheFamilyTtlSec` 解析，显式为 `0` 或 `Other` 家族默认关闭，其余已知家族缺省回退 `300`。
2. `evaluateContextAlert(state, ctx, cascadeId)`：
   - 会话 `cascadeId` 变化时重置档位。
   - `usedPct >= 90` 判定为 `critical`，`>= 80` 判定为 `warn`。
   - 仅当新档位严格高于上次已触发档位时返回告警事件；回落至 `< 75` 时归零重置。
3. `evaluateQuotaAlert(state, quota)`：
   - 取 `remaining5hPct` 与 `remainingWeeklyPct` 中有效值的较小值 `minPct`。
   - `<= 0` 为 `zero` 对应 `bal_zero`，`<= 10` 为 `empty` 对应 `bal_empty`，`<= 20` 为 `low` 对应 `bal_frown`。
   - 按 `poolKey` 独立记录已告警档位，仅在恶化时触发；回升至 `> 25` 时重置。
4. `evaluatePromptCacheAlert(state, promptCache)`：
   - 仅当 `ttlSec > 0`、`!isMainRunning && !lastStepIsCompaction && lastTouchMs > 0` 且满足 `contextTokens >= 100000 || contextPct >= 35` 时生效。
   - 当 `remainingSec > 0 && remainingSec <= 60` 且 `cycleKey` 未告警过时返回提醒事件并记录 `cycleKey`。
   - 同时提供 `computePromptCacheAlarmDelayMs(promptCache, nowMs)`，在 `remainingSec > 60` 时计算精确的本地一次性倒计时延迟 `lastTouchMs + (ttlSec - 60) * 1000 - nowMs`，供前端设置精准定时器。
5. `advanceRestTracker(state, isActive, nowMs, intervalMin)`：
   - 活跃态持续记录 `streakStartMs` 与 `lastActiveAtMs`。
   - 若本次活跃距离 `lastActiveAtMs >= 600000`，重新以 `nowMs` 作为 `streakStartMs`。
   - 当当前处于空闲态 `!isActive`、存在有效 `streakStartMs` 且 `nowMs - streakStartMs >= intervalMin * 60000` 时，触发一次休息提醒并将 `streakStartMs` 清零。
6. `evaluateDailyReportTrigger(state, todayData, isRunning, nowMs, targetHour)`：
   - 以本地日期字符串 `YYYY-MM-DD` 标识当天。
   - 当本地小时 `>= targetHour`、`!isRunning`、`todayData` 有效且 `calls > 0`、且 `state.lastReportedDate !== todayKey` 时返回播报事件并更新 `lastReportedDate`。
7. `formatStatusBubble(normalized, isZh)` 与 `formatDailyReportBubble(todayData, isZh)`：输出紧凑单气泡多行摘要文案，Token 格式化为 `K / M` 单位，费用保留两位小数。

### 4.3 前端查询、轮询与热重载

涉及文件：`core/pet-widget.js`、`tools/boot-pet.cjs`、`tools/install-pet.cjs`。

#### 动态桥接读取
- 每次查询实时读取 `window.__AGUsageMonitorBridge` 的 `port`、`token`、`endpointId`、`hostRouteCascadeId`，不缓存端口与令牌，确保 `usage-monitor` Worker 热更新后自动恢复连接。
- 会话 ID 获取顺序：`window.__AGUsageMonitorBridge.hostRouteCascadeId` → URL `/c/<uuid>` → 当前可见 `[data-testid="conversation-view"][data-cascade-id]`。
- 后台常规轮询请求 `GET http://127.0.0.1:<port>/api/telemetry?convId=<cid>&includeSteps=0` 以控制载荷体积，请求头携带 `X-Usage-Monitor-Token`，若存在 `endpointId` 则附带 `X-Usage-Monitor-Endpoint`，超时上限 `2500ms`；当会话刚结束或步骤计数推进时并读轻量 `/api/usage-snapshot` 补充 `latestAnomaly`。
- 主通道不可用时自动降级请求 `${LOOPBACK_API}/api/usage-snapshot`；两条通道均不可用时静默跳过后台轮询，手动点击时给出提示。

#### 手动查询交互
- 右键「快捷操作」栏提供两个入口，即使 `usageSyncEnabled === false` 也始终可用：
  - `查 Usage 状态`：立即拉取最新遥测，按紧缺程度挑选动作：上下文 `>= 90%` 播 `work_error`，额度 `<= 0% / 10% / 20%` 分别播 `bal_zero / bal_empty / bal_frown`，额度 `>= 80% / 60%` 播 `bal_full / bal_jingling`，其余播 `bal_normal`。气泡第一行展示当前上下文占用百分比、Token 数与缓存命中率，第二行展示活跃模型池的 5h 与周剩余额度及最近重置倒计时。
  - `今日战报`：优先读取 `consumption.presets.today.account`，缺失时请求 `/api/telemetry?scope=consumption&range=today`，播放 `work_result` 并在气泡展示今日调用次数、总 Token、等效费用与缓存节省金额；若处于纯快照降级模式无法获取今日聚合，提示需开启 `usage-monitor` 窗口桥接。
- `showBubble(text, durationMs, options)` 支持 `{ force: true }`，并通过 `.agp-bubble.force-show` 覆盖 `.bubbles-off` 隐藏规则：手动查询与已开启的 5 项 Usage 主动提醒在 `showBubbles === false` 零文字气泡模式下仍临时展示结果气泡，倒计时结束自动隐藏；普通待机、随机与点击闲聊继续遵守 `showBubbles === false`。

#### 后台同步周期、开关边界与优先级
- 轮询间隔 `60s`，并在检测到当前会话从运行态切换为空闲态后 `2s` 额外触发一次同步；Prompt Cache 临期提醒不依赖 60s 轮询相位，根据 `computePromptCacheAlarmDelayMs()` 注册本地一次性 `setTimeout`，在会话恢复运行、切换会话或卸载时立即清理。
- 开关职责边界：
  - `usageSyncEnabled` 控制后台 60s 轮询与 5 项主动提醒；关闭后手动查询入口仍可用。
  - `autoReact` 控制工作态自动切动画，覆盖 DOM 监听以及来自 `usage-monitor` 的 `waiting` 与 `anomaly` 状态同步，与 5 项主动提醒相互独立。
  - `dndMode === true` 时暂停所有后台主动提醒，手动查询不受影响。
- 移除原有 `300s` 的 `/api/accounts` 轮询，保留既有自定义事件监听以兼容完整套件环境。
- 同一轮同步触发多个主动提醒时按以下优先级仅播报最高优先级的一条：
  1. 额度耗尽或极低：`zero` / `empty`
  2. 上下文紧急：`critical`
  3. Prompt Cache 临期：`expiring`
  4. 上下文偏高 `warn` 或额度偏低 `low`
  5. 连续工作休息提醒
  6. 每日晚间战报
- 精准工作态同步：`waiting.hasWaiting` 仅针对当前窗口会话生效，为真时切换 `work_wait` 并显示待确认徽章；检测到新的 `anomaly` 时播 `work_error` 并提示异常摘要；无遥测数据时保持原有 DOM 监听兜底。

#### 升级热重载支持
- `tools/boot-pet.cjs` 在 `tools/install-pet.cjs` 触发热挂载时支持 `forceReinject`：当页面已存在旧版本桌宠实例时，先调用 `window.__agyGeminiPetCleanup?.()` 清理旧 DOM、定时器与事件监听，再注入新脚本，执行 `bash ./install.sh` 后当前 Antigravity 窗口无需重启即可生效。

### 4.4 Material Design 3 界面重构与宿主主题联动

涉及文件：`core/pet-widget.js`。

全部桌宠前端 UI 统一遵循 Material Design 3 规范，覆盖右键面板、嵌入式设置面板、对话气泡与状态徽章：

#### 净化与去噪规则
- 彻底清除所有 UI 标题、Tab、按钮、开关行、动作列表、分类筛选、气泡文案、状态徽章与提醒文本中的 Emoji 与颜文字装饰。
- 移除原版紫水晶径向渐变气泡、顶部星形伪元素 `✦`、粉色好感度装饰角标与高饱和紫色投影。
- 使用极简 `15px` 单色线性内联 SVG 图标仅承担明确功能识别，如关闭、播放、查询与重置，动作列表项与开关行以干净文字排版为主。

#### MD3 色彩令牌与宿主主题派生
- 在 `#agy-gemini-pet-root`、`#agy-gemini-pet-menu` 与 `.agp-embed-panel` 上定义完整的 MD3 系统色阶令牌：
  - `--md-sys-color-surface`
  - `--md-sys-color-surface-container`
  - `--md-sys-color-surface-container-high`
  - `--md-sys-color-surface-container-highest`
  - `--md-sys-color-on-surface`
  - `--md-sys-color-on-surface-variant`
  - `--md-sys-color-primary`
  - `--md-sys-color-on-primary`
  - `--md-sys-color-secondary-container`
  - `--md-sys-color-on-secondary-container`
  - `--md-sys-color-outline`
  - `--md-sys-color-outline-variant`
  - `--md-sys-color-error`
  - `--md-sys-color-error-container`
- `syncHostThemeTokens()` 从宿主 `document.documentElement` / `document.body` 读取 `--background`、`--card`、`--foreground`、`--primary`、`--border`，缺失时依次回退至 `--vscode-*` 对应变量。
- 当 `prefs.themeSyncEnabled === true` 且读取到宿主色值时，统一使用 `color-mix(in oklab, ...)` 派生容器阶梯色、次级容器色与描边色，避免 Chromium 下 `in oklch` 低彩度中性色偏红缺陷；关闭同步或宿主未暴露变量时回退至克制的 MD3 深浅双套基准色板，并同步设置 `color-scheme: dark | light`。
- 正文对比度满足 WCAG AA `4.5:1`，控件边界与焦点指示器满足 `3:1`，在 `@media (forced-colors: active)` 下回退至系统颜色关键字。
- 在 `MutationObserver` 中监听 `document.documentElement` 与 `document.body` 的 `class` / `style` 变更并节流刷新，切换 Carbon / Neon / Helium 皮肤时实时生效。

#### MD3 排版、组件与动效标准
- 排版严格锁定 3 阶字号：Title `14px` / 字重 600、Body `12.5px` / 字重 400–500、Label `11px` / 字重 500，所有百分比、Token 与计时数字启用 `font-variant-numeric: tabular-nums`。
- 导航采用 **MD3 Primary Tabs**：无边框底栏、底部 `2px` `--md-sys-color-primary` 指示条、激活态仅以主色文字与底部指示条区分。
- 单选配置项包含人物尺寸、随机频率、休息间隔与每日播报时段，全部采用 **MD3 Segmented Button** 连续分段控件，共享外框与内部 `1px` 分割线，激活段填充 `--md-sys-color-secondary-container`，取代零散圆角按钮群。
- 开关全部采用 **MD3 Switch**：语义 `<input type="checkbox" role="switch">`，紧凑 `40×24px` 胶囊轨道、未选中带 `outline` 边框与小圆钮、选中填充 `primary` 与放大圆钮，配 `2px solid` `:focus-visible` 焦点环。
- 动作分类筛选采用 **MD3 Filter Chips**，主操作使用 **MD3 Filled Tonal Button**，分组之间以 `1px` `--md-sys-color-outline-variant` 分隔线和留白划分层次，避免卡片嵌套卡片。
- 面板圆角统一 `16px`，气泡圆角 `12px`，动效统一使用 MD3 Standard 缓动 `180ms cubic-bezier(0.2, 0, 0, 1)`，仅声明 `background-color`、`border-color`、`color`、`transform`、`opacity` 等显式属性，禁止 `transition: all`，并遵循 `@media (prefers-reduced-motion: reduce)`。

### 4.5 右键面板结构与设置项

涉及文件：`core/pet-widget.js`。

右键面板保留 3 个 MD3 Primary Tabs，结构精简对齐：
1. **动作与查询**：
   - 快捷操作区：Filled Tonal Buttons 提供 `查 Usage 状态`、`今日战报`、`随机动作`、`贴回输入框`、`刷新素材`。
   - 动画点播区：MD3 Filter Chips 分类筛选 + 干净两列动作网格。
   - 倒计时待办区：极简输入框与无 Emoji 列表行。
2. **随机动作池**：
   - MD3 Switch 控制随机开关、全量已有动画自动纳入、允许移动漫游。
   - MD3 Segmented Button 选择触发间隔：`25s` / `48s` / `105s`。
   - 分类 Filter Chips 与双列动作勾选列表。
3. **联动与外观**：
   - **Usage 联动分组**：MD3 Switch 控制 `usageSyncEnabled`、`contextAlertEnabled`、`quotaAlertEnabled`、`cacheAlertEnabled`、`restReminderEnabled`、`dailyReportEnabled`；MD3 Segmented Button 选择休息提醒间隔 `30m / 45m / 60m / 90m` 与晚间战报时间 `20:00 / 21:00 / 22:00`。
   - **外观与交互分组**：MD3 Switch 控制 `themeSyncEnabled`、透明 WebM 动画 `useWebm`、文字气泡、音效、勿扰、自动响应；MD3 Slider + Segmented Button 控制人物尺寸 `72 / 96 / 122 / 152px`；气泡透明度与音量滑块；节日装扮选择。

### 4.6 106 款动画包部署

- 通过 `bash install-full-pack.sh --runtime ~/.gemini/antigravity-gemini-pet` 下载并解压全部 106 款透明 `.webm` 动画至运行时目录，不提交至 Git 仓库。
- `install.sh` 升级代码时保留 `~/.gemini/antigravity-gemini-pet/assets/webm/` 中已存在的扩展动画文件。

## 5. 验证策略

1. 扩展 `tests/regression.mjs` 自动化测试：
   - `GET /api/usage-snapshot` 正常读取、文件缺失、过期判定与非法 JSON 容错。
   - `sanitizePetPrefs` 新字段白名单、类型过滤与数值边界钳制。
   - `core/usage-bridge.js` 单元测试：数据归一化、上下文两档告警与回落重置、额度双窗口取小值与按池去重、Prompt Cache TTL 临期判定与周期去重、连续工作计时与 10 分钟闲置重置、每日战报按日去重与文案格式化。
   - 既有全部回归测试通过。
2. 实机验证：
   - 运行 `bash ./install.sh` 同步至 `~/.gemini/antigravity-gemini-pet` 并热重载至当前 Antigravity 窗口。
   - 运行 `install-full-pack.sh` 并核实运行时 `assets/webm/` 达到 106 个 `.webm` 文件且 `/api/suite/pet-assets` 返回完整清单。
   - 实测 `/api/usage-snapshot` 响应与运行中桌宠进程内存及 CPU 占用。
