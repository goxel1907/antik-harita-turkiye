'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const market = require('../market');
const sp = require('../spartacus');

function makeClusteredChartFixture() {
  const baseTs = Date.UTC(2026, 11, 14, 11, 0, 0);
  const candles = [];
  let px = 0.0380;
  for (let i = 0; i < 72; i++) {
    const drift = Math.sin(i * 0.22) * 0.00018 + (i > 48 ? 0.00004 : 0);
    const open = Number(px.toFixed(6));
    const close = Number((px + drift).toFixed(6));
    const high = Number((Math.max(open, close) + 0.00022).toFixed(6));
    const low = Number((Math.min(open, close) - 0.00019).toFixed(6));
    candles.push({
      openTime: baseTs + i * 900000,
      closeTime: baseTs + (i + 1) * 900000 - 1,
      open, high, low, close,
      volume: 150000 + (i % 7) * 42000
    });
    px = close;
  }
  const lastPx = candles[candles.length - 1].close;
  return {
    symbol: 'SHELLUSDT',
    frame: '15m',
    candles,
    analysis: {
      smcContext: {
        dealingRange: {
          low: lastPx * 0.996,
          high: lastPx * 1.004,
          equilibrium: lastPx * 1.0001,
          zone: 'DISCOUNT',
          positionPct: 38
        },
        oteReference: {
          longDiscountZone: { low: lastPx * 0.9985, high: lastPx * 0.9997 },
          shortPremiumZone: { low: lastPx * 1.0005, high: lastPx * 1.0014 }
        },
        fibLevels: {
          retracement: {
            '0.618': lastPx * 0.9995,
            '0.705': lastPx * 0.9989,
            '0.786': lastPx * 0.9983,
            '0.382': lastPx * 1.0003
          }
        }
      },
      orderBlocks: {
        bullish: [
          { side: 'BULL', low: lastPx * 0.9989, high: lastPx * 0.9996, volRel: 2.1, broken: false },
          { side: 'BULL', low: lastPx * 0.9982, high: lastPx * 0.9988, scope: 'INTERNAL', broken: false }
        ],
        bearish: [
          { side: 'BEAR', low: lastPx * 1.0002, high: lastPx * 1.0009, volRel: 1.8, broken: false }
        ]
      },
      recentFairValueGaps: [
        { side: 'BULL', low: lastPx * 0.9991, high: lastPx * 0.9994, ce50: lastPx * 0.99925 },
        { side: 'BEAR', low: lastPx * 1.0004, high: lastPx * 1.0008, ce50: lastPx * 1.0006 }
      ]
    },
    position: {
      side: 'LONG',
      entryPrice: lastPx * 0.9993,
      stopPrice: lastPx * 0.9986,
      takeProfit1: lastPx * 1.0012,
      liquidation: {
        available: true,
        current: true,
        liquidationPrice: lastPx * 0.9970,
        observedAt: Date.now()
      }
    }
  };
}

test('R2544.307 (1) renderTradingViewSvg draws crisp vector SVG with zero overlapping right-rail price callouts and enforces R236 liquidation guard', () => {
  assert.equal(sp.SPARTACUS_VERSION, 'R2544.335-SPARTACUS');
  const fixture = makeClusteredChartFixture();
  const svg = market.renderTradingViewSvg(fixture, 'annotated', { position: fixture.position });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1640" height="810"/);
  assert.match(svg, /SHELL\/USDT/);
  assert.match(svg, /15 dk/);

  // Extract all right-rail callout card y coordinates (height="26" rx="6")
  const ys = [...svg.matchAll(/<rect x="\d+(?:\.\d+)?" y="(\d+(?:\.\d+)?)" width="\d+(?:\.\d+)?" height="26" rx="6"/g)]
    .map(m => Number(m[1]));
  assert.ok(ys.length >= 10, `expected >= 10 callout cards on right rail, got ${ys.length}`);
  for (let i = 1; i < ys.length; i++) {
    const gap = ys[i] - ys[i - 1];
    assert.ok(gap >= 29.5, `callout cards ${i - 1} (y=${ys[i - 1]}) and ${i} (y=${ys[i]}) overlapped: delta=${gap}`);
  }

  // R236 guard: stale/unverified liquidation price must not be plotted as verified callout
  const staleFixture = makeClusteredChartFixture();
  staleFixture.position.liquidation = { available: true, current: false, liquidationPrice: 0.0312, observedAt: Date.now() - 600000 };
  const svgStale = market.renderTradingViewSvg(staleFixture, 'annotated', { position: staleFixture.position });
  assert.doesNotMatch(svgStale, /0\.0312/);
});

