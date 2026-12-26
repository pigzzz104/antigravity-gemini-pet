/**
 * Antigravity Gemini Pet × Usage Monitor 遥测归一化与提醒纯逻辑模块
 * 兼容浏览器窗口挂载 window.__agyUsageBridge 与 Node CommonJS 导入。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.__agyUsageBridge = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  const SNAPSHOT_STALE_MS = 600_000;
  const REST_RESET_GAP_MS = 600_000;
  const DEFAULT_FAMILY_TTL_SEC = 300;
  const CACHE_ALERT_WINDOW_SEC = 60;
  const CACHE_MIN_TOKENS = 100_000;
  const CACHE_MIN_PCT = 35;

  function safeNum(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'string' && val.trim() !== '') {
      const n = Number(val);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function normalizeFamilyName(raw) {
    const text = String(raw || '').trim().toLowerCase();
    if (!text) return 'Other';
    if (text.includes('gemini')) return 'Gemini';
    if (text.includes('claude')) return 'Claude';
    if (text.includes('openai') || text.includes('gpt')) return 'OpenAI';
    return 'Other';
  }

  function readOwnNonNegNumber(obj, key) {
    if (!obj || typeof obj !== 'object' || !key) return null;
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return null;
    const n = safeNum(obj[key]);
    if (n === null || n < 0) return null;
    return Math.round(n);
  }

  function resolvePromptCacheTtlSec(promptCache, settings) {
    if (!promptCache || typeof promptCache !== 'object') return 0;
    const family = normalizeFamilyName(promptCache.modelFamily);
    const modelMap = settings && typeof settings === 'object' ? settings.promptCacheModelTtlSec : null;
    const familyMap = settings && typeof settings === 'object' ? settings.promptCacheFamilyTtlSec : null;

    const groupId = String(promptCache.modelGroupId || '').trim();
    const modelKey = String(promptCache.modelKey || '').trim();

    const byGroup = readOwnNonNegNumber(modelMap, groupId);
    if (byGroup !== null) return byGroup;

    if (groupId.endsWith('-thinking')) {
      const baseGroupId = groupId.slice(0, -'-thinking'.length);
      const byBaseGroup = readOwnNonNegNumber(modelMap, baseGroupId);
      if (byBaseGroup !== null) return byBaseGroup;
    }

    const byModelKey = readOwnNonNegNumber(modelMap, modelKey);
    if (byModelKey !== null) return byModelKey;

    if (familyMap && typeof familyMap === 'object') {
      const direct = readOwnNonNegNumber(familyMap, family);
      if (direct !== null) return direct;
      for (const [k, v] of Object.entries(familyMap)) {
        if (normalizeFamilyName(k) === family) {
          const parsed = safeNum(v);
          if (parsed !== null && parsed >= 0) return Math.round(parsed);
        }
      }
    }

    return family === 'Other' ? 0 : DEFAULT_FAMILY_TTL_SEC;
  }

  function isValidFallbackSnapshot(fallback, now) {
    if (!fallback || typeof fallback !== 'object' || Array.isArray(fallback)) return false;
    const updated = safeNum(fallback.updatedAtMs);
    if (updated === null || (now - updated) > SNAPSHOT_STALE_MS) return false;
    return true;
  }

  function extractTodayAccount(payload) {
    const raw =
      payload?.consumption?.presets?.today?.account ||
      payload?.consumption?.account ||
      null;
    if (!raw || typeof raw !== 'object') return null;
    const calls = safeNum(raw.calls);
    const totalTokens = safeNum(raw.totalTokens);
    const costUsd = safeNum(raw.costUsd);
    const savedCostUsd = safeNum(raw.savedCostUsd);
    const cacheHitPct = safeNum(raw.cacheHitPct);
    if (calls === null && totalTokens === null && costUsd === null) return null;
    return {
      calls: Math.max(0, Math.round(calls ?? 0)),
      totalTokens: Math.max(0, Math.round(totalTokens ?? 0)),
      costUsd: Math.max(0, costUsd ?? 0),
      savedCostUsd: Math.max(0, savedCostUsd ?? 0),
      cacheHitPct: cacheHitPct !== null ? Math.max(0, Math.min(100, cacheHitPct)) : null,
    };
  }

  function normalizeQuota(quotas) {
    const pool = quotas?.activePool || (Array.isArray(quotas?.pools) ? quotas.pools[0] : null);
    if (!pool || typeof pool !== 'object') {
      return {
        poolKey: '',
        poolLabel: '',
        remaining5hPct: null,
        remainingWeeklyPct: null,
        minRemainingPct: null,
        resetTime: null,
        weeklyResetTime: null,
      };
    }
    const rem5hRaw = pool.has5h === false ? null : safeNum(pool.remainingPct);
    const remWeeklyRaw = pool.hasWeekly === false ? null : safeNum(pool.weeklyRemainingPct);
    const remaining5hPct = rem5hRaw !== null ? Math.max(0, Math.min(100, rem5hRaw)) : null;
    const remainingWeeklyPct = remWeeklyRaw !== null ? Math.max(0, Math.min(100, remWeeklyRaw)) : null;
    const vals = [];
    if (remaining5hPct !== null) vals.push(remaining5hPct);
    if (remainingWeeklyPct !== null) vals.push(remainingWeeklyPct);
    const minRemainingPct = vals.length > 0 ? Math.min(...vals) : null;
    return {
      poolKey: String(pool.poolKey || pool.family || pool.poolLabel || '').trim(),
      poolLabel: String(pool.poolLabel || pool.poolKey || pool.family || '').trim(),
      remaining5hPct,
      remainingWeeklyPct,
      minRemainingPct,
      resetTime: typeof pool.resetTime === 'string' && pool.resetTime ? pool.resetTime : null,
      weeklyResetTime: typeof pool.weeklyResetTime === 'string' && pool.weeklyResetTime ? pool.weeklyResetTime : null,
    };
  }

  function normalizeTelemetrySnapshot(payload, fallbackSnapshot, nowMs, targetCascadeId) {
    const now = safeNum(nowMs) ?? Date.now();
    const hasBridgePayload = Boolean(
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      (payload.activeConversation || payload.quotas || Array.isArray(payload.runningConversations) || payload.consumption)
    );
    const validFallback = isValidFallbackSnapshot(fallbackSnapshot, now) ? fallbackSnapshot : null;
    const primary = hasBridgePayload ? payload : (validFallback || {});
    const ac = primary && typeof primary.activeConversation === 'object' && primary.activeConversation
      ? primary.activeConversation
      : {};
    const fallbackAc = validFallback && typeof validFallback.activeConversation === 'object' && validFallback.activeConversation
      ? validFallback.activeConversation
      : null;

    const explicitTarget = String(targetCascadeId || '').trim().toLowerCase();
    const acCascadeId = String(ac.cascadeId || '').trim().toLowerCase();
    const acMismatch = Boolean(explicitTarget && acCascadeId && explicitTarget !== acCascadeId);
    const cascadeId = acMismatch ? String(targetCascadeId || '').trim() : String(ac.cascadeId || targetCascadeId || '').trim();

    // Context 归一化
    let context = { totalTokens: null, limitTokens: null, usedPct: null, cacheHitPct: null };
    if (!acMismatch) {
      const rawCtx = ac.context && typeof ac.context === 'object' ? ac.context : {};
      const totalTokens = safeNum(rawCtx.totalTokens) ?? safeNum(ac.latestPromptTokens);
      const limitTokens = safeNum(rawCtx.compactionLimitTokens) ?? safeNum(rawCtx.limitTokens);
      let usedPct = safeNum(rawCtx.usedPct) ?? safeNum(ac.usedPct);
      if (usedPct === null && totalTokens !== null && limitTokens !== null && limitTokens > 0) {
        usedPct = Math.min(100, Math.max(0, +((totalTokens / limitTokens) * 100).toFixed(1)));
      }
      const cacheHitPct =
        safeNum(rawCtx.latestCacheHitPct) ??
        safeNum(ac.latestCacheHitPct) ??
        safeNum(ac.sessionCacheHitPct);

      context = {
        totalTokens: totalTokens !== null && totalTokens >= 0 ? Math.round(totalTokens) : null,
        limitTokens: limitTokens !== null && limitTokens > 0 ? Math.round(limitTokens) : null,
        usedPct: usedPct !== null ? Math.max(0, Math.min(100, usedPct)) : null,
        cacheHitPct: cacheHitPct !== null ? Math.max(0, Math.min(100, cacheHitPct)) : null,
      };
    }

    // Quota 归一化
    const quota = normalizeQuota(primary.quotas || validFallback?.quotas || null);

    // Prompt Cache 归一化
    let promptCache = null;
    if (!acMismatch && ac.promptCache && typeof ac.promptCache === 'object') {
      const pc = ac.promptCache;
      const ttlSec = resolvePromptCacheTtlSec(pc, primary.settings || null);
      const lastTouchMs = safeNum(pc.lastTouchMs) ?? 0;
      const pcCascadeId = String(pc.cascadeId || cascadeId || '').trim();
      const pcTokens = safeNum(pc.contextTokens) ?? context.totalTokens ?? 0;
      const pcPct = safeNum(pc.contextPct) ?? context.usedPct ?? 0;
      const remainingSec = ttlSec > 0 && lastTouchMs > 0
        ? Math.max(0, Math.floor((lastTouchMs + ttlSec * 1000 - now) / 1000))
        : null;
      promptCache = {
        cascadeId: pcCascadeId,
        lastTouchMs,
        contextTokens: Math.max(0, Math.round(pcTokens)),
        contextPct: Math.max(0, Math.min(100, pcPct)),
        ttlSec,
        remainingSec,
        isMainRunning: pc.isMainRunning === true,
        lastStepIsCompaction: pc.lastStepIsCompaction === true,
        cycleKey: lastTouchMs > 0 ? `${pcCascadeId}:${lastTouchMs}` : '',
      };
    }

    // Waiting 归一化，严格按当前窗口 explicitTarget 隔离
    let hasWaiting = false;
    let runningSubCount = 0;
    let isRunning = !acMismatch && Boolean(ac.isRunning);
    if (explicitTarget) {
      if (Array.isArray(primary.runningConversations)) {
        const matched = primary.runningConversations.find(
          (item) => String(item?.cascadeId || '').toLowerCase() === explicitTarget,
        );
        if (matched) {
          isRunning = isRunning || Boolean(matched.isRunning || matched.isMainRunning);
          runningSubCount = Math.max(0, Math.round(safeNum(matched.runningSubagentCount) ?? 0));
          const mainWait = matched.mainActivity?.phase === 'waiting' || matched.mainActivity?.waitingApproval === true;
          const subWait = Array.isArray(matched.subagents) && matched.subagents.some(
            (sub) => sub?.isRunning && (sub?.liveActivity?.phase === 'waiting' || sub?.liveActivity?.waitingApproval === true),
          );
          hasWaiting = mainWait || subWait;
        }
        if (!hasWaiting && acCascadeId === explicitTarget) {
          if (ac.liveActivity?.phase === 'waiting' || ac.liveActivity?.waitingApproval === true || ac.promptCache?.waitingApproval === true) {
            hasWaiting = true;
          }
        }
      } else if (validFallback) {
        const waitIds = Array.isArray(validFallback.waitingCascadeIds)
          ? validFallback.waitingCascadeIds.map((id) => String(id || '').toLowerCase())
          : [];
        if (waitIds.includes(explicitTarget)) {
          hasWaiting = true;
        }
        if (fallbackAc && String(fallbackAc.cascadeId || '').toLowerCase() === explicitTarget) {
          isRunning = Boolean(fallbackAc.isRunning);
        }
        runningSubCount = Math.max(0, Math.round(safeNum(validFallback.runningSubCount) ?? 0));
      }
    }

    // Anomaly 归一化，主通道省略 recentSteps 时使用 fallbackAc 自身的 stepCount
    let anomaly = null;
    if (!acMismatch) {
      const stepAnomaly = Array.isArray(ac.recentSteps) && ac.recentSteps.length > 0
        ? ac.recentSteps[0]?.anomaly
        : null;
      if (stepAnomaly && safeNum(stepAnomaly.count) > 0) {
        const mainStepCount = safeNum(stepAnomaly.stepCount) ?? safeNum(ac.stepCount) ?? 0;
        anomaly = {
          stepCount: Math.max(0, Math.round(mainStepCount)),
          count: Math.round(safeNum(stepAnomaly.count)),
          primaryKind: String(stepAnomaly.primaryKind || 'error'),
          severity: stepAnomaly.severity === 'danger' ? 'danger' : 'warn',
          totalDelaySec: Math.max(0, safeNum(stepAnomaly.totalDelaySec) ?? 0),
        };
      } else if (
        fallbackAc &&
        fallbackAc.latestAnomaly &&
        safeNum(fallbackAc.latestAnomaly.count) > 0 &&
        cascadeId &&
        String(fallbackAc.cascadeId || '').toLowerCase() === cascadeId.toLowerCase()
      ) {
        const fa = fallbackAc.latestAnomaly;
        const fallbackStepCount = safeNum(fa.stepCount) ?? safeNum(fallbackAc.stepCount) ?? 0;
        anomaly = {
          stepCount: Math.max(0, Math.round(fallbackStepCount)),
          count: Math.round(safeNum(fa.count)),
          primaryKind: String(fa.primaryKind || 'error'),
          severity: fa.severity === 'danger' ? 'danger' : 'warn',
          totalDelaySec: Math.max(0, safeNum(fa.totalDelaySec) ?? 0),
        };
      }
    }

    return {
      source: hasBridgePayload ? 'bridge' : 'snapshot',
      cascadeId,
      isRunning,
      context,
      quota,
      promptCache,
      waiting: { hasWaiting, runningSubCount },
      anomaly,
      today: extractTodayAccount(primary),
    };
  }

  function evaluateContextAlert(state, ctx, cascadeId, warnPct = 80) {
    if (!state || typeof state !== 'object') return null;
    const cid = String(cascadeId || '');
    if (state.cascadeId !== cid) {
      state.cascadeId = cid;
      state.level = 0;
    }
    const usedPct = safeNum(ctx?.usedPct);
    if (usedPct === null) return null;
    const warnThreshold = Math.max(50, Math.min(95, Math.round(safeNum(warnPct) ?? 80)));
    const critThreshold = warnThreshold >= 90 ? Math.min(98, warnThreshold + 5) : Math.min(98, Math.max(90, warnThreshold + 10));
    const resetBelow = Math.max(0, warnThreshold - 5);
    if (usedPct < resetBelow) {
      state.level = 0;
      return null;
    }
    const nextLevel = usedPct >= critThreshold ? 2 : (usedPct >= warnThreshold ? 1 : 0);
    if (nextLevel <= (state.level || 0)) return null;
    state.level = nextLevel;
    return {
      level: nextLevel === 2 ? 'critical' : 'warn',
      action: nextLevel === 2 ? 'work_error' : 'bal_frown',
      usedPct,
      totalTokens: safeNum(ctx?.totalTokens),
    };
  }

  function evaluateQuotaAlert(state, quota, lowPct = 20) {
    if (!state || typeof state !== 'object' || !quota || typeof quota !== 'object') return null;
    if (!state.pools || typeof state.pools !== 'object') state.pools = {};
    let minPct = safeNum(quota.minRemainingPct);
    if (minPct === null) {
      const vals = [safeNum(quota.remaining5hPct), safeNum(quota.remainingWeeklyPct)].filter((v) => v !== null);
      minPct = vals.length > 0 ? Math.min(...vals) : null;
    }
    if (minPct === null) return null;
    const poolKey = String(quota.poolKey || quota.poolLabel || 'default');
    const poolLabel = String(quota.poolLabel || poolKey);
    const lowThreshold = Math.max(5, Math.min(50, Math.round(safeNum(lowPct) ?? 20)));
    const emptyThreshold = Math.min(10, Math.max(1, Math.floor(lowThreshold / 2)));
    const resetAbove = Math.min(99, lowThreshold + 5);
    if (minPct > resetAbove) {
      state.pools[poolKey] = 0;
      return null;
    }
    const nextLevel = minPct <= 0 ? 3 : (minPct <= emptyThreshold ? 2 : (minPct <= lowThreshold ? 1 : 0));
    const prevLevel = state.pools[poolKey] || 0;
    if (nextLevel <= prevLevel) return null;
    state.pools[poolKey] = nextLevel;
    const levelMap = {
      1: { level: 'low', action: 'bal_frown' },
      2: { level: 'empty', action: 'bal_empty' },
      3: { level: 'zero', action: 'bal_zero' },
    };
    return {
      ...levelMap[nextLevel],
      poolKey,
      poolLabel,
      minRemainingPct: minPct,
    };
  }

  function isPromptCacheEligible(pc) {
    if (!pc || typeof pc !== 'object') return false;
    const ttlSec = safeNum(pc.ttlSec) ?? 0;
    const lastTouchMs = safeNum(pc.lastTouchMs) ?? 0;
    if (ttlSec <= 0 || lastTouchMs <= 0) return false;
    if (pc.isMainRunning || pc.lastStepIsCompaction) return false;
    const tokens = safeNum(pc.contextTokens) ?? 0;
    const pct = safeNum(pc.contextPct) ?? 0;
    return tokens >= CACHE_MIN_TOKENS || pct >= CACHE_MIN_PCT;
  }

  function evaluatePromptCacheAlert(state, promptCache) {
    if (!state || typeof state !== 'object' || !isPromptCacheEligible(promptCache)) return null;
    const rem = safeNum(promptCache.remainingSec);
    const cycleKey = String(promptCache.cycleKey || '');
    if (rem === null || rem <= 0 || rem > CACHE_ALERT_WINDOW_SEC || !cycleKey) return null;
    if (state.lastCycleKey === cycleKey) return null;
    state.lastCycleKey = cycleKey;
    return {
      level: 'expiring',
      action: 'work_wait',
      remainingSec: rem,
      cycleKey,
      contextTokens: safeNum(promptCache.contextTokens) ?? 0,
      contextPct: safeNum(promptCache.contextPct) ?? 0,
    };
  }

  function computePromptCacheAlarmDelayMs(promptCache, nowMs) {
    if (!isPromptCacheEligible(promptCache)) return null;
    const now = safeNum(nowMs) ?? Date.now();
    const ttlSec = safeNum(promptCache.ttlSec);
    const lastTouchMs = safeNum(promptCache.lastTouchMs);
    if (ttlSec <= CACHE_ALERT_WINDOW_SEC) return null;
    const expireAtMs = lastTouchMs + ttlSec * 1000;
    if (now >= expireAtMs) return null;
    const alarmAtMs = lastTouchMs + (ttlSec - CACHE_ALERT_WINDOW_SEC) * 1000;
    return Math.max(0, Math.round(alarmAtMs - now));
  }

  function advanceRestTracker(state, isActive, nowMs, intervalMin) {
    if (!state || typeof state !== 'object') return null;
    const now = safeNum(nowMs) ?? Date.now();
    const mins = Math.max(20, Math.min(180, Math.round(safeNum(intervalMin) ?? 45)));
    const thresholdMs = mins * 60_000;

    if (isActive) {
      if (!state.streakStartMs || (state.lastActiveAtMs && (now - state.lastActiveAtMs) >= REST_RESET_GAP_MS)) {
        state.streakStartMs = now;
      }
      state.lastActiveAtMs = now;
      return null;
    }

    if (!state.streakStartMs) return null;
    if (state.lastActiveAtMs && (now - state.lastActiveAtMs) >= REST_RESET_GAP_MS) {
      state.streakStartMs = null;
      return null;
    }
    const elapsedMs = now - state.streakStartMs;
    if (elapsedMs >= thresholdMs) {
      const workedMin = Math.max(mins, Math.round(elapsedMs / 60_000));
      state.streakStartMs = null;
      return {
        level: 'rest',
        action: 'click_wave',
        minutes: workedMin,
      };
    }
    return null;
  }

  function formatLocalDateKey(nowMs) {
    const d = new Date(nowMs);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function evaluateDailyReportTrigger(state, todayData, isRunning, nowMs, targetHour, targetMinute = 0) {
    if (!state || typeof state !== 'object' || isRunning || !todayData) return null;
    const calls = safeNum(todayData.calls) ?? 0;
    if (calls <= 0) return null;
    const now = safeNum(nowMs) ?? Date.now();
    const hour = Math.max(0, Math.min(23, Math.round(safeNum(targetHour) ?? 21)));
    const minute = Math.max(0, Math.min(59, Math.round(safeNum(targetMinute) ?? 0)));
    const d = new Date(now);
    if (d.getHours() * 60 + d.getMinutes() < hour * 60 + minute) return null;
    const dateKey = formatLocalDateKey(now);
    if (state.lastReportedDate === dateKey) return null;
    state.lastReportedDate = dateKey;
    return {
      level: 'daily_report',
      action: 'work_result',
      dateKey,
      today: todayData,
    };
  }

  function pickUsageStatusAction(normalized) {
    const usedPct = safeNum(normalized?.context?.usedPct);
    const minPct = safeNum(normalized?.quota?.minRemainingPct);
    if (usedPct !== null && usedPct >= 90) return 'work_error';
    if (minPct !== null && minPct <= 0) return 'bal_zero';
    if (minPct !== null && minPct <= 10) return 'bal_empty';
    if (minPct !== null && minPct <= 20) return 'bal_frown';
    if (minPct !== null && minPct >= 80) return 'bal_full';
    if (minPct !== null && minPct >= 60) return 'bal_jingling';
    return 'bal_normal';
  }

  function formatCompactTokens(n) {
    const val = safeNum(n);
    if (val === null || val < 0) return '0';
    if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
    if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
    return String(Math.round(val));
  }

  function formatResetEta(isoStr, nowMs, isZh) {
    if (!isoStr || typeof isoStr !== 'string') return '';
    const ts = Date.parse(isoStr);
    if (!Number.isFinite(ts)) return '';
    const diffMin = Math.max(0, Math.round((ts - (safeNum(nowMs) ?? Date.now())) / 60_000));
    if (diffMin <= 0) return '';
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    if (h >= 24) {
      const days = Math.floor(h / 24);
      const remH = h % 24;
      return isZh ? `${days}天${remH}小时后重置` : `resets in ${days}d ${remH}h`;
    }
    if (h > 0) return isZh ? `${h}h${m}m后重置` : `resets in ${h}h ${m}m`;
    return isZh ? `${m}m后重置` : `resets in ${m}m`;
  }

  function formatStatusBubble(normalized, isZh, nowMs) {
    const zh = isZh !== false;
    const ctx = normalized?.context || {};
    const quota = normalized?.quota || {};
    const lines = [];

    const ctxParts = [];
    if (ctx.usedPct !== null && ctx.usedPct !== undefined) {
      ctxParts.push(`${Math.round(ctx.usedPct)}%`);
    }
    if (ctx.totalTokens !== null && ctx.totalTokens !== undefined) {
      ctxParts.push(formatCompactTokens(ctx.totalTokens));
    }
    if (ctx.cacheHitPct !== null && ctx.cacheHitPct !== undefined) {
      ctxParts.push(zh ? `命中 ${Math.round(ctx.cacheHitPct)}%` : `cache ${Math.round(ctx.cacheHitPct)}%`);
    }
    if (ctxParts.length > 0) {
      lines.push(`${zh ? '上下文' : 'Context'} ${ctxParts.join(zh ? '，' : ', ')}`);
    }

    const qParts = [];
    if (quota.remaining5hPct !== null && quota.remaining5hPct !== undefined) {
      qParts.push(`5h ${Math.round(quota.remaining5hPct)}%`);
    }
    if (quota.remainingWeeklyPct !== null && quota.remainingWeeklyPct !== undefined) {
      qParts.push(`${zh ? '周' : 'wk'} ${Math.round(quota.remainingWeeklyPct)}%`);
    }
    const nearestReset = quota.resetTime || quota.weeklyResetTime;
    const eta = formatResetEta(nearestReset, nowMs, zh);
    if (eta) qParts.push(eta);
    if (qParts.length > 0) {
      const poolPrefix = quota.poolLabel ? `${quota.poolLabel} ` : '';
      lines.push(`${poolPrefix}${zh ? '额度' : 'Quota'} ${qParts.join(zh ? '，' : ', ')}`);
    }

    if (lines.length === 0) {
      return zh ? '暂未读取到当前会话的 Usage 数据' : 'No Usage Monitor telemetry available';
    }
    return lines.join('\n');
  }

  function formatDailyReportBubble(todayData, isZh) {
    const zh = isZh !== false;
    if (!todayData || (safeNum(todayData.calls) ?? 0) <= 0) {
      return zh ? '今日暂无模型调用记录' : 'No model calls recorded today';
    }
    const calls = Math.round(safeNum(todayData.calls) ?? 0);
    const tokStr = formatCompactTokens(todayData.totalTokens);
    const cost = (safeNum(todayData.costUsd) ?? 0).toFixed(2);
    const saved = (safeNum(todayData.savedCostUsd) ?? 0).toFixed(2);
    if (zh) {
      return `今日战报 ${calls} 次调用，${tokStr} Token\n等效费用 $${cost}，缓存节省 $${saved}`;
    }
    return `Today: ${calls} calls, ${tokStr} tokens\nEst. $${cost}, Saved $${saved}`;
  }

  return {
    resolvePromptCacheTtlSec,
    normalizeTelemetrySnapshot,
    evaluateContextAlert,
    evaluateQuotaAlert,
    evaluatePromptCacheAlert,
    computePromptCacheAlarmDelayMs,
    advanceRestTracker,
    evaluateDailyReportTrigger,
    pickUsageStatusAction,
    formatCompactTokens,
    formatStatusBubble,
    formatDailyReportBubble,
  };
});
