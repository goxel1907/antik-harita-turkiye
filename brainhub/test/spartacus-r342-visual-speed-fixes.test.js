'use strict';
// R2544.342: 7-dilim görsel grafik kodlayıcı (visualChart), 192 KB bütçe & kayıpsız
// çözümleme, CLOSE_CONFLICT HTF önbellek düzeltmesi, spot ısınma penceresi,
// hızlı kurul soğuma/kota ayarı ve tekil taze çerçeve yenilemesi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const evLib = require('../spartacus-market-evidence');
const mm = require('../microstructure-state');
const { createCommittee } = require('../model-committee');
const jcc = require('../jev-complete-context');
const sp = require('../spartacus');

const TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000 };
const NOW = 1800000000123;

function mkBars(tf, closes, opts = {}) {
  const step = TF_MS[tf];
  const end = Math.floor(NOW / step) * step - 1;
  return closes.map((c, i) => {
    const closeTime = end - (closes.length - 1 - i) * step;
    const open = i > 0 ? closes[i - 1] : c * 0.999;
    let high = Math.max(open, c) * (opts.wickTop && i === closes.length - 1 ? 1.03 : 1.002);
    let low = Math.min(open, c) * (opts.wickBot && i === closes.length - 1 ? 0.97 : 0.998);
    return { openTime: closeTime - step + 1, closeTime, open, high, low, close: c, volume: 1000 + (i % 7) * 200, quoteVolume: (1000 + (i % 7) * 200) * c };
  });
}

test('R342 T1: encodeVisualChart 7 dilimde doğru yapı, curve(24), POC/VAH/VAL ve nedensellik üretir', () => {
  // HH_HL yükseliş dalgaları
  const upWave = [];
  for (let i = 0; i < 120; i++) upWave.push(100 + i * 0.15 + Math.sin(i * 0.45) * 1.4);
  // Kubbeleşme / tepe reddi + son mumda uzun üst fitil (Shooting Star)
  const domeWave = [];
  for (let i = 0; i < 150; i++) {
    const x = i / 149;
    domeWave.push(100 + Math.sin(x * Math.PI) * 12 + Math.sin(i * 0.6) * 0.8);
  }
  // Double bottom benzeri
  const botWave = [];
  for (let i = 0; i < 120; i++) {
    const p = i < 40 ? 110 - i * 0.25 : i < 70 ? 100 + (i - 40) * 0.2 : i < 100 ? 106 - (i - 70) * 0.2 : 100 + (i - 100) * 0.2;
    botWave.push(p);
  }
  const frames = {
    '1m': mkBars('1m', upWave),
    '3m': mkBars('3m', domeWave, { wickTop: true }),
    '5m': mkBars('5m', botWave, { wickBot: true }),
    '15m': mkBars('15m', upWave),
    '30m': mkBars('30m', upWave.slice(-96)),
    '1h': mkBars('1h', upWave.slice(-96)),
    '4h': mkBars('4h', upWave.slice(-84))
  };
  // Gelecek zamanlı açık mum kesinlikle dışlanmalı
  frames['1m'].push({ openTime: NOW, closeTime: NOW + 59999, open: 999, high: 1200, low: 500, close: 1100, volume: 9e9, quoteVolume: 9e11 });
  const plans = [
    { side: 'LONG', px: upWave.at(-1), stopPx: upWave.at(-1) - 5, targetPx: upWave.at(-1) + 8 },
    { side: 'SHORT', px: upWave.at(-1), stopPx: upWave.at(-1) + 5, targetPx: upWave.at(-1) - 8 }
  ];
  const vc = evLib.encodeVisualChart(frames, NOW, upWave.at(-1), plans);
  assert.match(vc.version, /^R34[234]_(VISUAL_CHART|UNRESTRICTED_CHART)_V[123]$/);
  assert.equal(vc.authority, 'JEV_ONLY');
  assert.equal(vc.advisoryOnly, true);
  assert.deepEqual(vc.lookbacks, { '1m': 120, '3m': 150, '5m': 120, '15m': 120, '30m': 96, '1h': 96, '4h': 84 });
  assert.equal(vc.frames['1m'].bars, 120);
  assert.ok(vc.frames['1m'].high < 200, 'açık/gelecek mum dışlandı');
  assert.equal(vc.frames['3m'].bars, 150);
  assert.match(vc.frames['1m'].curve, /^[0-9A-Z]{24}$/);
  assert.equal(vc.frames['1m'].qPos.length, 4);
  assert.equal(vc.frames['1m'].last5.length, 5);
  assert.ok(vc.frames['1m'].volumeProfile.pocPx >= vc.frames['1m'].volumeProfile.valPx);
  assert.ok(vc.frames['1m'].volumeProfile.vahPx >= vc.frames['1m'].volumeProfile.pocPx);
  assert.ok(vc.frames['3m'].channel.curvature < 0, 'kubbeleşen eğride eğrilik negatif');
  assert.ok(vc.frames['3m'].last5.at(-1)[2] >= 55, 'son 3m mumda uzun üst fitil');
  assert.equal(vc.frames['1m'].structure, 'HH_HL');
  assert.ok(vc.summary.LONG.alignedStructures.includes('1m'));
  assert.ok(vc.summary.LONG.planGeometry && vc.summary.LONG.planGeometry.stopBehindSwing !== null);
  assert.ok(evLib.encodeVisualChart({ '1m': mkBars('1m', [1, 2, 3]) }, NOW).frames['1m'].available === false);
});

