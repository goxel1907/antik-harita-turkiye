'use strict';
// R2544.308 cerrahi paket: A (tetik saati), C (plansız aday), D (kalkan karnesi), E (ters trend + tepe uzaklığı + geri alma),
// F (bölünmüş ÇIK), G (Kâr Merdiveni + geri alma), H (kurul 300 ms, komutan postası).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const { createSpartacus, writeConfig } = sp;

function harness(now) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r308-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  const s = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
    transport: { async _fetchJson() { return {}; } }
  });
  return { root, s };
}

test('A: tetik akış yaşı — hizalı saat, kitap ve son işlem tazeliği sırayla', () => {
  const { tetikAkisYasi } = sp;
  assert.equal(tetikAkisYasi(null).neden, 'AKIS_YOK');
  assert.equal(tetikAkisYasi({ available: false }).neden, 'AKIS_YOK');
  assert.equal(tetikAkisYasi({ available: true, ageMs: null }).neden, 'YAS_BILINMIYOR');
  assert.equal(tetikAkisYasi({ available: true, ageMs: -5 }).neden, 'YAS_BILINMIYOR');
  assert.equal(tetikAkisYasi({ available: true, ageMs: 12001 }).neden, 'BAYAT');
  assert.equal(tetikAkisYasi({ available: true, ageMs: 100, asOf: 1000 }).neden, 'KITAP_YAS_BILINMIYOR');
  assert.equal(tetikAkisYasi({ available: true, ageMs: 100, asOf: 1000, bookAsOf: 1200 }).neden, 'SAAT_ANOMALI');
  assert.equal(tetikAkisYasi({ available: true, ageMs: 100, asOf: 10000, bookAsOf: 6000 }).neden, 'KITAP_BAYAT');
  assert.equal(tetikAkisYasi({ available: true, ageMs: 100, asOf: 10000, bookAsOf: 9500, cvdAgeMs: 6000 }).neden, 'ISLEM_BAYAT');
  const ok = tetikAkisYasi({ available: true, ageMs: 100, asOf: 10000, bookAsOf: 9500, cvdAgeMs: 800 });
  assert.equal(ok.ok, true);
  assert.equal(ok.bookAgeMs, 600);
  // finite(null) tuzağı: null yaş 0 sayılmaz.
  assert.equal(tetikAkisYasi({ available: true, ageMs: null, asOf: 10000, bookAsOf: 10000 }).ok, false);
});

test('A: tetik değişim nedeni kodları', () => {
  const { tetikDegisimNedeni } = sp;
  const o = { side: 'SHORT', agent: 'X', trigger: 'Y' };
  assert.equal(tetikDegisimNedeni({ yas: { ok: false, neden: 'KITAP_BAYAT' }, original: o, next: null }), 'KITAP_BAYAT');
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: { triggered: false } }), 'TETIK_YOK');
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: { triggered: true, side: 'LONG' } }), 'YON_DEGISTI');
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: { triggered: true, side: 'SHORT', agent: 'Z', trigger: 'Y' } }), 'AJAN_DEGISTI');
  const nx = { triggered: true, side: 'SHORT', agent: 'X', trigger: 'Y' };
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: nx, extra: true, arenaSignal: { score: 70 } }), 'SKOR');
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: nx, arenaSignal: { score: 90 }, duplicate: true }), 'MUKERRER');
  assert.equal(tetikDegisimNedeni({ yas: { ok: true }, original: o, next: nx, arenaSignal: { score: 90 } }), 'DEGISTI');
});