test('R2544.307 (2) Office Dashboard Tek Çatı SPARTACUS cards: vector chart format=svg, 5-lobe brain animation, live office floor, EV funnel & autopsy charts', () => {
  const htmlPath = path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html');
  const serverPath = path.join(__dirname, '..', 'server.js');
  const officeSrvPath = path.join(__dirname, '..', 'office-dashboard', 'office-server.js');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const srv = fs.readFileSync(serverPath, 'utf8');
  const offSrv = fs.readFileSync(officeSrvPath, 'utf8');

  // 1. Server & Office Server vector SVG chart contract
  assert.match(srv, /renderTradingViewSvg/);
  assert.match(offSrv, /OFFICE_VERSION = '2\.5\.285-R2544\.335-JEV-Brain'/);
  assert.match(offSrv, /get\('format'\)\s*===\s*'svg'/);

  // 2. Full <script> syntax compilation check + Active vs unused card rules in office.html
  const scriptOpen = html.indexOf('<script>');
  const scriptClose = html.lastIndexOf('</script>');
  assert.ok(scriptOpen > 0 && scriptClose > scriptOpen, 'office.html script block present');
  assert.doesNotThrow(() => new vm.Script(html.slice(scriptOpen + 8, scriptClose), { filename: 'office.html' }));
  assert.match(html, /<body class="sp-tek-cati">/);
  assert.match(html, /body\.sp-tek-cati #anlikCard/);
  assert.match(html, /source=spartacus&format=svg/);
  assert.match(html, /id="spTv1m"/);
  assert.match(html, /id="spTv1h"/);
  assert.match(html, /id="spTv4h"/);

  // 3. Extract and execute the new SPARTACUS visual helper functions in a sandboxed VM
  const extractFn = (name) => {
    const start = html.indexOf(`function ${name}(`);
    assert.ok(start > 0, `missing function ${name}`);
    let depth = 0, begun = false, i = start;
    for (; i < html.length; i++) {
      const ch = html[i];
      if (ch === '{') { depth++; begun = true; }
      else if (ch === '}') {
        depth--;
        if (begun && depth === 0) return html.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };

  const sandbox = {
    SP_TV: { sym: 'SHELLUSDT', tf: '15m', mode: 'annotated', z: 1, x: 0, y: 0 },
    SP_SETUP_TR: { BREAK_RETEST_15M: '15m Kırılım + Geri Test', SWEEP_RECLAIM: 'Gerçek Fraktal SFP Süpürme' },
    SP_WHY_TR: { KAR_STOPU: 'kâr stopu', ERKEN_IPTAL: 'erken iptal (+0,2R görmeden −0,5R)', BASABAS: 'başabaş' },
    SP_SKIP_TR: { SPARTACUS_SPREAD_TOO_WIDE: 'spread geniş' },
    SP_DEC_DETAIL_TR: { EVIDENCE: 'JEV Komutanı kanıtları inceledi; teyit bekleniyor.' },
    esc: v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmtTime: () => '14:05',
    spDurTr: () => '8 dk 42 sn',
    spFmtPx: v => Number.isFinite(Number(v)) ? String(Number(v)) : '—',
    spFmtUsd: v => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)} $`,
    spFmtR: v => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}R`,
    formatConfidencePct: v => String(Math.round(Number(v || 0) * 100))
  };
  vm.createContext(sandbox);
  for (const fn of ['spBuildLevelLadderHtml', 'spBuildLiveOfficeFloor', 'spBuildBrainLobesHtml', 'spExplainDecisionTr', 'spBuildAutopsyCardsHtml']) {
    vm.runInContext(extractFn(fn), sandbox);
  }

  const sampleSp = {
    mode: 'LIVE',
    armed: true,
    config: { live: true, marginQuote: 40, leverage: 17, maxPositions: 2, liveLossLimitUsd: 30 },
    telemetry: { scans: 42, top3Triggers: 18, setupsFound: 5, goxelChecks: 30, committeeCalls: 14, jevEntryCalls: 9, jevManageCalls: 1, entriesOpened: 3, stopMoves: 7, partialTps: 2, evGate: { passed: 3 } },
    top3Arena: { activeTop3: [{ sym: 'SHELLUSDT', chg24: 24.5 }] },
    committeeTable: { healthy: 5, total: 6 },
    jevLive: { okCalls: 10, calls: 10, remainingUsd: 14.25, quote: 'Kanıt tam, risk kontrollü.' },
    sepetAjan: { long: 'SHELLUSDT', short: 'JOEUSDT' },
    lider: { tur: 88, birlesikBrier: 0.19 },
    erkenIptal: { kesilen: 4, stopOlacakti: 3, hedefeGidecekti: 1, netEtkiUsd: 6.4 },
    stats: { ALL: { n: 443, winPct: 58 } },
    legacy: { top3: 352, zirve5: 0, anlik: 0 },
    bySide: { LONG: { n: 240, netUsd: 38.5 }, SHORT: { n: 203, netUsd: 21.2 } },
    bySetup: { BREAK_RETEST_15M: { n: 120, netUsd: 29.4 }, SWEEP_RECLAIM: { n: 64, netUsd: 19.1 } },
    byStopBasis: { '1M_VURKAC_SWING': { n: 180, netUsd: 33.2 } },
    bySepet: { SEPET_AYNI_YON: { n: 48, netUsd: 14.8 } },
    byLider: { LIDER_ONAY: { n: 52, netUsd: 18.6 } },
    open: [],
    universe: [{ sym: 'SHELLUSDT', price: 0.0383 }],
    lastChart: {
      sym: 'SHELLUSDT',
      price: 0.0383,
      humanChart: {
        orderBlocks: [
          { side: 'BULL', low: 0.0377, high: 0.0379, broken: false },
          { side: 'BEAR', low: 0.0388, high: 0.0391, broken: false }
        ],
        fvg: [{ side: 'BULL', low: 0.0380, high: 0.0381, ce50: 0.03805 }],
        fiboOte: { inOte: true, fib618: 0.03795 },
        moneyZones: { rangeZone: 'DISCOUNT' },
        bos: { m15: 'BULL' }
      }
    },
    recentTrades: [{
      id: 'sp41b6746ab778', sym: 'SHELLUSDT', side: 'LONG', setup: 'BREAK_RETEST_15M',
      stopBasis: '1M_VURKAC_SWING', top3Arena: true, why: 'KAR_STOPU',
      entryAt: '2026-12-14T10:56:00Z', exitAt: '2026-12-14T11:05:00Z', sec: 522,
      entry: 0.03825, exit: 0.03830, mfeR: 0.72, maeR: -0.17, stopMoves: 2, partialDone: false,
      slippageBps: 2.3, p1R: 0.56, evR: 0.18, netUsd: 0.18, rMultiple: 0.04,
      entryReasonTr: 'Top-3 Arena 1dk anlık vurkaç',
      autopsyTr: '+0.61R Başabaş kilidi işlemi zarardan korudu.'
    }],
    recentAutopsies: [{
      id: 'sp41b6746ab778', at: '2026-12-14T11:05:00Z', sym: 'SHELLUSDT', side: 'LONG',
      setup: 'BREAK_RETEST_15M', why: 'KAR_STOPU', netUsd: 0.18, rMultiple: 0.04,
      autopsyTr: '+0.61R Başabaş kilidi işlemi zarardan korudu.'
    }]
  };

  const ladder = sandbox.spBuildLevelLadderHtml(sampleSp);
  assert.match(ladder, /ÜSTTEKİ DİRENÇ/);
  assert.match(ladder, /ALTTAKİ DESTEK/);
  assert.match(ladder, /OTE BÖLGESİNDE/);

  const floor = sandbox.spBuildLiveOfficeFloor(sampleSp, 118.4);
  assert.match(floor, /MERKEZ MASASI: JEV KOMUTAN/);
  assert.match(floor, /Hızlı Ücretsiz Kurul \(~8ms\)/);

  const brain = sandbox.spBuildBrainLobesHtml(sampleSp);
  assert.match(brain, /sp-lobe-path growing/);
  assert.match(brain, /⚡ ŞU AN GELİŞİYOR/);
  assert.match(brain, /KÂR KORUMA/);

  const decTr = sandbox.spExplainDecisionTr({ action: 'SKIP', detail: { evFail: true, evR: 0.01, minEv: 0.05 } });
  assert.match(decTr, /Matematiksel beklenti/);
  const explain=sandbox.spExplainDecisionTr;
  assert.match(explain({detail:{confFail:true,confidence:.04,minConfidence:.42}}),/%4, gereken en az %42/);
  assert.match(explain({detail:{confFail:true,confidence:.04}}),/saklanmamış/);
  assert.match(explain({reason:'SPARTACUS_TRIGGER_CHANGED',detail:{neden:'ISLEM_BAYAT',tradeAgeMs:11881}}),/11881 ms/);
  assert.match(explain({reason:'SPARTACUS_ENTRY_SHIELD_BLOCKED',detail:{noseToOppositeWall:true,goxelConflict:true,gxAgainst:2}}),/duvar.*Goxel.*2/);

  const autoHtml = sandbox.spBuildAutopsyCardsHtml(sampleSp);
  assert.match(autoHtml, /sp-auto-card win/);
  assert.match(autoHtml, /1\. Giriş Tezi:/);
  assert.match(autoHtml, /3\. Çıkış Otopsisi/);
  assert.match(autoHtml, /<svg viewBox="0 0 380 58"/);
});