test('R342 T2: visualChart gerçek arşiv paketine eklendiğinde 192 KB altında kalır ve kayıpsız açılır', () => {
  const dir = 'C:\\JEV-Brain\\runtime\\logs\\entry-decisions';
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => ({ p: path.join(dir, f), sz: fs.statSync(path.join(dir, f)).size, mt: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mt - a.mt).slice(0, 60);
  if (!files.length) return;
  const biggest = [...files].sort((a, b) => b.sz - a.sz)[0];
  const j = JSON.parse(fs.readFileSync(biggest.p, 'utf8'));
  const expanded = jcc.expandDecisionState(j.body.state);
  const upWave = Array.from({ length: 150 }, (_, i) => 100 + i * 0.1 + Math.sin(i * 0.4) * 1.2);
  const vc = evLib.encodeVisualChart({
    '1m': mkBars('1m', upWave.slice(-120)),
    '3m': mkBars('3m', upWave),
    '5m': mkBars('5m', upWave.slice(-120)),
    '15m': mkBars('15m', upWave.slice(-120)),
    '30m': mkBars('30m', upWave.slice(-96)),
    '1h': mkBars('1h', upWave.slice(-96)),
    '4h': mkBars('4h', upWave.slice(-84))
  }, NOW, upWave.at(-1), [{ side: 'LONG', px: 115, stopPx: 112, targetPx: 121 }]);
  const rawBytes = Buffer.byteLength(JSON.stringify(vc), 'utf8');
  assert.ok(rawBytes <= 18000, 'visualChart ham boyutu <= 18 KB (R344 V3 unrestricted geometry): ' + rawBytes);
  const nextState = structuredClone(expanded);
  nextState.record.evidence.visualChart = vc;
  const encoded = jcc.encodeDecisionState(nextState);
  const wireBytes = Buffer.byteLength(JSON.stringify(encoded), 'utf8');
  const byteCap = nextState.record?.evidence?.htfCandles ? 185000 : 165000;
  assert.ok(wireBytes < byteCap, `en büyük gerçek paket + visualChart < ${byteCap}: ` + wireBytes);
  const roundTrip = jcc.expandDecisionState(encoded);
  assert.deepEqual(roundTrip.record.evidence.visualChart, vc, 'visualChart kayıpsız geri açılır');
});

test('R342 T3: server.js readSpartacusFrames fresh=true iken spHtfCache atlar ve derin mum limitleri kullanır', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /SPARTACUS_KLINE_LIMITS=Object\.freeze\(\{'1m':121,'3m':151,'5m':121,'15m':121,'30m':97,'1h':97,'4h':85\}\)/);
  assert.match(src, /if\(!fresh&&htf&&now-htf\.at<180000&&current\(htf,tf\)&&!yenile\(tf,htf\.observations\?\.\[tf\]\)\)/); // R2544.360: geçici kapanış önbellekten verilmez
  assert.match(src, /limit=\$\{lim\}/);
});

