'use strict';
// R2544.279 SEPET JEV'li mod + JEV ↔ KURAL karşılaştırmalı öğrenme (kullanıcı 09.12: "jevi devreye sok, yazı tura yerine veri ile dene";
// "kendi kararı ve jev kararlarını tutsun, karşılaştırıp nedenleri ile öğrensin, jeve benzersiz iletsin, 46kb sınırı kesinlikle aşılmasın,
// her coin için veri benzersiz anlık gidecek").
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const S = require('../sepet'), { createJevClient } = require('../jev-decision.js'), { createAnlikExecutor } = require('../anlik-yurutucu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function jevWith(answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev279-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  const seen = { n: 0 }; const c = createJevClient({ root, apiKey: 'sk-or-v1-' + 'x'.repeat(40), fetchImpl: async (u, o) => { seen.n++; seen.raw = o.body; seen.body = JSON.parse(o.body); return { ok: true, status: 200, text: async () => JSON.stringify({ answers }) }; } });
  return { c, seen };
}
const coin = i => ({ s: 'C' + i + 'USDT', tier: i <= 6 ? 'TOP6' : 'ADAY', rank: i, approach: 'TOP6_LIDER', r1: 3.1, r5: -12.4, r6: -15.2, r15: 40.5, r60: 120.3, flow1: 0.12, flow5: -0.05, flow15: 0.2,
  volSurge: 1.8, oi15: 0.6, fundDay: -0.12, liq5: 0.3, book: 0.15, vol60: 85, chg24: 35.2, dayPos: 0.8, ruleScore: 0.12 });
const lesson = k => ({ rounds: 12, youBetter: 7, ruleBetter: 4, ties: 1, youNetUsd: 5.2, ruleNetUsd: -3.1, byYourReason: { AKIS: { n: 6, youNetUsd: 4, ruleNetUsd: -1, youBetter: 4, ruleBetter: 2 } },
  factGapWhenYouWon: { long: { r6: -120.5, flow5: 0.21 }, short: { r6: 95.2 } }, factGapWhenRuleWon: { long: { r6: 40 }, short: {} },
  recentDecisive: Array.from({ length: k }, (_, i) => ({ t: '12-09T0' + i + ':15', win: i % 2 ? 'JEV' : 'KURAL', you: { L: 'C1USDT', S: 'C2USDT', why: 'AKIS' }, rule: { L: 'C3USDT', S: 'C4USDT' }, youUsd: 2.1, ruleUsd: -1.3 })) });

test('R2544.279 JEV sorusu: her coin bir kez ve anlık verisiyle; AL / SAT / HİÇBİRİ eşit; ders gider; paket 46 kB altında; cevap bacaklara çevrilir', async () => {
  const coins = Array.from({ length: 16 }, (_, i) => coin(i + 1));
  const { c, seen } = jevSeq([{ long: { choice: 'C3' }, short: { choice: 'C5' } }, { long_why: { choice: 'P1', probabilities: { P1: 0.43, BUY: 0.2 } }, short_why: { choice: 'BUY' } }]);
  const r = await c.sovereignSepet({ coins, openLegs: [{ sym: 'C1USDT', side: 'LONG', mode: 'TEST', pnlPct: 0.4, minutes: 7 }], measured: [{ feature: 'GT029', h: 5, n: 98, ic: -0.1, t: -5.2, half1: -0.1, half2: -0.12 }],
    karne: { rule: { canli: { n: 40, net: -9.53 } }, you: {} }, lesson: lesson(5), legUsd: 300 });
  assert.equal(r.ok, true); assert.equal(r.long, 'C3USDT'); assert.equal(r.short, 'C5USDT'); assert.equal(r.whyLong, 'P1'); assert.equal(r.whyShort, 'BUY'); assert.equal(r.whyLongP, 0.43); assert.equal(r.retried, false); assert.equal(seen.n, 2); assert.equal(r.calls, 2);
  const q = seen.bodies[0].questions; assert.deepEqual(Object.keys(q), ['long', 'short'], 'R2544.282: ilk turda yalnız coin seçimi'); assert.deepEqual(Object.keys(q.long.criteria), ['NONE', ...coins.map((_, i) => 'C' + (i + 1))]);
  const rec = seen.bodies[0].state.record; assert.equal(new Set(rec.coins.map(x => x.s)).size, rec.coins.length, 'her coin bir kez'); assert.equal(rec.coins.length, 16);
  assert.equal(rec.coins[0].r6, -15.2); assert.equal(rec.lesson.recentDecisive.length, 5); assert.equal(rec.contract, 'R2544.282_SEPET_JEV');
  const q2 = seen.bodies[1].questions; assert.deepEqual(Object.keys(q2), ['long_why', 'short_why']); assert.ok(!('BELIRSIZ' in q2.long_why.criteria) && !('NO_LEG' in q2.long_why.criteria) && !('reason' in q2), 'belirsiz / bacak yok seçeneği yok');
  assert.match(q2.long_why.instructions, /BUY C3USDT/); assert.match(q2.short_why.instructions, /SELL C5USDT/); assert.deepEqual(seen.bodies[1].state.record.yourChoice, { long: 'C3USDT', short: 'C5USDT' });
  for (const b of seen.bodies) assert.ok(Buffer.byteLength(JSON.stringify(b), 'utf8') <= 47000, 'gönderilen istek ' + Buffer.byteLength(JSON.stringify(b), 'utf8') + ' bayt'); assert.ok(r.requestBytes <= 47000 && r.whyBytes <= 47000);
  const d = seen.bodies[0].state.description; assert.match(d, /no quota/); assert.doesNotMatch(d, /NONE is (correct|expected)|most of the time|usually NONE/i, 'JEV yönlendirilmez (kural 0.11)');
});

