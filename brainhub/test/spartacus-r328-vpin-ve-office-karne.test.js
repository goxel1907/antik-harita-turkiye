'use strict';
// R2544.328 AÇIK KALANLAR + OFFICE KARNELERİ + YENİ VPIN/ROLL/EMİLİM STRATEJİSİ (MARJ SABİT):
// 1) Yeni strateji zehirliAkisAjani: Easley et al. (2012) VPIN + Roll (1984) etkin makas + Kyle emilim ayrımı; LİDER +1R olasılığı; marj değişmez.
// 2) Erken kısmi kâr canlı koşucu farkı (cikisGolge.erkenKismi) ve son 20 çözülen çıkışta net eksi ise otomatik kapanma (oto-geri alma).
// 3) Office panelinde spBtnErkenKismi anahtarı, spTekCati karne satırları ve #spYeniKarneBox tam tablo derleme + çalışma kontrolü.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const sp = require('../spartacus');

function make1mCandles(closes, { vol = 50000, takerBuyShare = null } = {}) {
  return closes.map((c, i) => {
    const o = closes[Math.max(0, i - 1)];
    return {
      openTime: i * 60000,
      open: o,
      high: Math.max(o, c) * 1.0008,
      low: Math.min(o, c) * 0.9992,
      close: c,
      quoteVolume: vol,
      ...(takerBuyShare === null ? {} : { takerBuyQuote: vol * takerBuyShare }),
      closeTime: i * 60000 + 59999
    };
  });
}

test('R328 (1) VPIN + Roll + Kyle emilim ajanı: emilim tersi, zehirli trend, likidite çekilmesi ve marj dokunulmazlığı', () => {
  assert.equal(sp.R328_VPIN.surum, 'R2544.328');
  assert.equal(sp.zehirliAkisAjani({ candles1m: make1mCandles([100, 101, 102]), side: 'LONG' }).durum, 'VERI_YOK');

  // 1) EMİLİM TERS: Çok güçlü alış saldırısı (buyPct=82%, 25.000 $) var ama fiyat hiç yukarı gitmemiş (-1 bps) → pasif satış duvarı emiyor → SHORT lehte, LONG karşı
  const yatay = make1mCandles(Array.from({ length: 24 }, (_, i) => 100 + (i % 2 ? 0.02 : -0.02)), { takerBuyShare: 0.78 });
  const flowBuyBlocked = {
    available: true,
    windows: {
      '30s': { trades: 45, buyPct: 84, buyQuote: 8400, sellQuote: 1600 },
      '120s': { trades: 160, buyPct: 82, buyQuote: 20500, sellQuote: 4500, priceMoveBps: -1.2 }
    }
  };
  const emShort = sp.zehirliAkisAjani({ candles1m: yatay, takerFlow: flowBuyBlocked, side: 'SHORT' });
  const emLong = sp.zehirliAkisAjani({ candles1m: yatay, takerFlow: flowBuyBlocked, side: 'LONG' });
  assert.equal(emShort.rejim, 'EMILIM_TERS');
  assert.equal(emShort.sinyalYon, 'SHORT');
  assert.equal(emShort.durum, 'EMILIM_LEHTE');
  assert.equal(emLong.durum, 'EMILIM_KARSI');
  assert.ok(emShort.p1R > 0.54 && emLong.p1R < 0.46, `beklenen SHORT p1R>0.54 (${emShort.p1R}), LONG p1R<0.46 (${emLong.p1R})`);
  assert.ok(!('marginUsd' in emShort) && !('marginQuote' in emShort), 'marj alanı çıktıda bulunmaz');

  // 2) ZEHİRLİ TREND: Güçlü bilgili alış akışı (VPIN >= 0.42) + fiyat aynı yönde +28 bps sürüklüyor → LONG lehte
  const ralli = make1mCandles(Array.from({ length: 24 }, (_, i) => 100 + i * 0.25), { takerBuyShare: 0.82 });
  const flowRally = {
    available: true,
    windows: {
      '30s': { trades: 60, buyPct: 79, buyQuote: 15800, sellQuote: 4200 },
      '120s': { trades: 210, buyPct: 77, buyQuote: 46200, sellQuote: 13800, priceMoveBps: 28.5 }
    }
  };
  const ztLong = sp.zehirliAkisAjani({ candles1m: ralli, takerFlow: flowRally, side: 'LONG' });
  const ztShort = sp.zehirliAkisAjani({ candles1m: ralli, takerFlow: flowRally, side: 'SHORT' });
  assert.equal(ztLong.rejim, 'ZEHIRLI_TREND');
  assert.equal(ztLong.durum, 'ZEHIRLI_LEHTE');
  assert.equal(ztShort.durum, 'ZEHIRLI_KARSI');
  assert.ok(ztLong.vpin >= 0.42);
  assert.ok(ztLong.p1R > 0.54 && ztShort.p1R < 0.46);

  // 3) ROLL SPREAD & LİKİDİTE ÇEKİLMESİ: Testere biçimli sert bid-ask sıçraması (negatif seri kovaryans → yüksek Roll bps) + yüksek VPIN
  const testere = make1mCandles(Array.from({ length: 24 }, (_, i) => 100 + (i % 2 === 0 ? 0.35 : -0.35)), { takerBuyShare: 0.88 });
  const rollRes = sp.zehirliAkisAjani({ candles1m: testere, takerFlow: null, side: 'LONG' });
  assert.ok(rollRes.rollBps >= 18, `Roll spread yüksek olmalı: ${rollRes.rollBps}`);
  assert.equal(rollRes.rejim, 'LIKIDITE_CEKILMESI');
  assert.equal(rollRes.p1R, 0.46);
});

