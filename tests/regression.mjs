/**
 * Antigravity Gemini 娘桌面伴侣 v4.0 — 独立仓库回归测试套件
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPetServer, sanitizePetPrefs } from '../core/pet-server.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const { installPet } = require('../tools/install-pet.cjs');
const { uninstallPet } = require('../tools/uninstall-pet.cjs');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function rawRequest(port, reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function run() {
  console.log('Running antigravity-gemini-pet regression tests...\n');

  await test('所有 JS/CJS/MJS 文件通过 node --check 语法检查', () => {
    const dirs = ['core', 'tools', 'tests'];
    const files = [];
    for (const d of dirs) {
      const abs = path.join(ROOT, d);
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.isFile() && /\.(js|cjs|mjs)$/i.test(entry.name)) {
          files.push(path.join(abs, entry.name));
        }
      }
    }
    assert.ok(files.length >= 10, `预期至少 10 个脚本文件，实际 ${files.length}`);
    for (const f of files) {
      execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    }
  });

  await test('核心 18 款 WebM、idle.png 与 7 组 WAV 音效完整存在', () => {
    const core18 = [
      'click_happy', 'click_shy', 'click_tickle', 'click_tsundere', 'click_wave',
      'drag', 'eat_token', 'idle', 'move_crab', 'move_run', 'move_step', 'turn',
      'work_error', 'work_result', 'work_success', 'work_think', 'work_tool', 'work_wait',
    ];
    for (const id of core18) {
      const p = path.join(ROOT, 'assets', 'webm', `${id}.webm`);
      assert.ok(fs.existsSync(p), `缺少核心动画 ${id}.webm`);
      assert.ok(fs.statSync(p).size > 10_000, `动画文件异常偏小: ${id}.webm`);
    }
    assert.ok(fs.statSync(path.join(ROOT, 'assets', 'sprites', 'idle.png')).size > 1000);
    const wavs = fs.readdirSync(path.join(ROOT, 'assets', 'sounds')).filter((f) => f.endsWith('.wav'));
    assert.equal(wavs.length, 7);
  });

  // 启动临时独立服务端进行完整接口与安全测试
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pet-test-'));
  const prefsFile = path.join(tmpDir, 'data', 'pet-prefs.json');
  const usageSnapshotFile = path.join(tmpDir, 'usage-snapshot.json');
  const { server } = createPetServer({ runtimeRoot: ROOT, prefsFile, usageSnapshotFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    await test('GET /api/health 返回独立服务标识与 startedAt', async () => {
      const r = await rawRequest(port, '/api/health');
      assert.equal(r.status, 200);
      const data = JSON.parse(r.body.toString('utf8'));
      assert.equal(data.ok, true);
      assert.equal(data.service, 'antigravity-gemini-pet');
      assert.equal(data.port, port);
      assert.ok(Number.isFinite(data.startedAt) && data.startedAt > 0);
    });

    await test('GET /api/suite/pet-assets 返回 18 webm / 1 sprite / 7 sounds 清单', async () => {
      const r = await rawRequest(port, '/api/suite/pet-assets');
      assert.equal(r.status, 200);
      const data = JSON.parse(r.body.toString('utf8'));
      assert.equal(data.ok, true);
      assert.equal(Object.keys(data.assets.webm).length, 18);
      assert.equal(Object.keys(data.assets.sprites).length, 1);
      assert.equal(Object.keys(data.assets.sounds).length, 7);
      // 非 19823 自定义端口应返回绝对 URL
      assert.ok(data.assets.webm.idle.startsWith(`http://127.0.0.1:${port}/api/suite/pet-assets/webm/`));
    });

    await test('GET /api/suite/pet-assets/webm/idle.webm 支持 HTTP 206 Range 且魔数正确', async () => {
      const r = await rawRequest(port, '/api/suite/pet-assets/webm/idle.webm', {
        headers: { Range: 'bytes=0-63' },
      });
      assert.equal(r.status, 206);
      assert.equal(r.headers['content-type'], 'video/webm');
      assert.match(String(r.headers['content-range']), /^bytes 0-63\/\d+$/);
      assert.equal(r.body.length, 64);
      // EBML / WebM 文件头魔数 1A 45 DF A3
      assert.deepEqual([...r.body.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);

      const oob = await rawRequest(port, '/api/suite/pet-assets/webm/idle.webm', {
        headers: { Range: 'bytes=999999999-' },
      });
      assert.equal(oob.status, 416);
    });

    await test('HEAD /api/suite/pet-assets/sprites/idle.png 返回 200 且响应体为空', async () => {
      const r = await rawRequest(port, '/api/suite/pet-assets/sprites/idle.png', { method: 'HEAD' });
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], 'image/png');
      assert.equal(r.body.length, 0);
    });

    await test('路径穿越、非法扩展名与跨站 Origin/Host 全部被拦截', async () => {
      const badPaths = [
        '/api/suite/pet-assets/webm/../../package.json',
        '/api/suite/pet-assets/webm/%2e%2e%2fpackage.json',
        '/api/suite/pet-assets/webm/..%5cpackage.json',
        '/api/suite/pet-assets/unknown/idle.webm',
        '/api/suite/pet-assets/webm/idle.png',
        '/api/suite/pet-assets?kind=webm&file=../package.json',
      ];
      for (const p of badPaths) {
        const r = await rawRequest(port, p);
        assert.ok(r.status === 400 || r.status === 403, `期望 ${p} 返回 400/403，实际 ${r.status}`);
      }

      const evilOrigin = await rawRequest(port, '/api/suite/pet-assets', {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilOrigin.status, 403);

      const goodOrigin = await rawRequest(port, '/api/suite/pet-assets', {
        headers: { Origin: 'http://127.0.0.1:54321' },
      });
      assert.equal(goodOrigin.status, 200);
      assert.equal(goodOrigin.headers['access-control-allow-origin'], 'http://127.0.0.1:54321');

      const evilHost = await rawRequest(port, '/api/health', {
        headers: { Host: 'evil.example:19823' },
      });
      assert.equal(evilHost.status, 403);
    });

    await test('GET/POST /api/suite/pet-prefs 白名单清洗、合并与原子持久化', async () => {
      const empty = await rawRequest(port, '/api/suite/pet-prefs');
      assert.equal(empty.status, 200);
      assert.deepEqual(JSON.parse(empty.body.toString('utf8')).prefs, {});

      const payload = JSON.stringify({
        prefs: {
          sizePx: 260, // 应钳制到 180
          scalePreset: 'custom',
          showBubbles: false,
          dndMode: true,
          roamEnabled: false,
          evilKey: 'should-drop',
          randomPool: { work_think: true, 'BAD-KEY!': true },
          todos: [{ id: 't1', text: '测试待办', done: false }],
        },
      });
      const saved = await rawRequest(port, '/api/suite/pet-prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        body: payload,
      });
      assert.equal(saved.status, 200);
      const savedPrefs = JSON.parse(saved.body.toString('utf8')).prefs;
      assert.equal(savedPrefs.sizePx, 180);
      assert.equal(savedPrefs.scalePreset, 'custom');
      assert.equal(savedPrefs.showBubbles, false);
      assert.equal(savedPrefs.dndMode, true);
      assert.equal(savedPrefs.evilKey, undefined);
      assert.deepEqual(savedPrefs.randomPool, { work_think: true });

      // 再次 patch，确认 randomPool 增量合并且旧字段保留
      const patch2 = JSON.stringify({ sizePx: 30, randomPool: { eat_token: false } });
      const res2 = await rawRequest(port, '/api/suite/pet-prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(patch2) },
        body: patch2,
      });
      assert.equal(res2.status, 200);
      const p2 = JSON.parse(res2.body.toString('utf8')).prefs;
      assert.equal(p2.sizePx, 64);
      assert.equal(p2.showBubbles, false);
      assert.deepEqual(p2.randomPool, { work_think: true, eat_token: false });

      // 确认磁盘文件已写入且无残留 .tmp-* 文件
      assert.ok(fs.existsSync(prefsFile));
      const leftover = fs.readdirSync(path.dirname(prefsFile)).filter((f) => f.includes('.tmp-'));
      assert.equal(leftover.length, 0);

      // sanitizePetPrefs 对非法输入安全返回空对象
      assert.deepEqual(sanitizePetPrefs(null), {});
      assert.deepEqual(sanitizePetPrefs([1, 2, 3]), {});

      // Usage 联动与主题同步新偏好白名单及数值钳制
      const usagePrefs = sanitizePetPrefs({
        usageSyncEnabled: false,
        contextAlertEnabled: true,
        quotaAlertEnabled: false,
        cacheAlertEnabled: true,
        restReminderEnabled: false,
        restIntervalMin: 500,
        dailyReportEnabled: true,
        dailyReportHour: -3,
        themeSyncEnabled: false,
      });
      assert.equal(usagePrefs.usageSyncEnabled, false);
      assert.equal(usagePrefs.contextAlertEnabled, true);
      assert.equal(usagePrefs.quotaAlertEnabled, false);
      assert.equal(usagePrefs.cacheAlertEnabled, true);
      assert.equal(usagePrefs.restReminderEnabled, false);
      assert.equal(usagePrefs.restIntervalMin, 180);
      assert.equal(usagePrefs.dailyReportEnabled, true);
      assert.equal(usagePrefs.dailyReportHour, 0);
      assert.equal(usagePrefs.themeSyncEnabled, false);

      const clampedLow = sanitizePetPrefs({
        restIntervalMin: 5,
        dailyReportHour: 29,
        usageSyncEnabled: 'yes',
        restIntervalMinBad: 99,
      });
      assert.equal(clampedLow.restIntervalMin, 20);
      assert.equal(clampedLow.dailyReportHour, 23);
      assert.equal(clampedLow.usageSyncEnabled, undefined);
      assert.equal(clampedLow.restIntervalMinBad, undefined);

      const nonNumeric = sanitizePetPrefs({
        restIntervalMin: 'abc',
        dailyReportHour: null,
        dailyReportMinute: 88,
        themeSyncEnabled: 1,
        contextAlertWarnPct: 120,
        quotaAlertLowPct: 2,
      });
      assert.equal(nonNumeric.restIntervalMin, undefined);
      assert.equal(nonNumeric.dailyReportHour, undefined);
      assert.equal(nonNumeric.dailyReportMinute, 59);
      assert.equal(nonNumeric.themeSyncEnabled, undefined);
      assert.equal(nonNumeric.contextAlertWarnPct, 95);
      assert.equal(nonNumeric.quotaAlertLowPct, 5);
    });

    await test('GET /api/usage-snapshot 读取快照、过期判定、非法 JSON 容错与跨站拦截', async () => {
      // 文件不存在
      const missing = await rawRequest(port, '/api/usage-snapshot');
      assert.equal(missing.status, 200);
      const missingData = JSON.parse(missing.body.toString('utf8'));
      assert.deepEqual(missingData, { ok: true, available: false, snapshot: null, updatedAtMs: null, stale: true });

      // 非法 JSON
      fs.writeFileSync(usageSnapshotFile, '{broken-json', 'utf8');
      const broken = await rawRequest(port, '/api/usage-snapshot');
      assert.equal(broken.status, 200);
      const brokenData = JSON.parse(broken.body.toString('utf8'));
      assert.deepEqual(brokenData, { ok: true, available: false, snapshot: null, updatedAtMs: null, stale: true });

      // 有效且新鲜快照
      const now = Date.now();
      const freshSnap = { updatedAtMs: now - 30_000, hasWaiting: false, activeConversation: { cascadeId: 'c1', usedPct: 42 } };
      fs.writeFileSync(usageSnapshotFile, JSON.stringify(freshSnap), 'utf8');
      const fresh = await rawRequest(port, '/api/usage-snapshot');
      assert.equal(fresh.status, 200);
      const freshData = JSON.parse(fresh.body.toString('utf8'));
      assert.equal(freshData.ok, true);
      assert.equal(freshData.available, true);
      assert.equal(freshData.stale, false);
      assert.equal(freshData.updatedAtMs, freshSnap.updatedAtMs);
      assert.equal(freshData.snapshot.activeConversation.usedPct, 42);

      // 超过 10 分钟视为过期
      const staleSnap = { updatedAtMs: now - 700_000, hasWaiting: false };
      fs.writeFileSync(usageSnapshotFile, JSON.stringify(staleSnap), 'utf8');
      const stale = await rawRequest(port, '/api/usage-snapshot');
      assert.equal(stale.status, 200);
      const staleData = JSON.parse(stale.body.toString('utf8'));
      assert.equal(staleData.ok, true);
      assert.equal(staleData.available, true);
      assert.equal(staleData.stale, true);
      assert.equal(staleData.updatedAtMs, staleSnap.updatedAtMs);

      // HEAD 与 405 Method Not Allowed
      const headRes = await rawRequest(port, '/api/usage-snapshot', { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.body.length, 0);

      const postRes = await rawRequest(port, '/api/usage-snapshot', { method: 'POST' });
      assert.equal(postRes.status, 405);

      // 非本机 Origin 与 Origin: null 返回 403
      const evilRes = await rawRequest(port, '/api/usage-snapshot', {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilRes.status, 403);

      const nullOriginRes = await rawRequest(port, '/api/usage-snapshot', {
        headers: { Origin: 'null' },
      });
      assert.equal(nullOriginRes.status, 403);
    });

    await test('隔离目录 installPet / 增量升级 / uninstallPet / purge 全流程', async () => {
      const runtimeDir = path.join(tmpDir, 'runtime');
      const r1 = await installPet({ runtimeDir, noShortcuts: true, noLive: true, quiet: true });
      assert.equal(r1.ok, true);
      assert.equal(r1.webmCount, 18);
      assert.ok(fs.existsSync(path.join(runtimeDir, 'core', 'pet-widget.js')));
      assert.ok(fs.existsSync(path.join(runtimeDir, 'core', 'usage-bridge.js')));
      assert.ok(fs.existsSync(path.join(runtimeDir, 'core', 'pet-server.mjs')));

      // 模拟用户已安装自定义动画与偏好
      const customWebm = path.join(runtimeDir, 'assets', 'webm', 'custom_dance.webm');
      const customPrefs = path.join(runtimeDir, 'data', 'pet-prefs.json');
      fs.writeFileSync(customWebm, Buffer.from('custom-webm-marker'));
      fs.writeFileSync(customPrefs, JSON.stringify({ sizePx: 128 }));

      // 覆盖安装应保留自定义动画与偏好
      const r2 = await installPet({ runtimeDir, noShortcuts: true, noLive: true, quiet: true });
      assert.equal(r2.webmCount, 19);
      assert.equal(fs.readFileSync(customWebm, 'utf8'), 'custom-webm-marker');
      assert.equal(JSON.parse(fs.readFileSync(customPrefs, 'utf8')).sizePx, 128);

      // 默认卸载保留数据与素材，仅删除 core/tools
      await uninstallPet({ runtimeDir, noShortcuts: true, quiet: true });
      assert.ok(!fs.existsSync(path.join(runtimeDir, 'core')));
      assert.ok(fs.existsSync(customWebm));
      assert.ok(fs.existsSync(customPrefs));

      // --purge 彻底移除目录
      await uninstallPet({ runtimeDir, noShortcuts: true, purge: true, quiet: true });
      assert.ok(!fs.existsSync(runtimeDir));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  await test('所有 .ps1 脚本包含 UTF-8 BOM 且通过 PowerShell 语法解析', () => {
    const ps1Files = fs.readdirSync(ROOT).filter((f) => f.toLowerCase().endsWith('.ps1')).map((f) => path.join(ROOT, f));
    assert.equal(ps1Files.length, 4, '预期根目录有 4 个 .ps1 脚本');
    for (const f of ps1Files) {
      const head = fs.readFileSync(f).subarray(0, 3);
      assert.deepEqual([...head], [0xef, 0xbb, 0xbf], `${path.basename(f)} 缺少 UTF-8 BOM`);
    }
    if (process.platform === 'win32') {
      const script = [
        '$files = Get-ChildItem -LiteralPath $env:AGY_TEST_ROOT -Filter *.ps1 -File;',
        '$allErrors = @();',
        'foreach ($f in $files) {',
        '  $tokens = $null; $errs = $null;',
        '  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errs);',
        '  if ($errs -and $errs.Count -gt 0) { $allErrors += "$($f.Name): $($errs[0].Message)" }',
        '}',
        'if ($allErrors.Count -gt 0) { Write-Error ($allErrors -join "; "); exit 1 }',
      ].join(' ');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: 'pipe',
        env: { ...process.env, AGY_TEST_ROOT: ROOT },
      });
    }
  });

  await test('所有 .sh 与 .command 脚本为纯 LF、无 BOM 且兼容 macOS Bash 3.2', () => {
    const shFiles = [
      'install.sh',
      'install-online.sh',
      'uninstall.sh',
      'install-full-pack.sh',
      '双击一键安装.command',
      '双击一键卸载.command',
    ];
    for (const rel of shFiles) {
      const abs = path.join(ROOT, rel);
      assert.ok(fs.existsSync(abs), `缺少 macOS 脚本: ${rel}`);
      const buf = fs.readFileSync(abs);
      assert.ok(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `${rel} 不得包含 UTF-8 BOM`);
      assert.ok(!buf.includes(0x0d), `${rel} 必须使用纯 LF 换行`);
      const text = buf.toString('utf8');
      assert.ok(!/\bdeclare\s+-A\b|\bmapfile\b|\breadarray\b|\$\{[A-Za-z0-9_]+,,\}/.test(text), `${rel} 需兼容 macOS Bash 3.2`);
      const unbraced = text.match(/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/);
      assert.ok(!unbraced, `${rel} 存在紧跟非 ASCII 字符的裸变量 (${unbraced?.[0]})，请改为 \${VAR}`);
      if (process.platform === 'darwin') {
        execFileSync('/bin/bash', ['-n', abs], { stdio: 'pipe' });
      }
    }
  });

  if (process.platform === 'darwin') {
    await test('[macOS] 端到端 install.sh、Antigravity Pet.app plutil 校验与 uninstall.sh', () => {
      const macTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pet-mac-'));
      try {
        const mockApp = path.join(macTmp, 'Antigravity.app');
        const mockRes = path.join(mockApp, 'Contents', 'Resources');
        const mockMacos = path.join(mockApp, 'Contents', 'MacOS');
        fs.mkdirSync(mockRes, { recursive: true });
        fs.mkdirSync(mockMacos, { recursive: true });
        fs.writeFileSync(path.join(mockRes, 'app.asar'), Buffer.from('mock-asar'));
        fs.writeFileSync(path.join(mockRes, 'antigravity.icns'), Buffer.from('mock-icns'));
        fs.writeFileSync(path.join(mockMacos, 'Antigravity'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });

        const runtimeDir = path.join(macTmp, 'runtime');
        const launcherApp = path.join(macTmp, 'Applications', 'Antigravity Pet.app');
        const env = { ...process.env, AGY_PET_LAUNCHER_APP: launcherApp };

        execFileSync('/bin/bash', [path.join(ROOT, 'install.sh'), '--runtime', runtimeDir, '--app', mockApp, '--no-live'], { env, stdio: 'pipe' });
        assert.ok(!fs.existsSync(path.join(mockRes, 'app')), 'macOS 安装不得修改官方 Antigravity.app');
        assert.ok(fs.existsSync(path.join(launcherApp, 'Contents', 'MacOS', 'launcher')));
        assert.ok(fs.existsSync(path.join(launcherApp, 'Contents', 'Resources', 'antigravity.icns')));
        execFileSync('/usr/bin/plutil', ['-lint', path.join(launcherApp, 'Contents', 'Info.plist')], { stdio: 'pipe' });
        execFileSync('/bin/bash', ['-n', path.join(launcherApp, 'Contents', 'MacOS', 'launcher')], { stdio: 'pipe' });

        // Zip-Slip 阻断测试
        const mockZip = path.join(macTmp, 'pack.zip');
        execFileSync('python3', ['-c', `import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as zf:
  zf.writestr('webm/sea_lion_dance.webm', b'demo')
  zf.writestr('../escape.txt', b'bad')`, mockZip], { stdio: 'pipe' });
        execFileSync('/bin/bash', [path.join(runtimeDir, 'install-full-pack.sh'), '--runtime', runtimeDir, '--zip', mockZip], { env, stdio: 'pipe' });
        assert.ok(fs.existsSync(path.join(runtimeDir, 'assets', 'webm', 'sea_lion_dance.webm')));
        assert.ok(!fs.existsSync(path.join(runtimeDir, 'escape.txt')));

        execFileSync('/bin/bash', [path.join(runtimeDir, 'uninstall.sh'), '--runtime', runtimeDir, '--purge'], { env, stdio: 'pipe' });
        assert.ok(!fs.existsSync(launcherApp), '卸载应移除 Antigravity Pet.app');
        assert.ok(!fs.existsSync(runtimeDir), '--purge 应清空运行目录');
      } finally {
        fs.rmSync(macTmp, { recursive: true, force: true });
      }
    });
  }

  await test('中英双语 README 图片与相对链接全部有效，4 组 GIF 魔数与体积合规', () => {
    const gifFiles = [
      'demo-dual-theme.gif',
      'demo-work-states.gif',
      'demo-festivals-food.gif',
      'demo-play-daily.gif',
    ];
    for (const g of gifFiles) {
      const abs = path.join(ROOT, 'docs', 'assets', g);
      assert.ok(fs.existsSync(abs), `缺少演示 GIF: ${g}`);
      const buf = fs.readFileSync(abs);
      assert.ok(buf.length > 200_000 && buf.length < 5_000_000, `${g} 大小异常: ${buf.length} bytes`);
      const sig = buf.subarray(0, 6).toString('ascii');
      assert.ok(sig === 'GIF89a' || sig === 'GIF87a', `${g} 非合法 GIF 文件头: ${sig}`);
    }

    for (const relDoc of ['README.md', 'docs/README_en.md']) {
      const absDoc = path.join(ROOT, relDoc);
      const docDir = path.dirname(absDoc);
      const md = fs.readFileSync(absDoc, 'utf8');

      // 检查所有 <img src="..."> 与 ![alt](path)
      const imgTargets = [
        ...[...md.matchAll(/<img[^>]+src="([^"]+)"/gi)].map((m) => m[1]),
        ...[...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]),
      ].filter((u) => !/^https?:\/\//i.test(u));
      assert.ok(imgTargets.length >= 6, `${relDoc} 应至少引用 6 张本地展示图/GIF，实际 ${imgTargets.length}`);
      for (const target of imgTargets) {
        const resolved = path.resolve(docDir, target.split('#')[0]);
        assert.ok(fs.existsSync(resolved), `${relDoc} 图片链接不存在: ${target}`);
      }

      // 检查相对 href="..." 与 [text](path)
      const linkTargets = [
        ...[...md.matchAll(/href="([^"]+)"/gi)].map((m) => m[1]),
        ...[...md.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/g)].map((m) => m[1]),
      ].filter((u) => u && !u.startsWith('#') && !/^https?:\/\//i.test(u) && !u.startsWith('mailto:'));
      for (const target of linkTargets) {
        const resolved = path.resolve(docDir, target.split('#')[0]);
        assert.ok(fs.existsSync(resolved), `${relDoc} 相对链接不存在: ${target}`);
      }
    }
  });

  await test('core/usage-bridge.js 遥测归一化、告警去重、休息与晚报逻辑', () => {
    const bridge = require('../core/usage-bridge.js');
    const now = new Date(2026, 11, 26, 21, 5, 0).getTime();

    // 1. resolvePromptCacheTtlSec 覆盖顺序与 0 / Other 禁用语义
    assert.equal(bridge.resolvePromptCacheTtlSec({ modelFamily: 'Gemini' }, {}), 300);
    assert.equal(bridge.resolvePromptCacheTtlSec({ modelFamily: 'Other' }, {}), 0);
    assert.equal(
      bridge.resolvePromptCacheTtlSec(
        { modelFamily: 'Claude', modelGroupId: 'claude-sonnet-4-thinking', modelKey: 'claude-4' },
        { promptCacheFamilyTtlSec: { Claude: 300 }, promptCacheModelTtlSec: { 'claude-sonnet-4': 600 } },
      ),
      600,
    );
    assert.equal(
      bridge.resolvePromptCacheTtlSec(
        { modelFamily: 'Gemini' },
        { promptCacheFamilyTtlSec: { Gemini: 0 } },
      ),
      0,
    );

    // 2. normalizeTelemetrySnapshot: 多窗口 waiting 隔离 + includeSteps=0 异常合并
    const mockBridgePayload = {
      activeConversation: {
        cascadeId: 'conv-a',
        isRunning: false,
        stepCount: 12,
        context: { totalTokens: 128000, compactionLimitTokens: 200000, usedPct: 64.0, latestCacheHitPct: 91.5 },
        latestCacheHitPct: 91.5,
        promptCache: {
          cascadeId: 'conv-a',
          lastTouchMs: now - 255_000,
          contextTokens: 128000,
          contextPct: 64,
          isMainRunning: false,
          lastStepIsCompaction: false,
          modelFamily: 'Gemini',
        },
      },
      runningConversations: [
        {
          cascadeId: 'conv-other',
          isMainRunning: true,
          runningSubagentCount: 1,
          mainActivity: { phase: 'waiting' },
          subagents: [{ isRunning: true, liveActivity: { phase: 'waiting' } }],
        },
      ],
      quotas: {
        activePool: {
          poolKey: 'Gemini',
          poolLabel: 'Gemini',
          has5h: true,
          hasWeekly: true,
          remainingPct: 85.2,
          weeklyRemainingPct: 18.4,
          resetTime: '2026-12-26T17:23:12Z',
          weeklyResetTime: '2026-12-27T07:53:15Z',
        },
      },
      settings: { promptCacheFamilyTtlSec: { Gemini: 300 } },
      consumption: {
        presets: {
          today: {
            account: { calls: 42, totalTokens: 15800000, costUsd: 4.25, savedCostUsd: 1.8, cacheHitPct: 88.2 },
          },
        },
      },
    };
    const mockFallback = {
      updatedAtMs: now - 10_000,
      hasWaiting: true,
      waitingCascadeIds: ['conv-other'],
      activeConversation: {
        cascadeId: 'conv-a',
        stepCount: 12,
        latestAnomaly: { primaryKind: 'rate_limit', count: 2, severity: 'warn', totalDelaySec: 15 },
      },
    };
    const norm = bridge.normalizeTelemetrySnapshot(mockBridgePayload, mockFallback, now, 'conv-a');
    assert.equal(norm.source, 'bridge');
    assert.equal(norm.cascadeId, 'conv-a');
    assert.equal(norm.context.totalTokens, 128000);
    assert.equal(norm.context.limitTokens, 200000);
    assert.equal(norm.context.usedPct, 64);
    assert.equal(norm.context.cacheHitPct, 91.5);
    assert.equal(norm.quota.poolKey, 'Gemini');
    assert.equal(norm.quota.minRemainingPct, 18.4);
    assert.equal(norm.waiting.hasWaiting, false, '其他窗口的 waiting 不得串扰当前窗口');
    assert.equal(norm.anomaly.primaryKind, 'rate_limit');
    assert.equal(norm.anomaly.stepCount, 12);
    assert.equal(norm.promptCache.ttlSec, 300);
    assert.equal(norm.promptCache.remainingSec, 45);
    assert.equal(norm.today.calls, 42);

    // 另一窗口 conv-other 作为目标时，hasWaiting 应为 true
    const normOther = bridge.normalizeTelemetrySnapshot(mockBridgePayload, mockFallback, now, 'conv-other');
    assert.equal(normOther.waiting.hasWaiting, true);

    // 畸形输入、NaN、空对象、过期快照安全降级且不抛异常
    const emptyNorm = bridge.normalizeTelemetrySnapshot({}, null, now, '');
    assert.equal(emptyNorm.source, 'snapshot');
    assert.equal(emptyNorm.context.usedPct, null);
    assert.equal(emptyNorm.quota.minRemainingPct, null);
    assert.equal(emptyNorm.waiting.hasWaiting, false);
    const nanNorm = bridge.normalizeTelemetrySnapshot(
      { activeConversation: { context: { totalTokens: NaN, limitTokens: NaN, usedPct: NaN } } },
      { updatedAtMs: now - 900_000, hasWaiting: true, waitingCascadeIds: ['x'] },
      now,
      'x',
    );
    assert.equal(nanNorm.context.usedPct, null);
    assert.equal(nanNorm.waiting.hasWaiting, false);

    // 3. evaluateContextAlert: 79 无 -> 80 warn -> 85 不重 -> 90 critical -> 74 重置 -> 82 重触发 -> 换会话重置
    const ctxState = {};
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 79, totalTokens: 79000 }, 'c1'), null);
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 80, totalTokens: 80000 }, 'c1')?.level, 'warn');
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 85, totalTokens: 85000 }, 'c1'), null);
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 90, totalTokens: 90000 }, 'c1')?.level, 'critical');
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 95, totalTokens: 95000 }, 'c1'), null);
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 74, totalTokens: 74000 }, 'c1'), null);
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 82, totalTokens: 82000 }, 'c1')?.level, 'warn');
    assert.equal(bridge.evaluateContextAlert(ctxState, { usedPct: 81, totalTokens: 81000 }, 'c2')?.level, 'warn');

    // 4. evaluateQuotaAlert: 取双窗小值、逐级升级、按 poolKey 独立去重、回升 > 25 重置
    const qState = {};
    const qLow = bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 85, remainingWeeklyPct: 18, minRemainingPct: 18 });
    assert.equal(qLow?.level, 'low');
    assert.equal(qLow?.action, 'bal_frown');
    assert.equal(bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 80, remainingWeeklyPct: 15, minRemainingPct: 15 }), null);
    const qEmpty = bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 9, remainingWeeklyPct: 15, minRemainingPct: 9 });
    assert.equal(qEmpty?.level, 'empty');
    assert.equal(qEmpty?.action, 'bal_empty');
    const qZero = bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 0, remainingWeeklyPct: 15, minRemainingPct: 0 });
    assert.equal(qZero?.level, 'zero');
    assert.equal(qZero?.action, 'bal_zero');
    // 另一个 pool 独立触发
    const qClaude = bridge.evaluateQuotaAlert(qState, { poolKey: 'Claude', poolLabel: 'Claude', remaining5hPct: 19, remainingWeeklyPct: 80, minRemainingPct: 19 });
    assert.equal(qClaude?.level, 'low');
    // Gemini 回升至 26% 重置后可再次触发
    assert.equal(bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 26, remainingWeeklyPct: 30, minRemainingPct: 26 }), null);
    assert.equal(bridge.evaluateQuotaAlert(qState, { poolKey: 'Gemini', poolLabel: 'Gemini', remaining5hPct: 18, remainingWeeklyPct: 30, minRemainingPct: 18 })?.level, 'low');

    // 5. evaluatePromptCacheAlert & computePromptCacheAlarmDelayMs
    const pcState = {};
    assert.equal(bridge.evaluatePromptCacheAlert(pcState, { ttlSec: 0, remainingSec: 40, contextTokens: 150000, contextPct: 50, isMainRunning: false, lastStepIsCompaction: false, lastTouchMs: now - 1000, cycleKey: 'c1:1' }), null);
    assert.equal(bridge.computePromptCacheAlarmDelayMs({ ttlSec: 0, lastTouchMs: now - 1000, contextTokens: 150000, contextPct: 50, isMainRunning: false, lastStepIsCompaction: false }, now), null);
    const pcHit = bridge.evaluatePromptCacheAlert(pcState, norm.promptCache);
    assert.equal(pcHit?.level, 'expiring');
    assert.equal(bridge.evaluatePromptCacheAlert(pcState, norm.promptCache), null, '同一 cycleKey 不重复提醒');
    const delayMs = bridge.computePromptCacheAlarmDelayMs(
      { ttlSec: 300, lastTouchMs: now - 120_000, contextTokens: 120000, contextPct: 40, isMainRunning: false, lastStepIsCompaction: false },
      now,
    );
    assert.equal(delayMs, 120_000);

    // 6. advanceRestTracker: 活跃满 45m 后空闲触发；间隔 >= 10m 重置起点
    const restState = {};
    const t0 = 1_700_000_000_000;
    for (let m = 0; m <= 46; m += 5) {
      assert.equal(bridge.advanceRestTracker(restState, true, t0 + m * 60_000, 45), null);
    }
    const restEvt = bridge.advanceRestTracker(restState, false, t0 + 47 * 60_000, 45);
    assert.equal(restEvt?.level, 'rest');
    assert.equal(restState.streakStartMs, null);
    // 间隔 >= 10m 重置起点
    assert.equal(bridge.advanceRestTracker(restState, true, t0 + 50 * 60_000, 45), null);
    assert.equal(bridge.advanceRestTracker(restState, true, t0 + 65 * 60_000, 45), null);
    assert.equal(restState.streakStartMs, t0 + 65 * 60_000);

    // 7. evaluateDailyReportTrigger: 20:59 不触发 -> 21:05 空闲触发一次 -> 同日不重 -> 次日 21:00 触发
    const dailyState = {};
    const dBefore = new Date(2026, 11, 26, 20, 59, 0).getTime();
    const dReady = new Date(2026, 11, 26, 21, 5, 0).getTime();
    const dNext = new Date(2026, 11, 27, 21, 1, 0).getTime();
    assert.equal(bridge.evaluateDailyReportTrigger(dailyState, norm.today, false, dBefore, 21), null);
    assert.equal(bridge.evaluateDailyReportTrigger(dailyState, norm.today, true, dReady, 21), null);
    const rep1 = bridge.evaluateDailyReportTrigger(dailyState, norm.today, false, dReady, 21);
    assert.equal(rep1?.level, 'daily_report');
    assert.equal(bridge.evaluateDailyReportTrigger(dailyState, norm.today, false, dReady + 60_000, 21), null);
    const rep2 = bridge.evaluateDailyReportTrigger(dailyState, norm.today, false, dNext, 21);
    assert.equal(rep2?.level, 'daily_report');

    // 8. pickUsageStatusAction 与文案格式化
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 92 }, quota: { minRemainingPct: 80 } }), 'work_error');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 0 } }), 'bal_zero');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 8 } }), 'bal_empty');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 18 } }), 'bal_frown');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 85 } }), 'bal_full');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 65 } }), 'bal_jingling');
    assert.equal(bridge.pickUsageStatusAction({ context: { usedPct: 40 }, quota: { minRemainingPct: 45 } }), 'bal_normal');

    assert.equal(bridge.formatCompactTokens(128400), '128.4K');
    assert.equal(bridge.formatCompactTokens(15800000), '15.8M');

    const statusText = bridge.formatStatusBubble(norm, true);
    const reportText = bridge.formatDailyReportBubble(norm.today, true);
    const emojiRe = /\p{Extended_Pictographic}/u;
    assert.match(statusText, /64%/);
    assert.match(statusText, /128\.0K/);
    assert.match(statusText, /85%/);
    assert.match(statusText, /18%/);
    assert.ok(!emojiRe.test(statusText), `状态气泡不得包含 Emoji: ${statusText}`);
    assert.match(reportText, /42/);
    assert.match(reportText, /15\.8M/);
    assert.match(reportText, /\$4\.25/);
    assert.ok(!emojiRe.test(reportText), `战报气泡不得包含 Emoji: ${reportText}`);
  });

  await test('boot-pet.cjs 双脚本串联注入表达式与 forceReinject 契约', () => {
    const bootPetMod = require('../tools/boot-pet.cjs');
    assert.equal(typeof bootPetMod.buildInjectionExpression, 'function', 'boot-pet.cjs 应导出 buildInjectionExpression');
    const bridgeSrc = fs.readFileSync(path.join(ROOT, 'core', 'usage-bridge.js'), 'utf8');
    const widgetSrc = fs.readFileSync(path.join(ROOT, 'core', 'pet-widget.js'), 'utf8');
    const expr = bootPetMod.buildInjectionExpression(widgetSrc, 19823, bridgeSrc);
    assert.ok(expr.includes('__agyUsageBridge'), '串联表达式应包含 usage-bridge.js');
    assert.ok(expr.indexOf('__agyUsageBridge') < expr.indexOf('agy-gemini-pet-root'), 'usage-bridge.js 应位于 pet-widget.js 之前');
    // 语法解析校验
    new Function(expr);
    // 验证 install-pet.cjs 调用 bootPet 时开启 forceReinject
    const installSrc = fs.readFileSync(path.join(ROOT, 'tools', 'install-pet.cjs'), 'utf8');
    assert.match(installSrc, /forceReinject:\s*true/);
    const bootSrc = fs.readFileSync(path.join(ROOT, 'tools', 'boot-pet.cjs'), 'utf8');
    assert.match(bootSrc, /__agyGeminiPetCleanup/);
  });

  await test('pet-widget.js 接入 Usage Monitor 双通道查询、本地缓存闹钟与提醒契约', () => {
    const widgetSrc = fs.readFileSync(path.join(ROOT, 'core', 'pet-widget.js'), 'utf8');
    assert.ok(widgetSrc.includes('__AGUsageMonitorBridge'), '应动态读取 window.__AGUsageMonitorBridge');
    assert.ok(widgetSrc.includes('includeSteps=0'), '主通道常规轮询应携带 includeSteps=0');
    assert.ok(widgetSrc.includes('/api/usage-snapshot'), '应具备 /api/usage-snapshot 兜底请求');
    assert.ok(widgetSrc.includes('scope=consumption&range=today'), '应支持今日消费聚合回落请求');
    assert.ok(widgetSrc.includes('computePromptCacheAlarmDelayMs'), '应使用 computePromptCacheAlarmDelayMs 调度本地缓存闹钟');
    assert.ok(widgetSrc.includes('queryUsageStatus'), '应导出 queryUsageStatus 方法');
    assert.ok(widgetSrc.includes('queryDailyReport'), '应导出 queryDailyReport 方法');
    assert.ok(widgetSrc.includes('agp_daily_report_date_v1'), '应持久化每日战报日期键 agp_daily_report_date_v1');
    assert.ok(widgetSrc.includes('force-show'), 'showBubble 应支持 force-show 覆盖零气泡隐藏');
    assert.ok(!widgetSrc.includes('/api/accounts'), '不应继续轮询 /api/accounts');
    assert.ok(!widgetSrc.includes('开启多账号模块后可实时洞察'), '应移除旧多账号模块提示文案');
  });

  await test('pet-widget.js Material Design 3 令牌、无 Emoji 净化与宿主主题同步契约', () => {
    const widgetSrc = fs.readFileSync(path.join(ROOT, 'core', 'pet-widget.js'), 'utf8');
    // MD3 核心 CSS 令牌与规范约束
    assert.ok(widgetSrc.includes('--md-sys-color-surface'), '应定义 --md-sys-color-surface');
    assert.ok(widgetSrc.includes('--md-sys-color-primary'), '应定义 --md-sys-color-primary');
    assert.ok(widgetSrc.includes('--md-sys-color-secondary-container'), '应定义 --md-sys-color-secondary-container');
    assert.ok(widgetSrc.includes('color-mix(in oklab'), '应使用 color-mix(in oklab, ...) 派生阶梯色');
    assert.ok(widgetSrc.includes('prefers-reduced-motion'), '应支持 prefers-reduced-motion');
    assert.ok(widgetSrc.includes('forced-colors: active'), '应支持 forced-colors: active');
    assert.ok(widgetSrc.includes('tabular-nums'), '数字排版应启用 tabular-nums');
    assert.ok(widgetSrc.includes('.agp-bubble.force-show'), '应定义 .agp-bubble.force-show');
    assert.ok(widgetSrc.includes('syncHostThemeTokens'), '应实现 syncHostThemeTokens 同步宿主皮肤配色');
    assert.ok(widgetSrc.includes('role="switch"'), '开关控件应具备 role="switch" 语义');

    // 禁止项
    assert.ok(!widgetSrc.includes('transition: all'), '禁止使用 transition: all');
    assert.ok(!widgetSrc.includes('in oklch'), '禁止使用 Chromium 易偏红的 color-mix(in oklch, ...)');
    assert.ok(!widgetSrc.includes('content: "✦"'), '禁止保留气泡顶部星形伪元素');
    assert.ok(!widgetSrc.includes('agp-m-aff'), '应移除粉色好感度角标 agp-m-aff');

    // 3 个 MD3 Tab 标题与无 Emoji 净化校验
    assert.ok(widgetSrc.includes('动作与查询'), '应包含 Tab: 动作与查询');
    assert.ok(widgetSrc.includes('随机动作池'), '应包含 Tab: 随机动作池');
    assert.ok(widgetSrc.includes('联动与外观'), '应包含 Tab: 联动与外观');
    const emojiRe = /\p{Extended_Pictographic}/u;
    assert.ok(!emojiRe.test(widgetSrc), 'pet-widget.js 源码不应包含任何 Emoji 字符');
    assert.ok(!widgetSrc.includes('·'), 'pet-widget.js 源码不应包含中点分隔符');
    const bridgeSrc = fs.readFileSync(path.join(ROOT, 'core', 'usage-bridge.js'), 'utf8');
    assert.ok(!bridgeSrc.includes('·'), 'usage-bridge.js 源码不应包含中点分隔符');
    assert.ok(widgetSrc.includes('agp-affinity-pill'), '标题栏应保留 MD3 好感度胶囊');
    assert.ok(widgetSrc.includes('agp-count-pill'), '数量计数应使用统一 MD3 胶囊样式');
    assert.ok(widgetSrc.includes('data-agp-num="ctxWarnPct"'), '上下文快满提醒应支持自定义数值');
    assert.ok(widgetSrc.includes('data-agp-num="quotaLowPct"'), '额度偏低提醒应支持自定义数值');
    assert.ok(widgetSrc.includes('data-agp-num="restInterval"'), '休息提醒间隔应支持自定义数值');
    assert.ok(widgetSrc.includes('data-agp-time="reportTime"'), '战报播报时间应支持分钟级选择');
    assert.ok(widgetSrc.includes('data-agp-num="randomInterval"'), '随机触发间隔应支持自定义数值');
    assert.ok(widgetSrc.includes("'120s'"), '随机触发间隔应包含 30/60/90/120s 预设');
    assert.ok(widgetSrc.includes('data-agp-opt="vol" min="0"'), '音效音量滑块最低值应为 0');
    assert.ok(widgetSrc.includes('data-agp-opt="todo-time"'), '倒计时待办应使用原生 HH:MM:SS 时间组件');
    assert.ok(widgetSrc.includes('step="1"'), '倒计时时间组件应支持秒级步进');
    assert.ok(widgetSrc.includes('visibility: visible'), '双槽切换应在首帧就绪后 0ms 原子切换避免淡化重影');
    assert.ok(widgetSrc.includes('LOOPING_ACTIONS'), '应区分循环动画与单次自然收尾动画');
    assert.ok(widgetSrc.includes('WORK_LOOP_ACTIONS'), '工作态动画集合应包含写代码与记录动作并播完换挡');
    assert.ok(widgetSrc.includes('deferIfWorkPlaying'), '工作态内部切换应等待当前工作动画播完再切换');
    assert.ok(widgetSrc.includes('bubbleDurationMs'), '气泡时长应与动画完整播放时长解耦');
    assert.ok(widgetSrc.includes('onStageHoverEnter'), '应支持鼠标悬停微弹轻浮与停留互动');
    assert.ok(widgetSrc.includes('handleHeadPet'), '应支持头顶悬停抚摸交互');
    assert.ok(widgetSrc.includes('wakeFromNap'), '应支持休眠打盹与活动惊醒闭环');
    assert.ok(widgetSrc.includes('SUBTLE_IDLE_VARIATIONS'), '应支持待机微动作变奏打破机械循环');
    assert.ok(widgetSrc.includes('FESTIVAL_ACTIONS'), '节日装扮应联动真实节日 WebM 动画映射');
    assert.ok(widgetSrc.includes('getFestivalActionIds'), '应按已安装素材筛选节日专属动画');
    assert.ok(widgetSrc.includes('mediaSwapSeq'), '视频切换应使用递增序号隔离异步竞态');
    assert.ok(widgetSrc.includes('manualOverrideUntil'), '手动点播应避免被工作态刷新立即打断');
    assert.ok(widgetSrc.includes('data-todo-toggle'), '倒计时待办应支持暂停与继续控制');
    assert.ok(widgetSrc.includes('data-todo-reset'), '倒计时待办应支持重置倒计时');
    assert.ok(widgetSrc.includes('syncVisibleTodoCountdowns'), '应支持实时刷新倒计时读数');
    assert.ok(widgetSrc.includes('grid-auto-rows: minmax(34px, auto)'), '动画网格应锁定最小行高防止挤压');
    assert.ok(widgetSrc.includes('flex-shrink: 0'), '面板内容子区段应禁止被 flex 纵向压缩');
  });

  await test('评审修复边界回归测试：跨窗口隔离、快照过期、异常去重、休眠重置与未知家族 TTL', () => {
    const bridge = require('../core/usage-bridge.js');
    const now = new Date(2026, 11, 26, 21, 5, 0).getTime();

    // 1. 缺失或 NaN updatedAtMs 的 fallbackSnapshot 必须视为无效，不误报 waiting
    const missingTsNorm = bridge.normalizeTelemetrySnapshot(
      null,
      { hasWaiting: true, waitingCascadeIds: ['c1'], activeConversation: { cascadeId: 'c1', usedPct: 88 } },
      now,
      'c1',
    );
    assert.equal(missingTsNorm.waiting.hasWaiting, false);
    assert.equal(missingTsNorm.context.usedPct, null);

    // 2. targetCascadeId 为空时不得借用其他窗口 ac.cascadeId 判定 waiting
    const emptyTargetNorm = bridge.normalizeTelemetrySnapshot(
      {
        activeConversation: { cascadeId: 'conv-other', isRunning: true, context: { usedPct: 85, totalTokens: 120000 } },
        runningConversations: [{ cascadeId: 'conv-other', mainActivity: { phase: 'waiting' } }],
      },
      null,
      now,
      '',
    );
    assert.equal(emptyTargetNorm.waiting.hasWaiting, false);

    // 3. targetCascadeId 与 ac.cascadeId 不一致时置空 context 与 promptCache，避免跨窗口告警
    const mismatchNorm = bridge.normalizeTelemetrySnapshot(
      {
        activeConversation: {
          cascadeId: 'conv-other',
          context: { usedPct: 95, totalTokens: 190000 },
          promptCache: { cascadeId: 'conv-other', lastTouchMs: now - 260_000, contextTokens: 190000, contextPct: 95, modelFamily: 'Gemini' },
        },
        quotas: { activePool: { poolKey: 'Gemini', poolLabel: 'Gemini', remainingPct: 72, weeklyRemainingPct: 65 } },
      },
      null,
      now,
      'conv-mine',
    );
    assert.equal(mismatchNorm.context.usedPct, null);
    assert.equal(mismatchNorm.promptCache, null);
    assert.equal(mismatchNorm.quota.minRemainingPct, 65);

    // 4. fallbackAc.latestAnomaly 合并时应使用 fallbackAc.stepCount 而非主通道递增的 ac.stepCount
    const anomNorm = bridge.normalizeTelemetrySnapshot(
      { activeConversation: { cascadeId: 'c1', stepCount: 25 } },
      {
        updatedAtMs: now - 5_000,
        activeConversation: {
          cascadeId: 'c1',
          stepCount: 18,
          latestAnomaly: { primaryKind: 'rate_limit', count: 1, severity: 'warn', totalDelaySec: 5 },
        },
      },
      now,
      'c1',
    );
    assert.equal(anomNorm.anomaly?.stepCount, 18);

    // 5. 未知模型家族默认关闭 Prompt Cache TTL
    assert.equal(bridge.resolvePromptCacheTtlSec({ modelFamily: 'Llama' }, {}), 0);
    assert.equal(bridge.resolvePromptCacheTtlSec({ modelFamily: 'DeepSeek' }, {}), 0);

    // 6. advanceRestTracker 活跃 20m 后休眠 30m 回到空闲不得误报连续工作 50m
    const sleepRest = {};
    const s0 = 1_700_000_000_000;
    bridge.advanceRestTracker(sleepRest, true, s0, 45);
    bridge.advanceRestTracker(sleepRest, true, s0 + 20 * 60_000, 45);
    assert.equal(bridge.advanceRestTracker(sleepRest, false, s0 + 50 * 60_000, 45), null);
    assert.equal(sleepRest.streakStartMs, null);

    // 7. pet-widget.js 前端修复契约校验
    const widgetSrc = fs.readFileSync(path.join(ROOT, 'core', 'pet-widget.js'), 'utf8');
    assert.ok(widgetSrc.includes('positionBubbleSafe(force'), 'positionBubbleSafe 应支持 force 参数');
    assert.ok(widgetSrc.includes('usageWaitingActive'), '应维护 usageWaitingActive 防止子代理 waiting 被 DOM 空闲闪烁清零');
    assert.ok(widgetSrc.includes('snapRes.stale'), 'fetchUsageTelemetry 应过滤过期快照');
    assert.ok(widgetSrc.includes('calc(var(--agp-bubble-alpha'), 'bubbleOpacity 应仅作用于背景色而非整块文字 opacity');
    assert.ok(
      /const fresh = await fetchUsageTelemetry[\s\S]{0,240}prefs\.dndMode/.test(widgetSrc),
      'cacheAlarmTimer 异步返回后应复核 dndMode 与开关状态',
    );
    assert.ok(
      /runUsageBackgroundSync[\s\S]{0,1200}localStorage\.getItem\(DAILY_REPORT_STORAGE_KEY\)/.test(widgetSrc),
      '每日战报评估前应重读 localStorage 防止多窗口重复播报',
    );
    // 8. 自定义上下文/额度告警阈值与分钟级战报生效验证
    const customCtx = {};
    assert.equal(bridge.evaluateContextAlert(customCtx, { usedPct: 69 }, 'cx', 70), null);
    assert.equal(bridge.evaluateContextAlert(customCtx, { usedPct: 72 }, 'cx', 70)?.level, 'warn');
    assert.equal(bridge.evaluateContextAlert(customCtx, { usedPct: 90 }, 'cx', 70)?.level, 'critical');
    const customQuota = {};
    assert.equal(bridge.evaluateQuotaAlert(customQuota, { poolKey: 'Gemini', remaining5hPct: 31, minRemainingPct: 31 }, 30), null);
    assert.equal(bridge.evaluateQuotaAlert(customQuota, { poolKey: 'Gemini', remaining5hPct: 28, minRemainingPct: 28 }, 30)?.level, 'low');
    const minDaily = {};
    assert.equal(bridge.evaluateDailyReportTrigger(minDaily, { calls: 5, totalTokens: 1000, costUsd: 0.1, savedCostUsd: 0 }, false, new Date(2026, 11, 26, 21, 29, 0).getTime(), 21, 30), null);
    assert.equal(bridge.evaluateDailyReportTrigger(minDaily, { calls: 5, totalTokens: 1000, costUsd: 0.1, savedCostUsd: 0 }, false, new Date(2026, 11, 26, 21, 30, 0).getTime(), 21, 30)?.level, 'daily_report');
  });

  console.log(`\n✅ 全部 ${passed} 项回归测试通过！`);
}

run().catch((err) => {
  console.error('\n❌ 回归测试失败:', err);
  process.exit(1);
});