test('R2544.279/280 sınır KESİN (47.000 bayt, sistem tavanı 48 kB): büyük ders kırpılır (önce eski dersler); kırpılamayan paket JEV e hiç gitmez', async () => {
  const coins = Array.from({ length: 16 }, (_, i) => coin(i + 1));
  const big = lesson(5); big.recentDecisive.forEach(x => { x.you.why = 'X'.repeat(9400); });
  let { c, seen } = jevWith({ long: { choice: 'NONE' }, short: { choice: 'NONE' }, long_why: { choice: 'NO_LEG' }, short_why: { choice: 'NO_LEG' } });
  let r = await c.sovereignSepet({ coins, lesson: big, measured: [], karne: null });
  assert.equal(r.ok, true); assert.equal(r.long, null); assert.equal(r.short, null, 'HİÇBİRİ geçerli cevap');
  assert.ok(Buffer.byteLength(seen.raw, 'utf8') <= 47000, 'kırpılmış istek ' + Buffer.byteLength(seen.raw, 'utf8')); assert.ok(seen.body.state.record.lesson.recentDecisive.length < 5);
  ({ c, seen } = jevWith({ long: { choice: 'C1' }, short: { choice: 'NONE' }, reason: { choice: 'AKIS' } }));
  const huge = coins.map(x => ({ ...x, approach: 'Y'.repeat(4000) }));
  r = await c.sovereignSepet({ coins: huge, lesson: lesson(5) });
  assert.equal(r.ok, false); assert.equal(r.reason, 'SEPET_PAKET_46KB_ASILDI'); assert.equal(r.called, false); assert.equal(seen.n, 0, 'JEV e istek gitmedi'); assert.ok(r.requestBytes > 47000);
});

// ---- SEPET JEV'li yenileme ----
function fakeTx(box) { const calls = [], pos = {}, trades = []; let aid = 1;
  const fl = s => ({ symbol: s, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000000' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  return { calls, pos, trades, async _fetchJson(m, ep, o = {}) { const P = o.params || {}; calls.push([m, ep]);
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: Object.keys(box.px).map(fl) }; if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false }; if (ep === '/fapi/v1/leverage') return { leverage: Number(P.leverage) };
      if (m === 'POST' && ep === '/fapi/v1/order') { const q = Number(P.quantity), px = box.px[P.symbol]; if (P.reduceOnly === 'true') { const p = pos[P.symbol]; trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(px), realizedPnl: String((px - p.entry) * p.amt), commission: String(q * px * 0.0005), time: box.now }); delete pos[P.symbol]; return { executedQty: String(q), avgPrice: String(px) }; }
        pos[P.symbol] = { amt: P.side === 'BUY' ? q : -q, entry: px }; trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(px), realizedPnl: '0', commission: String(q * px * 0.0005), time: box.now }); return { executedQty: String(q), avgPrice: String(px) }; }
      if (ep === '/fapi/v1/userTrades') return trades.filter(t => t.symbol === P.symbol); if (ep === '/fapi/v3/positionRisk') return Object.entries(pos).map(([s, p]) => ({ symbol: s, positionSide: 'BOTH', positionAmt: String(p.amt) })); return {}; },
    async placeRunnerStop() { return { ok: true, algoId: aid++ }; }, async placeTakeProfit() { return { ok: true, algoId: aid++ }; }, async cancelAlgoOrder() { return { ok: true }; } }; }