test('C: geçerli plan — yön, sayı ve stop tarafı', () => {
  const { gecerliPlanVar } = sp;
  assert.equal(gecerliPlanVar(null), false);
  assert.equal(gecerliPlanVar([{ side: 'LONG', px: 1, stopPx: null }]), false, 'null stop 0 sayılmaz');
  assert.equal(gecerliPlanVar([{ side: 'LONG', px: 1, stopPx: 1.01 }]), false, 'LONG stop girişin üstünde olamaz');
  assert.equal(gecerliPlanVar([{ side: 'SHORT', px: 1, stopPx: 0.99 }]), false);
  assert.equal(gecerliPlanVar([{ side: 'SHORT', px: 1, stopPx: 1.02 }]), true);
  assert.equal(gecerliPlanVar([{ side: 'X', px: 1, stopPx: 0.9 }, { side: 'LONG', px: 1, stopPx: 0.98 }]), true);
});

test('E: ters trend kapısı ve tepeye uzaklık', () => {
  const { tersTrendKapisi, tepeUzaklikPct } = sp;
  assert.equal(tersTrendKapisi('SHORT', { '5m': 'UP', '15m': 'UP', '1h': 'MIXED' }), true);
  assert.equal(tersTrendKapisi('SHORT', { '5m': 'UP', '15m': 'UP', '1h': 'DOWN' }), false, '1h lehte ise kapı yok');
  assert.equal(tersTrendKapisi('SHORT', { '5m': 'MIXED', '15m': 'UP', '1h': 'UP' }), false);
  assert.equal(tersTrendKapisi('LONG', { '5m': 'DOWN', '15m': 'DOWN', '1h': 'MIXED' }), true);
  assert.equal(tersTrendKapisi('LONG', { '5m': 'DOWN', '15m': 'DOWN', '1h': 'UP' }), false);
  const now = 10 * 300000;
  const k = [];
  for (let i = 0; i < 25; i++) { const ct = (i + 1) * 300000 - 1; k.push({ openTime: ct - 299999, closeTime: ct, open: 1, high: i === 15 ? 1.25 : 1.05, low: i === 3 ? 0.8 : 0.95, close: 1 }); }
  // Yalnız kapanmış mumlar ve son 20: closeTime < now → ilk 10 mum (i=0..9) kapanmış (now = 3.000.000).
  const closedOnly = k.filter(c => c.closeTime < now);
  assert.equal(closedOnly.length, 10);
  assert.equal(tepeUzaklikPct('SHORT', { '5m': k }, 1.0, now), Math.round((1.05 - 1) / 1.05 * 10000) / 100);
  assert.equal(tepeUzaklikPct('LONG', { '5m': k }, 1.0, now), 25, 'dip 0,8 → %25 yukarıda');
  const later = 30 * 300000;
  assert.equal(tepeUzaklikPct('SHORT', { '5m': k }, 1.0, later), 20, 'son 20 mumda tepe 1,25 → %20 aşağıda');
  assert.equal(tepeUzaklikPct('SHORT', { '5m': [] }, 1.0, now), null);
  assert.equal(tepeUzaklikPct('SHORT', { '5m': k }, null, now), null, 'null fiyat 0 sayılmaz');
});

