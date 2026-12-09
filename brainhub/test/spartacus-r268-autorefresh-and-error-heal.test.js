'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSpartacus, writeConfig, SPARTACUS_VERSION } = require('../spartacus');

test('R2544.268 (1) sticky fetchUniverse: TIMEOUT clears automatically after subsequent healthy universe fetch', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.291-SPARTACUS');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r268-heal-'));
  try {
    writeConfig(root, { commanderScan: true, top3IgnitionEnabled: false, test: true, live: false, enabled: true, jevEnabled: false });
    let now = Date.parse('2026-12-07T09:40:00Z');
    let failUniverse = true;
    const sp = createSpartacus({
      root,
      dataDir: path.join(root, 'data'),
      clock: () => now,
      autoTimers: false,
      testMode: () => true,
      armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => {
        if (failUniverse) throw new Error('TIMEOUT');
        return [{ symbol: 'PROMUSDT', tier: 'TOP6', rank: 1, quoteVolume: 85e6, priceChangePercent: 32.5, highPrice: 5.25, lowPrice: 4.10 }];
      },
      fetchFrames: async () => null
    });

    await sp.scanTick();
    assert.equal(sp.status().lastError, 'fetchUniverse: TIMEOUT');

    failUniverse = false;
    now += 20000;
    await sp.scanTick();
    assert.equal(sp.status().lastError, null, 'scanTick must clear stale fetchUniverse error once universe recovers');

    // Also verify top3ArenaTick heals sticky fetchUniverse error
    failUniverse = true;
    now += 20000;
    await sp.scanTick();
    assert.equal(sp.status().lastError, 'fetchUniverse: TIMEOUT');

    failUniverse = false;
    now += 20000;
    await sp.top3ArenaTick();
    assert.equal(sp.status().lastError, null, 'top3ArenaTick must clear stale fetchUniverse error once universe recovers');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.268 (2) APK v9.5.155 source enforces 3.5s live foreground auto-refresh, clutter purge, and scroll retention', () => {
  const apkScriptPath = 'C:\\JEV-Brain\\apk-source\\futures15m_alarm\\v95158_r2544_265_spartacus_bespoke_chart_ui.py';
  const issPath = path.join(__dirname, '..', 'installer', 'jev-brain-setup.iss');
  const apkSrc = fs.readFileSync(apkScriptPath, 'utf8');
  const issSrc = fs.readFileSync(issPath, 'utf8');

  assert.match(apkSrc, /LOCAL_APK_VERSION = "9\.5\.155"/);
  assert.match(apkSrc, /versionName '9\.5\.155-r2544\.268-spartacus-bespoke'/);
  assert.match(apkSrc, /v95158StartAutoSync\(\)/);
  assert.match(apkSrc, /v95158StopAutoSync\(\)/);
  assert.match(apkSrc, /postDelayed\(this, 3500L\)/);
  assert.match(apkSrc, /< 4500L/);
  assert.match(apkSrc, /v95157PurgeLegacyClutter\(\)/);
  assert.match(apkSrc, /svKeep\.scrollTo\(0, keepScrollY\)/);
  assert.match(issSrc, /AppVerName=JEV-Brain SPARTACUS \{#ReleaseTag\}/);
});