function harness(jevDecide, { jev = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet279-')), box = { now: Date.parse('2026-12-09T08:15:05Z'), px: { AUSDT: 100, BUSDT: 50, CUSDT: 20, DUSDT: 10 } };
  S.writeConfig(root, { exec: { test: true, live: false, marginQuote: 30, leverage: 10, jev } });
  const exec = createAnlikExecutor({ transport: fakeTx(box), credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), armed: () => true, testMode: () => true, readExec: () => S.readConfig(root).exec, clock: () => box.now, dataDir: path.join(root, 'data', 'sepet'), autoTimers: false });
  const events = [], sep = S.createSepet({ root, executor: exec, jevDecide, clock: () => box.now, WebSocketImpl: null, fetchImpl: async () => ({ json: async () => [] }), autoTimers: false, journal: (k, s, p) => events.push({ k, p }),
    arena: () => Object.keys(box.px).map((sym, i) => ({ sym, tier: i < 2 ? 'TOP6' : 'ADAY', rank: i + 1, approach: 'X' })) });
  const NF = sep._test.FN.length, snap = () => new Map(Object.entries(box.px).map(([s, c], i) => { const f = new Array(NF).fill(null); f[sep._test.FN.indexOf('GETIRI_5DK')] = (i - 1.5) * 10; f[sep._test.FN.indexOf('GT020')] = (i - 1.5) * 0.2; return [s, { c, f }]; }));
  return { root, box, exec, sep, snap, events };
}
const M = Date.parse('2026-12-09T08:15:00Z');

test('R2544.279 JEV açıkken kararı JEV verir: tek bacak seçerse tek yön açılır (JEV etiketiyle); anlık veri coin başına bir kez gider', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  let got = null; const h = harness(async a => { got = a; return { ok: true, long: 'CUSDT', short: null, reason: 'AKIS', owner: 'JEV', costUsd: 0.002 }; });
  const r = await h.sep.rebalance(M, h.snap());
  assert.equal(r.result, 'TEK_YON_ACIK'); const l = h.exec.list(); assert.equal(l.length, 1); assert.equal(l[0].sym, 'CUSDT'); assert.equal(l[0].side, 'LONG'); assert.equal(l[0].variant, 'JEV');
  assert.equal(got.coins.length, 4); assert.equal(new Set(got.coins.map(c => c.s)).size, 4);
  assert.ok(!('r5' in got.coins[2]) && !('flow5' in got.coins[2]) && !('volSurge' in got.coins[2]), 'R2544.280: türetilebilen alanlar pakette tekrar edilmez');
  assert.equal(h.sep._test.kiyas().pending.facts.CUSDT.r6, 10, 'öğrenme için iç veri korunur (GT020 % → bps)');
  const st = h.sep.status(); assert.equal(st.sonSecim.by, 'JEV'); assert.equal(st.sonSecim.jevReason, 'AKIS'); assert.equal(st.jev.basarili, 1);
  assert.equal(await h.sep.pairGuard(), null, 'JEV in tek yön seçimi tek bacak korumasıyla kapatılmaz');
});

test('R2544.279 JEV cevap veremezse yeni bacak açılmaz, kural (yazı tura) devreye girmez', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const h = harness(async () => ({ ok: false, reason: 'JEV_CREDIT_COOLDOWN' }));
  const r = await h.sep.rebalance(M, h.snap()); assert.equal(h.exec.list().length, 0);
  const st = h.sep.status(); assert.equal(st.sonSecim.reason, 'JEV_CEVAPSIZ'); assert.equal(st.jev.cevapsiz, 1); assert.ok(h.events.some(e => e.k === 'SEPET_JEV_CEVAPSIZ'));
});