test('R328 (2) Erken kısmi kâr canlı koşucu farkı (cikisGolge.erkenKismi) ve 20 çıkışta net eksi ise otomatik kapanma; marj sabit', async () => {
  const now = { t: 1797520000000 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r328-ek-'));
  try {
    // Kullanıcının özel marjı 47.5 $ ve TOP6 marjı 63 $ yazılır → hiçbir zaman değişmez
    sp.writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, marginQuote: 47.5, top6ModelMarj: 63, erkenKismi: true });
    const s = sp.createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'FAKE_KEY', apiSecret: 'FAKE_SECRET' }),
      fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
      transport: {
        async cancelAlgoOrder() { return { ok: true }; },
        async _fetchJson(m, ep) {
          if (ep === '/fapi/v1/userTrades') {
            // 100 adet LONG @ 1.00: 50 adedi @ 1.012 (orderId 501, erken kısmi), kalan 50 adedi @ 1.030 (orderId 502, koşucu kapandı)
            return [
              { id: 1, orderId: 100, side: 'BUY', qty: '100', price: '1.000', realizedPnl: '0', commission: '0.02', time: now.t - 60000 },
              { id: 2, orderId: 501, side: 'SELL', qty: '50', price: '1.012', realizedPnl: '0.60', commission: '0.025', time: now.t - 30000 },
              { id: 3, orderId: 502, side: 'SELL', qty: '50', price: '1.030', realizedPnl: '1.50', commission: '0.025', time: now.t - 1000 }
            ];
          }
          return {};
        }
      }
    });

    const st0 = s.status();
    assert.equal(st0.config.marginQuote, 47.5, 'kullanıcı marjı birebir korunur');
    assert.equal(st0.config.top6ModelMarj, 63, 'kullanıcı TOP6 marjı birebir korunur');
    assert.ok('byGoxel' in st0 && 'byUzama' in st0 && 'byErkenKismi' in st0 && 'byLikidite' in st0 && 'byVpin' in st0, 'tüm yeni karneler status paketinde mevcut');
    assert.equal(st0.cikisGolge.erkenKismi.acik, true);

    // Kapanan bir erken-kısmi lotunu finalize ile doğrula: pPx=1.012, kalanExit=1.030, pQty=50 → fark = (1.012 - 1.030)*50 = -0.90 $
    const fakeLot = {
      id: 'lot328a', mode: 'TEST', sym: 'TESTUSDT', side: 'LONG', setup: 'BREAK_RETEST_15M', lane: 'TOP3_ARENA', top3Arena: true,
      fillType: 'LIMIT', stopBasis: '1M_VURKAC_SWING', entryOrderId: '100', entryPrice: 1.000, initialStopPx: 0.980, stopPx: 1.001, targetPx: 1.040,
      qty: 50, origQty: 100, lotStep: 1, minQty: 1, tickSize: 0.0001, leverage: 12, marginQuote: 47.5, slPct: 0.02,
      openedAt: now.t - 60000, bestPct: 0.032, worstPct: -0.002, curPct: 0.030, curPx: 1.030,
      stopPhase: 'IZ_SUREN', stopMoves: 2, partialDone: true,
      partialOrder: { orderId: 501, reason: 'ERKEN_KISMI_KAR', executedQty: '50', avgPrice: '1.012' },
      erkenKismi: { surum: 'R2544.327', frac: 0.5, bestR: 0.62, curR: 0.60, at: now.t - 30000 },
      vpinAkis: { surum: 'R2544.328', durum: 'EMILIM_LEHTE', rejim: 'EMILIM_TERS', vpin: 0.48, rollBps: 6.2, p1R: 0.58 },
      uzama: { surum: 'R2544.327', durum: 'TAZE', z: 0.4 },
      likiditeKaldirac: { surum: 'R2544.327', lev: 12, oncekiLev: 15, sonLev: 12, kucultti: true },
      goxelAgainst: 1,
      status: 'CLOSING'
    };
    s._test.lots.set(fakeLot.id, fakeLot);
    const fin = await s._test.finalize(fakeLot, 'KAR_STOPU');
    assert.equal(fin.ok, true);
    assert.equal(fin.marginQuote, 47.5, 'kapanış kaydında kullanıcı marjı değişmedi');

    const st1 = s.status();
    assert.equal(st1.cikisGolge.erkenKismi.cozulen, 1);
    assert.equal(st1.cikisGolge.erkenKismi.netEtkiUsd, -0.9);
    assert.equal(st1.byErkenKismi.ERKEN_KISMI_ALINDI.n, 1);
    assert.equal(st1.byVpin.VPIN_EMILIM_LEHTE.n, 1);
    assert.equal(st1.byUzama.UZAMA_TAZE.n, 1);
    assert.equal(st1.byLikidite.LIK_KUCULTTU.n, 1);
    assert.equal(st1.byGoxel.GOXEL_KARSI_0_1.n, 1);

    // 19 eksi fark daha eklendiğinde toplam 20 çözülen çıkışta net eksi olduğu için erken kısmi kâr kendiliğinden kapanır
    for (let i = 0; i < 19; i++) {
      s._test.cikisGolge.done.push({ tur: 'ERKEN_KISMI', id: 'ek' + i, sym: 'XUSDT', side: 'LONG', sonuc: 'HEDEF', farkUsd: -0.5, exitAt: now.t });
    }
    assert.equal(s._test.erkenKismiGeriAlmaDenetimi(now.t), true);
    assert.equal(s.status().cikisGolge.erkenKismi.acik, false);
    assert.equal(s.status().config.marginQuote, 47.5, 'otomatik geri alma kullanıcı marjına dokunmaz');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R328 (3) Office HTML derlemesi, spTekCati ve #spYeniKarneBox yeni karne kartlarının hatasız üretimi', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  const i0 = html.indexOf('<script>'), i1 = html.lastIndexOf('</script>');
  assert.ok(i0 > 0 && i1 > i0);
  assert.doesNotThrow(() => new vm.Script(html.slice(i0 + 8, i1), { filename: 'office.html' }), 'office.html script bloğu hatasız derlenmeli');
  assert.ok(html.includes('id="spBtnErkenKismi"'));
  assert.ok(html.includes('id="spYeniKarneBox"'));
  assert.ok(html.includes("wire('spBtnErkenKismi',()=>spSave({erkenKismi:cfg.erkenKismi===false}))"));

  // spTekCati fonksiyonunu izole çalıştır ve yeni karne satırlarının çıktığını doğrula
  const start = html.indexOf('function spTekCati(sp){');
  assert.ok(start > 0);
  let depth = 0, begun = false, end = start;
  for (; end < html.length; end++) {
    if (html[end] === '{') { depth++; begun = true; }
    else if (html[end] === '}') { depth--; if (begun && depth === 0) { end++; break; } }
  }
  const ctx = {
    esc: v => String(v ?? ''),
    seHm: () => '16:40'
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end), ctx);
  const out = ctx.spTekCati({
    zararSiniri: { limitUsd: 30, simdi: { total: 0, realized: 0, unrealized: 0 } },
    cikisGolge: { erkenKismi: { acik: true, cozulen: 3, netEtkiUsd: 4.25, geriAlmaN: 20 } },
    byErkenKismi: { ERKEN_KISMI_ALINDI: { n: 3, netUsd: 8.4 } },
    byLikidite: { LIK_KUCULTTU: { n: 2, netUsd: 3.1 } },
    byGoxel: { GOXEL_KARSI_0_1: { n: 5, netUsd: 6.2 }, GOXEL_KARSI_2PLUS: { n: 4, netUsd: -5.1 } },
    byUzama: { UZAMA_TAZE: { n: 4, netUsd: 5.5 }, UZAMA_GEC_KOVALAMA: { n: 2, netUsd: -3.2 } },
    byVpin: { VPIN_EMILIM_LEHTE: { n: 3, netUsd: 7.8 } },
    vpinSon: { sym: 'SHELLUSDT', LONG: { vpin: 0.49, rollBps: 5.4, rejim: 'EMILIM_TERS' } },
    uzamaSon: { sym: 'SHELLUSDT', LONG: { z: 0.42, durum: 'TAZE' }, SHORT: { z: -0.42, durum: 'TAZE' } }
  });
  assert.match(out, /KÂR KORUMA \(MARJ SABİT\)/);
  assert.match(out, /VPIN \+ Roll Zehirli Akış/);
  assert.match(out, /\+7\.80 \$/);
});