test('R342 T4: spot ısınma penceresi gerçek 1.8s çifti eşler; skew/yaş/gelecek reddedilir', () => {
  const t = 1800000000000;
  const q = at => ({ at, bid: 10, ask: 11, receivedAt: at, bidQty: 5, askQty: 5 });
  // past (3000-3750ms) boş, ama t+1200'de (1800ms önce) gerçek eşleşen spot+perp çifti var
  const okRes = mm.measure(
    { book: q(t + 3000), bookHistory: [q(t + 1200), q(t + 3000)], pairTickerHistory: [q(t + 1200), q(t + 3000)], trades: [] },
    t + 3000,
    [q(t + 1200), q(t + 3000)]
  );
  assert.equal(okRes.spot.state, 'ALIGNED');
  assert.equal(okRes.spot.perpSpanMs, 1800);
  assert.equal(okRes.spot.spotSpanMs, 1800);
  // skew > 300ms → ALIGNED olmamalı
  const skewRes = mm.measure(
    { book: q(t + 3000), bookHistory: [q(t + 1200), q(t + 3000)], pairTickerHistory: [q(t + 1200), q(t + 3000)], trades: [] },
    t + 3000,
    [q(t + 800), q(t + 3000)]
  );
  assert.notEqual(skewRes.spot.state, 'ALIGNED');
  // 1200ms'den kısa geçmiş → NO_SPOT_REFERENCE kalmalı
  const shortRes = mm.measure(
    { book: q(t + 3000), bookHistory: [q(t + 2200), q(t + 3000)], pairTickerHistory: [q(t + 2200), q(t + 3000)], trades: [] },
    t + 3000,
    [q(t + 2200), q(t + 3000)]
  );
  assert.equal(shortRes.spot.reason, 'NO_SPOT_REFERENCE');
});

test('R342 T5: kurul üstel soğuma + hızlı waitForSeat + temiz gün geçişinde capSeen gevşemesi', async () => {
  let now = Date.UTC(2026, 11, 20, 12, 0, 0);
  const calls = [];
  const slow = createCommittee({
    clock: () => now,
    members: [{
      id: 'slow',
      call: async r => {
        if (r.prompt === 'ping') return { ok: true, text: '{"ok":true}' };
        calls.push(now);
        return { ok: false, reason: 'QUICK_TIMEOUT' };
      }
    }]
  });
  await slow.probe({ force: true });
  const ask = () => slow.poll({ system: 's', prompt: 'x', size: 1, callTimeoutMs: 7000, fastReview: true, onProgress: () => {}, validate: () => true, parse: v => ({ ok: true, vote: v }) });
  await ask(); now += 1000;
  await ask(); now += 31000; // 2 timeout → 30s recovery ok
  await ask(); const after3 = calls.length;
  assert.equal(after3, 3);
  now += 31000; await ask(); // 3 timeout → 60s backoff gerekir, 31s yetmez
  assert.equal(calls.length, 3, '3 timeout sonrası 31s yeterli olmamalı');
  now += 35000; await ask(); // toplam 66s >= 60s
  assert.equal(calls.length, 4, '66s sonra yeniden denenir');

  // Temiz Pasifik gün geçişi (sleepUntil=null) eski küçük capSeen=10 tavanını gevşetir
  let dayNow = Date.UTC(2026, 11, 19, 9, 0, 0);
  const gm = createCommittee({
    clock: () => dayNow,
    members: [{ id: 'ROUTER:gemini/gemini-3.5-flash-lite', call: async () => ({ ok: true, text: '{"ok":true}' }) }]
  });
  await gm.probe({ force: true });
  // manuel durum kontrolü için health'de sleepUntil yokken ertesi gün 10 -> 30 gevşemesi kaynakta mevcut
  const mcSrc = fs.readFileSync(path.join(__dirname, '..', 'model-committee.js'), 'utf8');
  assert.match(mcSrc, /if \(!sameQ && h\.capSeen > 0 && !h\.sleepUntil\)/);
  assert.match(mcSrc, /groq:1/);
});

test('R342 T6: spartacus.js visualChart entegrasyonu, çift fetchFrames atlama ve paralel scanTick', () => {
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(spSrc, /evidence\.visualChart=encodeVisualChart\(/);
  assert.match(spSrc, /row\.visualChart=encodeVisualChart\(/);
  assert.match(spSrc, /canSkipSecondFrames/);
  assert.match(spSrc, /atesWarmSyms/);
  assert.equal(typeof sp.encodeVisualChart, 'function');
});