test('R2544.279 karşılaştırmalı öğrenme: aynı fiyatlarla kazanan bulunur, kazananın coin verisi farkı (neden) birikir, JEV e kısa ders gider ve kalıcıdır', async () => {
  const h = harness(async () => ({ ok: true, long: null, short: null, reason: 'BELIRSIZ', owner: 'JEV' })); const K = h.sep._test.kiyas();
  for (let i = 0; i < 3; i++) { const t = M + i * 30 * 60000;
    K.pending = { t, jev: { long: 'AUSDT', short: 'BUSDT', reason: 'TERS_DONUS' }, rule: { long: 'BUSDT', short: 'AUSDT' }, px: { AUSDT: 100, BUSDT: 50 },
      facts: { AUSDT: { r6: -50, flow5: 0.1, r15: 0, r60: 0, volSurge: 1, oi15: 0, fundDay: 0, book: 0, liq5: 0 }, BUSDT: { r6: 80, flow5: -0.2, r15: 0, r60: 0, volSurge: 1, oi15: 0, fundDay: 0, book: 0, liq5: 0 } } };
    const snap = new Map([['AUSDT', { c: 102, f: [] }], ['BUSDT', { c: 49, f: [] }]]);
    const res = h.sep.settleKiyas(t + 15 * 60000, snap, 300); assert.equal(res.win, 'JEV'); assert.ok(res.jevNet > 11 && res.jevNet < 12, String(res.jevNet)); assert.ok(res.ruleNet < -12, String(res.ruleNet)); }
  const L = h.sep.lessonForJev(); assert.equal(L.rounds, 3); assert.equal(L.youBetter, 3); assert.equal(L.ruleBetter, 0);
  assert.equal(L.factGapWhenYouWon.long.r6, -130, 'JEV kazandığında AL coini kuralınkinden 130 bps daha az yükselmişti (neden)'); assert.equal(L.factGapWhenYouWon.short.r6, 130);
  assert.equal(L.byYourReason.TERS_DONUS.youBetter, 3); assert.equal(L.recentDecisive.length, 3);
  assert.ok(fs.existsSync(path.join(h.root, 'data', 'sepet', 'kiyas.json')));
  const h2 = S.createSepet({ root: h.root, clock: () => h.box.now, WebSocketImpl: null, autoTimers: false }); assert.equal(h2.lessonForJev().rounds, 3, 'yeniden başlatmada kaybolmaz');
  const st = h.sep.status(); assert.equal(st.kiyas.jevDahaIyi, 3);
});

test('R2544.279 bağlantılar: sunucu JEV i SEPET e bağlar, JEV anahtarı Office ten değişir, kart JEV kararını ve karneyi ayrı gösterir', () => {
  const srv = read('server.js'), osrv = read('office-dashboard/office-server.js'), html = read('office-dashboard/public/office.html'), jd = read('jev-decision.js');
  assert.match(srv, /jevDecide:jev\.sovereignSepet/); assert.match(srv, /\['test','live','jev'\]\.includes\(k\)/); assert.match(osrv, /\['test', 'live', 'jev'\]\.includes\(k\)/);
  assert.match(html, /CANLI • JEV kararı/, 'eski karne satırları arşivde görünür');
  assert.match(jd, /const SEPET_MAX_BYTES=47000;/);
  // R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı; kendi JEV çağrısı ve TEST/CANLI/JEV anahtarı yok, sunucu reddeder
  assert.equal(S.readConfig(fs.mkdtempSync(path.join(os.tmpdir(), 's279c-'))).exec.jev, false, 'SEPET kendi JEV çağrısını yapmaz');
  assert.ok(!html.includes("${sw('live','CANLI')}"), 'SEPET kartında CANLI anahtarı yok');
  assert.match(srv, /SEPET_SPARTACUS_AJANI/); assert.ok(srv.includes('sepetAgent:()=>{try{return sepet.agentView();}catch{return null;}}'));
});