test('E: kesilenlerin son 30unda 1R isabeti %50 ve üstü ise kapı kendiliğinden kapanır; altı ise açık kalır', () => {
  const now = { t: 1797200000000 };
  const { root, s } = harness(now);
  try {
    const g = s._test.cikisGolge;
    const item = (i, sonuc) => ({ tur: 'TERS_TREND', id: 'tt:X' + i, sym: 'XUSDT', side: 'SHORT', entry: 1, stop: 1.02, target: 0.98, qty: 1, exitAt: now.t - 5 * 3600e3, sonuc, tepeUzaklikPct: 3 });
    for (let i = 0; i < 29; i++) g.done.push(item(i, i < 20 ? 'HEDEF' : 'STOP'));
    assert.equal(s._test.tersTrendGeriAlmaDenetimi(now.t), false, '29 kesim yetmez');
    g.done.push(item(29, 'STOP'));
    // 30 kesimde 20 HEDEF = %66,7 ≥ %50 → kapanır
    assert.equal(s._test.tersTrendGeriAlmaDenetimi(now.t), true);
    assert.equal(g.tersTrendKapali.n, 30);
    assert.equal(g.tersTrendKapali.isabetPct, 66.7);
    const st = s._test.cikisGolgeStatus().tersTrend;
    assert.equal(st.acik, false);
    assert.equal(st.cozulen, 30);
    assert.equal(st.ortTepeUzaklikPct, 3);
    // Kalıcı: aynı veri klasörüyle yeniden açılınca kapalı kalır (dosyaya yazılır).
    s._test.cikisGolgeEkle({ tur: 'MERDIVEN', id: 'kalici', sym: 'X', side: 'LONG', exitAt: now.t });
    const j = JSON.parse(fs.readFileSync(path.join(root, 'data', 'spartacus', 'cikis-golge-karne.json'), 'utf8'));
    assert.equal(j.tersTrendKapali.neden, 'SON_30_KESIMDE_1R_ISABETI_YUKSEK');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  const now2 = { t: 1797200000000 };
  const h2 = harness(now2);
  try {
    const g = h2.s._test.cikisGolge;
    for (let i = 0; i < 40; i++) g.done.push({ tur: 'TERS_TREND', id: 'y' + i, sonuc: i % 3 === 0 ? 'HEDEF' : 'STOP' });
    assert.equal(h2.s._test.tersTrendGeriAlmaDenetimi(now2.t), false, 'son 30da ~%33 isabet → kapı açık kalır');
    assert.equal(g.tersTrendKapali, null);
    // ACIK (4 saatte ikisi de olmadı) isabet hesabına girmez.
    g.done.length = 0;
    for (let i = 0; i < 40; i++) g.done.push({ tur: 'TERS_TREND', id: 'z' + i, sonuc: 'ACIK' });
    assert.equal(h2.s._test.tersTrendGeriAlmaDenetimi(now2.t), false);
  } finally { fs.rmSync(h2.root, { recursive: true, force: true }); }
});

test('F: bölünmüş ÇIK — yalnız HOLD_* seçilip ÇIK toplamı büyük ve lot ≤ −0,20R iken', () => {
  const { cikisCogunlugu } = sp;
  const act = (choice, p, action = 'HOLD') => ({ action, decision: { choice, probabilities: p } });
  const P = { EXIT_STRUCTURE: 0.2, EXIT_EXECUTION: 0.15, EXIT_FLOW: 0.2, HOLD_THESIS: 0.25, HOLD_UNCERTAIN: 0.2 };
  const lot = { curPct: -0.009, slPct: 0.02 };
  const r = cikisCogunlugu(act('HOLD_UNCERTAIN', P), lot);
  assert.ok(r);
  assert.equal(r.exitSum, 0.55);
  assert.equal(r.holdSum, 0.45);
  assert.equal(r.labelArgmax, 'HOLD_THESIS');
  assert.equal(r.curR, -0.45);
  assert.equal(cikisCogunlugu(act('HOLD_UNCERTAIN', P), { curPct: -0.002, slPct: 0.02 }), null, '−0,10R yetmez');
  assert.equal(cikisCogunlugu(act('EXIT_FLOW', P, 'EXIT_NOW'), lot), null, 'zaten çıkış');
  assert.equal(cikisCogunlugu(act('HOLD_THESIS', { ...P, HOLD_THESIS: 0.5 }), lot), null, 'TUT toplamı büyük');
  assert.equal(cikisCogunlugu(act('HOLD_UNCERTAIN', P), { curPct: null, slPct: 0.02 }), null, 'null kâr 0 sayılmaz');
});

test('G: Kâr Merdiveni tabanı ve 30 çıkışta net eksi ise geri alma', () => {
  const { karMerdiveniTabani } = sp;
  assert.deepEqual(karMerdiveniTabani(0.7, 0.014, 0.002), { binding: false, lvlPct: 0.002 });
  const b = karMerdiveniTabani(0.9, 0.018, 0.002);
  assert.equal(b.binding, true);
  assert.ok(Math.abs(b.lvlPct - 0.0108) < 1e-12);
  assert.equal(karMerdiveniTabani(0.9, 0.018, 0.02).binding, false, 'eski seviye zaten yüksek');
  assert.equal(karMerdiveniTabani(null, 0.018, 0.002).binding, false);

  const now = { t: 1797200000000 };
  const { root, s } = harness(now);
  try {
    const g = s._test.cikisGolge;
    for (let i = 0; i < 30; i++) g.done.push({ tur: 'MERDIVEN', id: 'm' + i, sonuc: 'STOP', farkUsd: i < 15 ? 0.4 : -0.5 });
    assert.equal(s._test.merdivenGeriAlmaDenetimi(now.t), true, 'net −1,5 $ → kapanır');
    assert.equal(g.merdivenKapali.netUsd, -1.5);
    assert.equal(s._test.cikisGolgeStatus().merdiven.acik, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('H: settleWithin — 300 ms sınırı, değer ve hata', async () => {
  const { settleWithin, KURUL_BEKLENIYOR } = sp;
  assert.equal(await settleWithin(new Promise(() => {}), 20), KURUL_BEKLENIYOR);
  assert.equal(await settleWithin(Promise.resolve(7), 20), 7);
  assert.equal(await settleWithin(Promise.reject(new Error('x')), 20), null);
  const late = new Promise(r => setTimeout(() => r('GEC'), 40));
  assert.equal(await settleWithin(late, 5), KURUL_BEKLENIYOR);
  assert.equal(await settleWithin(late, 100), 'GEC', 'söz iptal edilmez, sonra okunur');
});

test('H: komutan postası — 15 sn içinde işlenir, eskisi düşer', async () => {
  const now = { t: 1797200000000 };
  const { root, s } = harness(now);
  try {
    assert.equal(s._test.komutanPostasiniIsle(), false, 'posta boş');
    s._test.setCommanderBusy(true);
    const r1 = await s._test.reviewWithCommander({ sym: 'AUSDT', uRow: { sym: 'AUSDT' } });
    assert.equal(r1, false);
    assert.equal(s._test.mailbox().args.sym, 'AUSDT');
    now.t += 1000;
    await s._test.reviewWithCommander({ sym: 'BUSDT', uRow: { sym: 'BUSDT' } });
    assert.equal(s._test.mailbox().args.sym,'AUSDT','FIFO');
    assert.equal(s.status().komutanHiz.postaSayisi,2);
    assert.equal(s.status().telemetry.komutanPostaEzilen||0,0);
    await s._test.reviewWithCommander({sym:'BUSDT',uRow:{sym:'BUSDT'},_postaAt:now.t-5000});
    assert.equal(s.status().telemetry.posta_older,1);
    s._test.setCommanderBusy(false);
    now.t += 16000;
    assert.equal(s._test.komutanPostasiniIsle(), false, '15 sn geçti → düşer');
    assert.equal(s.status().telemetry.komutanMesgulDusen, 2);
    assert.equal(s._test.mailbox(), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('D: kalkan karnesi ve recordForecasts null tuzağı', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r308-d-'));
  try {
    const now = { t: 1797200000000 };
    const st = sp.createShadowAndRegretStore({ dataDir: root, clock: () => now.t });
    const closedAt = 1797199199999;
    st.recordForecasts({ sym: 'AUSDT', closedAt, packedAt: now.t, plans: [{ side: 'LONG', px: 1, stopPx: 0.98 }, { side: 'SHORT', px: 1, stopPx: 1.02 }],
      forecasts: { LONG: 0.55, SHORT: null }, decision: 'APPROVE', chosenSide: 'LONG' });
    assert.deepEqual(st.gateSummary(), {}, 'kapı yazılmadan özet boş');
    // JEV'in vermediği SHORT olasılığı 0 diye karneye yazılmaz → satır yok, kapı da yazılamaz.
    assert.equal(st.setGate('AUSDT', 'SHORT', closedAt, 'TERS_TREND', now.t), false);
    assert.equal(st.setGate('AUSDT', 'LONG', closedAt, 'GIRILDI', now.t), true);
    assert.equal(st.setGate('AUSDT', 'LONG', closedAt, 'GIRILDI', now.t + 1), false, 'başka incelemenin satırına yazılmaz');
    const closed2 = closedAt + 900000;
    st.recordForecasts({ sym: 'AUSDT', closedAt: closed2, packedAt: now.t + 900000, plans: [{ side: 'SHORT', px: 1, stopPx: 1.02 }], forecasts: { SHORT: 0.4 }, decision: 'APPROVE', chosenSide: 'SHORT' });
    assert.equal(st.setGate('AUSDT', 'SHORT', closed2, 'TERS_TREND', now.t + 900000), true);
    const sum = st.gateSummary();
    assert.equal(sum.TERS_TREND.n, 1);
    assert.equal(sum.GIRILDI.n, 1);
    assert.equal(sum.TERS_TREND.cozulen, 0);
    assert.equal(sum.TERS_TREND.isabetPct, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('E/G: kesilen işlem 1 dk mumlarla (imzasız) çözülür; hedef önce → HEDEF, stop önce → STOP', async () => {
  const now = { t: 1797200000000 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r308-k-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  let calls = 0;
  const startMin = Math.floor((now.t - 3600e3) / 60000) * 60000;
  // SHORT 1,00 giriş, stop 1,02, hedef 0,98: 3. dakikada 0,975 → HEDEF. LONG aynı mumlarda stop 0,98'e değer → STOP.
  const bars = [[1.005, 0.995, 1.0], [1.01, 0.99, 0.995], [1.0, 0.975, 0.98], [0.99, 0.97, 0.975]].map(([h, l, c], i) => [startMin + i * 60000, 1, h, l, c]);
  const s = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }), fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
    transport: { async _fetchJson(m, ep, o) { if (ep === '/fapi/v1/klines') { calls++; assert.equal(o.signed, false); return bars; } return {}; } }
  });
  try {
    s._test.cikisGolgeEkle({ tur: 'TERS_TREND', id: 'tt:AUSDT:SHORT:1', sym: 'AUSDT', side: 'SHORT', entry: 1, stop: 1.02, target: 0.98, qty: 1, exitAt: now.t - 3600e3, exitPx: 1, grossUsd: 0, tepeUzaklikPct: 4.2 });
    s._test.cikisGolgeEkle({ tur: 'TERS_TREND', id: 'tt:BUSDT:LONG:1', sym: 'BUSDT', side: 'LONG', entry: 1, stop: 0.98, target: 1.02, qty: 1, exitAt: now.t - 3600e3, exitPx: 1, grossUsd: 0, tepeUzaklikPct: 1.1 });
    assert.equal(s._test.cikisGolgeEkle({ tur: 'TERS_TREND', id: 'tt:AUSDT:SHORT:1', sym: 'AUSDT' }), false, 'aynı kesim iki kez yazılmaz');
    await s._test.cikisGolgeTick(now.t);
    assert.equal(calls, 2);
    const d = s._test.cikisGolge.done;
    assert.equal(d.find(x => x.sym === 'AUSDT').sonuc, 'HEDEF');
    assert.equal(d.find(x => x.sym === 'BUSDT').sonuc, 'STOP');
    const tt = s.status().cikisGolge.tersTrend;
    assert.equal(tt.cozulen, 2);
    assert.equal(tt.son30Isabet, 50);
    assert.equal(tt.ortTepeUzaklikPct, 2.65);
    assert.equal(tt.acik, true, '30 kesim dolmadan kapı açık kalır');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('F uçtan uca: HOLD_UNCERTAIN seçilip ÇIK toplamı büyük ve lot −0,45R → R348 danışma kaydı, çıkış yok (taze fiyatla); bayat fiyatla dokunulmaz', async () => {
  const mk = (now, ms, count = 64) => Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    return { openTime: ot, closeTime: ot + ms - 1, open: 100, high: 100.35, low: 99.65, close: 100, volume: 1200, quoteVolume: 120000 };
  });
  const run = async (fresh) => {
    const nowBase = Date.parse('2026-12-05T14:20:00Z');
    let now = nowBase;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r308-f-'));
    writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 35, leverage: 10, entryMode: 'MARKET' });
    let closedOnExchange = false;
    const s = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
      fetchFrames: async () => ({ '5m': mk(now, 300000), '15m': mk(now, 900000) }),
      fetchBook: async () => ({ bid: 99.55, ask: 99.56, bq: 100, aq: 100 }),
      microstructureOf: async () => ({ available: true, state: 'NEUTRAL' }),
      jevManage: async () => ({ ok: true, called: true, posActions: [{ id: 'lotF', sym: 'SOLUSDT', side: 'LONG', action: 'HOLD', reason: 'THESIS_INTACT',
        decision: { choice: 'HOLD_UNCERTAIN', probabilities: { EXIT_STRUCTURE: 0.2, EXIT_EXECUTION: 0.15, EXIT_FLOW: 0.2, HOLD_THESIS: 0.25, HOLD_UNCERTAIN: 0.2 } } }] }),
      transport: {
        async _fetchJson(_m, p) {
          if (p.endsWith('positionRisk')) return [{ symbol: 'SOLUSDT', positionSide: 'BOTH', positionAmt: closedOnExchange ? '0' : '3.5' }];
          if (p.endsWith('/order')) { closedOnExchange = true; return { orderId: 88, status: 'FILLED', avgPrice: '99.55', executedQty: '3.5' }; }
          if (p.endsWith('userTrades')) return [{ time: now, side: 'BUY', qty: '3.5', price: '100', realizedPnl: '0', commission: '0.1' }, { time: now, side: 'SELL', qty: '3.5', price: '99.55', realizedPnl: '-1.57', commission: '0.1' }];
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 1 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });
    // Giriş 15 dk mumu çok eski: aynı mum tez kilidi devreye girmez.
    const oldClosed = Math.floor(nowBase / 900000) * 900000 - 1 - 4 * 900000;
    s._test.lots.set('lotF', {
      id: 'lotF', sym: 'SOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', qty: 3.5, origQty: 3.5,
      entryPrice: 100, curPx: 99.55, curPct: -0.0045, bestPct: 0.001, worstPct: -0.0045, slPct: 0.01, tpPct: 0.02,
      stopPx: 99, initialStopPx: 99, targetPx: 102, stopAlgoId: 1, stopPhase: 'KORUMA', stopMoves: 0, partialDone: false,
      leverage: 10, marginQuote: 35, hedge: false, openedAt: nowBase - 3 * 3600e3, status: 'OPEN', entryContext: { closed15m: { at: oldClosed } }
    });
    now += 61000;
    s._test.lots.get('lotF').priceAt = fresh ? now - 500 : now - 10000;
    await s.manageTick();
    const out = { tel: s.status().telemetry.cikisCogunlugu || 0, open: s.status().open.length,group:s._test.lots.get('lotF')?.groupReview348,closedOnExchange };
    fs.rmSync(root, { recursive: true, force: true });
    return out;
  };
  const a = await run(true);
  assert.equal(a.tel, 1, 'taze fiyat: bölünmüş ÇIK kaydedilir');
  assert.equal(a.open,1);assert.equal(a.group.effective,'HOLD');assert.equal(a.group.applied,false);assert.equal(a.closedOnExchange,false);
  const b = await run(false);
  assert.equal(b.tel, 0, 'bayat fiyat (10 sn): JEV kararı olduğu gibi kalır');
  assert.equal(b.open, 1);
});
