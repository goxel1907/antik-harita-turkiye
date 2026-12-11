'use strict';
// R2544.289 STOP karnesi (kullanıcı onayı 09.12): planın stop türüyle açılmış GERÇEK CANLI işlemlerin karnesi JEV'e kanıt olarak gider;
// aynı stop türünün gölge +1R oranı LİDER'e STOP ajanı olarak girer. Süzgeç / engel değildir (kural 0.11).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const sp = require('../spartacus');
const { prepareDecisionRequest } = require('../jev-decision');
const { expandMarketPacket } = require('../jev-wire-market');

test('R289 gölge satır stop türünü taşır; STOP ajanı aynı stop türünün +1R oranıdır (8 sonuçtan önce susar)', () => {
  const st = sp.createShadowAndRegretStore({});
  const t0 = Date.UTC(2026, 11, 9, 12, 0);
  for (let i = 0; i < 9; i++) {
    const c = t0 + i * 900e3;
    st.recordForecasts({ sym: 'S' + i + 'USDT', closedAt: c, packedAt: c, plans: [{ side: 'LONG', px: 100, stopPx: 99, stopBasis: '15M_ZONE_STRUCTURE' }], forecasts: { LONG: 0.5 }, agents: { LONG: { JEV: 0.5 } } });
    if (i < 7) assert.equal(st.baseRateByStop('15M_ZONE_STRUCTURE'), null);
    st.resolveWithBars('S' + i + 'USDT', [{ openTime: c, closeTime: c + 300e3 - 1, open: 100, high: i % 3 === 0 ? 101.2 : 100.2, low: i % 3 === 0 ? 99.8 : 98.9, close: 100 }]);
  }
  assert.equal(st._rows().shadows[0].stopBasis, '15M_ZONE_STRUCTURE');
  assert.equal(st.baseRateByStop('15M_ZONE_STRUCTURE'), Number(((3 + 1) / (9 + 2)).toFixed(4)));
  assert.equal(st.baseRateByStop('1M_VURKAC_SWING'), null, 'başka stop türü karışmaz');
});

test('R289 SPARTACUS bağlantısı: karne yalnız CANLI işlemlerden; JEV kanıtında agents.stop; LİDER\'de STOP; hiçbir kapıya bağlı değil', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /stopKarneCache = \{ at: now, by: brain\.digest\('LIVE'\)\.byStopBasis \|\| \{\} \}/);
  assert.match(src, /const stP = alphaStore\.baseRateByStop\(plans\.find\(p => p\?\.side === side\)\?\.stopBasis\); if \(stP !== null\) a\.STOP = stP;/);
  assert.match(src, /return Object\.keys\(st\)\.length\?\{stop:st\}:\{\};/);
  assert.doesNotMatch(src, /\b(stopKarnesiOf|stP)\b[^\n]*(block\(|return false)/);
  const jd = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.match(jd, /record\.evidence\.agents\.stop is the STOP scorecard/);
});

test('R289 tavanı aşan komutan paketinde LİDER, SEPET ve STOP kanıtı kırpılmadan JEV\'e ulaşır', () => {
  const coreMarketPacket = { symbol: 'SOLUSDT', coreFrames: { '15m': { available: true, asOf: 1796306399999 } }, levelMap: { counterpart: 'x'.repeat(39000), nearestSupport: 99.7 } };
  const agents = {
    committee: { majority: 'WAIT' },
    sepet: { pick: 'LONG', rank: 1, of: 13, score: 1.25 },
    lider: { tur: 120, isindi: true, ajanlar: [{ id: 'JEV', w: 0.6, brier: 0.246 }, { id: 'KRONOS', w: 0.4, brier: 0.25 }], p1RBirlesik: { LONG: 0.52, SHORT: 0.47 } },
    stop: { LONG: { stopBasis: '15M_ZONE_STRUCTURE', n: 29, winPct: 52, netUsd: 8.31, medR: 0.2751, exBestUsd: 1.63, h1Usd: 2.69, h2Usd: 5.62 } }
  };
  const evidence = { binance: { book: { bid: 99.99, ask: 100.01 } }, office: { leverage: 10 }, agents,
    verifiedResearch: Array.from({ length: 3 }, (_, i) => ({ topic: 'T' + i, summary: 'x'.repeat(2100), keyPoints: ['k'], sourceUrls: ['https://example.com/' + i] })),
    githubReferences: Array.from({ length: 25 }, (_, i) => ({ repo: 'example/r' + i, url: 'https://github.com/example/r' + i })) };
  const result = prepareDecisionRequest({ state: { coreMarketPacket, record: { contract: 'SPARTACUS_COMMANDER_V1', symbol: 'SOLUSDT', executablePlans: { LONG: { px: 100, stopPx: 99.7, tp1R: 100.3 } }, evidence } }, questions: {} });
  assert.equal(result.ok, true, result.diagnostics.blockReason);
  assert.ok(result.diagnostics.bytes <= 48000);
  assert.deepEqual(expandMarketPacket(result.body.state.record.evidence).agents, agents);
});

test('R289 STOP karnesi kısa: iki yön için 600 baytı geçmez (JEV paketi 48 kB tavanında)', () => {
  const k = { stopBasis: '1M_VURKAC_SWING', n: 99, winPct: 44, netUsd: -16.33, medR: -0.2039, exBestUsd: -64.97, h1Usd: 43.91, h2Usd: -60.24 };
  assert.ok(Buffer.byteLength(JSON.stringify({ stop: { LONG: k, SHORT: { ...k, stopBasis: '15M_ZONE_STRUCTURE' } } })) < 600);
});