// ---- R2544.280 zengin paket: veri + görüş + öneri, tekrar yok, 47.000 bayt altında ----
const richCoin = i => ({ s: 'C' + i + 'USDT', tier: i <= 6 ? 'TOP6' : 'ADAY', rank: i, approach: 'TOP6_LIDER', sp: { velocity: 1.23, shortGainPct: 4.5, rankJump: 3, ignitionScore: 41, volM: 85.3 },
  p1: Array.from({ length: 15 }, (_, k) => -k * 3), p5: Array.from({ length: 9 }, (_, k) => -40 - k * 7), p15: Array.from({ length: 12 }, (_, k) => -120 - k * 11),
  vol: Array.from({ length: 15 }, () => 1.3), buy: Array.from({ length: 15 }, () => 0.54), oi15: 0.6, fundDay: -0.12, liq5: 0.3, book: 0.15, vol60: 85, chg24: 35.2, dayPos: 0.8, ruleScore: 0.123,
  rv: [[0, 0.0412], [3, -0.0321], [7, 0.0211], [12, 0.0199], [20, -0.0154]], mv: Array.from({ length: 12 }, (_, k) => 0.1234 * k) });
test('R2544.280 gerçek boyutta zengin paket (16 coin, fiyat yolu 4 sa, akış, kuralın gerekçeleri, ölçülmüş değerler, öneriler, ders) 47.000 baytın altında, hepsi bir kez', async () => {
  const coins = Array.from({ length: 16 }, (_, i) => richCoin(i + 1)), ruleFeatures = Array.from({ length: 40 }, (_, k) => 'Q_FEATURE_' + k);
  const measured = Array.from({ length: 12 }, (_, k) => ({ feature: 'GT0' + (20 + k), h: 5, n: 98, ic: -0.09, t: -4.1, half1: -0.09, half2: -0.1 }));
  const views = [{ by: 'RULE', long: 'C2USDT', short: 'C9USDT', basis: 'x' }, { by: 'MEASURED', feature: 'GT029', h: 5, t: -5.2, long: 'C4USDT', short: 'C1USDT', basis: 'negative IC' }];
  const { c, seen } = jevWith({ long: { choice: 'C4' }, short: { choice: 'C1' }, long_why: { choice: 'MEASURED' }, short_why: { choice: 'MEASURED' } });
  const r = await c.sovereignSepet({ coins, measured, ruleFeatures, views, lesson: lesson(5), karne: { rule: { canli: { n: 40, net: -9.53 } } }, openLegs: [{ sym: 'C4USDT', side: 'LONG', mode: 'LIVE', pnlPct: 0.2, minutes: 9 }] });
  assert.equal(r.ok, true); const b = Buffer.byteLength(seen.raw, 'utf8'); assert.ok(b <= 47000 && b > 15000, 'istek ' + b + ' bayt');
  const rec = seen.body.state.record; assert.equal(rec.coins.length, 16); assert.equal(rec.coins[0].p15.length, 12, 'kırpılmadı'); assert.equal(rec.ruleFeatures.length, 40); assert.equal(rec.views.length, 2);
  assert.equal(new Set(rec.ruleFeatures).size, rec.ruleFeatures.length, 'gözlem adları bir kez');
  for (const k of ['r1', 'r5', 'r15', 'r60', 'flow1', 'flow5', 'flow15', 'volSurge']) assert.ok(!(k in rec.coins[0]), k + ' tekrar etmez');
  assert.match(seen.body.state.description, /each fact given once/); assert.match(seen.body.state.description, /opinions to weigh, not orders/);
});
test('R2544.280 motor: fiyat yolu üst üste binmeden (15 + 9 + 12 nokta), son 15 dk hacim/alıcı payı; ölçülmüş ilişki önerisi doğru yönde', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  let got = null; const h = harness(async a => { got = a; return { ok: true, long: null, short: null, reason: 'BELIRSIZ', owner: 'JEV' }; });
  const t0 = M - 300 * 60000; for (const [s, p] of Object.entries(h.box.px)) h.sep._test.KL.set(s, Array.from({ length: 301 }, (_, i) => ({ t: t0 + i * 60000, o: p, h: p, l: p, c: p * (1 + (i - 300) * 0.0001), v: 100 + i, q: 0, V: 60 })));
  await h.sep.rebalance(M, h.snap());
  const c0 = got.coins.find(c => c.s === 'AUSDT'); assert.equal(c0.p1.length, 15); assert.equal(c0.p5.length, 9); assert.equal(c0.p15.length, 12); assert.equal(c0.vol.length, 15); assert.equal(c0.buy.length, 15);
  assert.equal(c0.p1[14], -1, '1 dk önce fiyat 1 bps daha düşüktü'); assert.equal(c0.p5[0], -60); assert.equal(c0.p15[0], -240); assert.ok(Math.abs(c0.buy[14] - 60 / 400) < 0.01);
});

// ---- R2544.281/282 her bacağın nedeni (kullanıcı 09.12: "gerekçe belirsiz olamaz, neden niçin olmalı") ----
// R2544.282: JEV servisi her soruyu ayrı cevaplıyor; neden, seçilen coin adıyla ikinci turda sorulur (R281'de 04:00 turunda iki bacak NO_LEG ile düştü)
function jevSeq(list) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev281-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  const seen = { n: 0, bodies: [] }; const c = createJevClient({ root, apiKey: 'sk-or-v1-' + 'x'.repeat(40), fetchImpl: async (u, o) => { const a = list[Math.min(seen.n, list.length - 1)]; seen.n++; seen.bodies.push(JSON.parse(o.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ answers: a }) }; } });
  return { c, seen };
}
test('R2544.282 neden okunamazsa ikinci tur bir kez daha sorulur, nedenli cevap kabul edilir', async () => {
  const coins = Array.from({ length: 6 }, (_, i) => coin(i + 1));
  const { c, seen } = jevSeq([{ long: { choice: 'C2' }, short: { choice: 'C4' } }, { long_why: { choice: 'NO_LEG' }, short_why: { choice: 'OI' } }, { long_why: { choice: 'BUY' }, short_why: { choice: 'FUND' } }]);
  const r = await c.sovereignSepet({ coins });
  assert.equal(seen.n, 3, 'neden bir kez daha soruldu'); assert.equal(r.ok, true); assert.equal(r.retried, true); assert.equal(r.long, 'C2USDT'); assert.equal(r.short, 'C4USDT');
  assert.equal(r.whyLong, 'BUY'); assert.equal(r.whyShort, 'OI', 'ilk geçerli neden korunur'); assert.deepEqual(r.dropped, []);
});
test('R2544.282 iki kez de nedensizse o bacak açılmaz; nedenli bacak açılır', async () => {
  const coins = Array.from({ length: 6 }, (_, i) => coin(i + 1));
  const { c, seen } = jevSeq([{ long: { choice: 'C2' }, short: { choice: 'C4' } }, { long_why: { choice: '' }, short_why: { choice: 'BOOK' } }]);
  const r = await c.sovereignSepet({ coins });
  assert.equal(seen.n, 3); assert.equal(r.ok, true); assert.equal(r.long, null, 'nedensiz AL bacağı açılmaz'); assert.equal(r.short, 'C4USDT'); assert.equal(r.whyShort, 'BOOK'); assert.deepEqual(r.dropped, ['LONG']);
});
test('R2544.282 tek bacak: yalnız onun nedeni sorulur; HİÇBİRİ cevabında ikinci tur yok', async () => {
  const coins = Array.from({ length: 6 }, (_, i) => coin(i + 1));
  let { c, seen } = jevSeq([{ long: { choice: 'NONE' }, short: { choice: 'C3' } }, { short_why: { choice: 'FUND', probabilities: { FUND: 0.61 } } }]);
  let r = await c.sovereignSepet({ coins });
  assert.equal(seen.n, 2); assert.deepEqual(Object.keys(seen.bodies[1].questions), ['short_why']); assert.equal(r.long, null); assert.equal(r.short, 'C3USDT'); assert.equal(r.whyShort, 'FUND'); assert.equal(r.whyShortP, 0.61); assert.deepEqual(r.dropped, []);
  ({ c, seen } = jevSeq([{ long: { choice: 'NONE' }, short: { choice: 'NONE' } }]));
  r = await c.sovereignSepet({ coins });
  assert.equal(seen.n, 1, 'bacak yoksa neden sorulmaz'); assert.equal(r.ok, true); assert.equal(r.long, null); assert.equal(r.short, null); assert.deepEqual(r.dropped, []);
});
