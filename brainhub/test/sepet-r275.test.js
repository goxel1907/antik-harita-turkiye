'use strict';
// R2544.275 SEPET — göreli güç çifti (kullanıcı 08.12: "yap Alpha101 ve GTJA191", "test yap o zaman sistemde canlı testi başlat";
// kararlar: 1 AL + 1 SAT (hat başına 2 lot), bacak 40 $ × 10x). TEST = CANLI: anlik-yurutucu ile aynı çağrılar; anahtarlar kullanıcıda.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const S = require('../sepet'), AM = require('../alfa-motoru'), { createAnlikExecutor } = require('../anlik-yurutucu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// ---- sahte borsa: sembol başına fiyat; TEST kâğıt / CANLI Binance aynı çağrılar ----
function fakeTx(box, known = ['AUSDT', 'BUSDT', 'CUSDT', 'DUSDT']) {
  const calls = [], pos = {}, trades = []; let aid = 100;
  const fl = s => ({ symbol: s, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000000' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  return { calls, pos, trades,
    async _fetchJson(m, ep, o = {}) { const P = o.params || {}; calls.push([m, ep, { ...P }]);
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: known.map(fl) };
      if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
      if (ep === '/fapi/v1/leverage') return { leverage: Number(P.leverage) };
      if (m === 'POST' && ep === '/fapi/v1/order') { const q = Number(P.quantity), buy = P.side === 'BUY', px = box.px[P.symbol];
        if (P.reduceOnly === 'true') { const p = pos[P.symbol]; if (!p) throw Object.assign(new Error('ReduceOnly Order is rejected.'), { body: { code: -2022 } });
          trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(px), realizedPnl: String((px - p.entry) * p.amt), commission: String(q * px * 0.0005), time: box.now }); delete pos[P.symbol];
          return { orderId: 2, executedQty: String(q), avgPrice: String(px) }; }
        pos[P.symbol] = { amt: buy ? q : -q, entry: px }; trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(px), realizedPnl: '0', commission: String(q * px * 0.0005), time: box.now });
        return { orderId: 1, executedQty: String(q), avgPrice: String(px) }; }
      if (ep === '/fapi/v1/userTrades') return trades.filter(t => t.symbol === P.symbol);
      if (ep === '/fapi/v3/positionRisk') return Object.entries(pos).map(([s, p]) => ({ symbol: s, positionSide: 'BOTH', positionAmt: String(p.amt) }));
      return {}; },
    async placeRunnerStop(a) { calls.push(['STOP', a.symbol, a.side, a.triggerPrice]); return { ok: true, algoId: aid++ }; },
    async placeTakeProfit(a) { calls.push(['TP', a.symbol, a.side, a.triggerPrice]); return { ok: true, algoId: aid++ }; },
    async cancelAlgoOrder(a) { calls.push(['CANCEL', a.algoId]); return { ok: true }; } };
}
function harness({ testOn = true, armed = true, known, live = false, onLossLimit = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet-r275-')), box = { now: Date.parse('2026-12-08T13:15:05Z'), px: { AUSDT: 100, BUSDT: 50, CUSDT: 20, DUSDT: 10 } };
  S.writeConfig(root, { exec: { test: testOn, live, marginQuote: 40, leverage: 10, ...(live ? { liveAt: new Date(box.now - 60000).toISOString() } : {}) } });
  const tx = fakeTx(box, known), lessons = [];
  const exec = createAnlikExecutor({ transport: tx, credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), armed: () => armed, testMode: () => !live,
    readExec: () => S.readConfig(root).exec, clock: () => box.now, dataDir: path.join(root, 'data', 'sepet'), autoTimers: false, onLesson: r => lessons.push(r) });
  const sep = S.createSepet({ root, executor: exec, onLossLimit, clock: () => box.now, WebSocketImpl: null, fetchImpl: async () => ({ json: async () => [] }), autoTimers: false });
  return { root, box, tx, exec, sep, lessons };
}
const pick = (L, Sh) => ({ long: { sym: L, score: 0.3 }, short: { sym: Sh, score: -0.3 } });
const snapOf = box => new Map(Object.entries(box.px).map(([s, c]) => [s, { c, f: [] }]));

test('R2544.275 ayar: varsayılan anahtarlar KAPALI, 40 $ × 10x, 2 lot, kapı SEPET; bacak sayısı ve kapı değiştirilemez', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet-cfg-'));
  const c = S.readConfig(root);
  assert.equal(c.exec.test, false); assert.equal(c.exec.live, false); assert.equal(c.exec.marginQuote, 40); assert.equal(c.exec.leverage, 10);
  assert.equal(c.exec.maxPositions, 2); assert.equal(c.exec.gate, 'SEPET'); assert.equal(c.enabled, true);
  const w = S.writeConfig(root, { exec: { maxPositions: 9, gate: 'JEV', marginQuote: 25, leverage: 15 } });
  assert.equal(w.exec.maxPositions, 2); assert.equal(w.exec.gate, 'SEPET'); assert.equal(w.exec.marginQuote, 25); assert.equal(w.exec.leverage, 15); assert.equal(w.exec.maxLeverage, 15);
  assert.equal(S.writeConfig(root, { exec: { leverage: 5 } }).exec.leverage, 10, 'kaldıraç 10x altına inmez (sabit kural 2)');
});

test('R2544.275 öğrenme: en az 30 ölçüm, |ort IC| ≥ 0,03, işaret tutarlılığı ≥ %60, yalnız son 3 saat', () => {
  const now = 1_000_000 * 60000, mk = (n, v, ageMin = 0) => Array.from({ length: n }, (_, i) => ({ t: now - (ageMin + i) * 60000, v: typeof v === 'function' ? v(i) : v }));
  const w = S.learnWeights([mk(29, 0.1), mk(40, 0.1), mk(40, 0.02), mk(40, i => (i % 2 ? 0.2 : -0.1)), mk(40, -0.05), mk(40, 0.1, 200)], now);
  assert.deepEqual(w.map(x => +x.toFixed(3)), [0, 0.1, 0, 0, -0.05, 0]);
});

test('R2544.275 puan + çift: en yüksek puan AL, en düşük SAT; başka hattın coini atlanır; 12 coinden az ise çift yok', () => {
  const snap = new Map(); for (let i = 0; i < 20; i++) snap.set('C' + i + 'USDT', { c: 1, f: [i, 100 - i] });
  const sc = S.scoreSnap(snap, [0.1, 0]); let p = S.pickPair(sc);
  assert.equal(p.long.sym, 'C19USDT'); assert.equal(p.short.sym, 'C0USDT');
  p = S.pickPair(sc, s => s === 'C19USDT' || s === 'C0USDT'); assert.equal(p.long.sym, 'C18USDT'); assert.equal(p.short.sym, 'C1USDT');
  assert.equal(S.scoreSnap(snap, [0, 0]), null, 'ağırlık yoksa puan yok (ısınıyor)');
  const small = new Map([...snap].slice(0, 11)); assert.equal(S.pickPair(S.scoreSnap(small, [0.1, 0])), null);
});

test('R2544.275 oyun alanı (kullanıcı 08.12: "top 3, top 6 ve top 3 adaylarına oynuyoruz, ETH nedir"): bacak yalnız SPARTACUS Top 6 + ADAY listesinden', () => {
  const snap = new Map(); for (let i = 0; i < 20; i++) snap.set('C' + i + 'USDT', { c: 1, f: [i] }); snap.set('ETHUSDT', { c: 1, f: [999] }); snap.set('XRPUSDT', { c: 1, f: [-999] });
  const sc = S.scoreSnap(snap, [0.1]);
  assert.equal(S.pickPair(sc).long.sym, 'ETHUSDT', 'süzgeçsiz olsaydı ETH seçilirdi');
  const arena = new Set(['C3USDT', 'C7USDT', 'C12USDT', 'C15USDT']), p = S.pickPair(sc, () => false, arena);
  assert.equal(p.long.sym, 'C15USDT'); assert.equal(p.short.sym, 'C3USDT');
  assert.equal(S.pickPair(sc, () => false, new Set()), null, 'liste boşsa çift yok');
  assert.equal(S.pickPair(sc, () => false, new Set(['C3USDT'])), null, 'tek coinle çift yok');
});

test('R2544.275 evren: ETH/BTC gibi yerinde sayan büyükler kesite girmez; liste + en çok yükselen 30 likit coin; BTC yalnız kıyas endeksi', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet-uni-'));
  const tick = [{ symbol: 'ETHUSDT', priceChangePercent: '1.2', quoteVolume: '9e9' }, { symbol: 'BTCUSDT', priceChangePercent: '0.5', quoteVolume: '9e9' }, { symbol: 'USDCUSDT', priceChangePercent: '0.01', quoteVolume: '9e8' },
    { symbol: 'EDENUSDT', priceChangePercent: '82', quoteVolume: '2e8' }, { symbol: 'TINYUSDT', priceChangePercent: '90', quoteVolume: '1e6' }, { symbol: 'DOWNUSDT', priceChangePercent: '-12', quoteVolume: '5e8' },
    ...Array.from({ length: 40 }, (_, i) => ({ symbol: 'G' + i + 'USDT', priceChangePercent: String(40 - i * 0.5), quoteVolume: '3e7' }))];
  const fetchImpl = async u => ({ json: async () => (/ticker\/24hr/.test(u) ? tick : /fundingInfo/.test(u) ? [] : []) });
  const sep = S.createSepet({ root, fetchImpl, WebSocketImpl: null, autoTimers: false, arena: () => ['EDENUSDT', 'METAUSDT', 'ETHUSDT', 'BTCUSDT'] });
  await sep._test.universe(); const st = sep.status();
  assert.ok(st.oyunAlani.includes('EDENUSDT') && st.oyunAlani.includes('METAUSDT')); assert.ok(!st.oyunAlani.includes('BTCUSDT'), 'BTC oyun alanına girmez');
  assert.equal(st.evren, 2 + 29 + 1, 'liste (EDEN, META, ETH listedeyse) + 30 yükselen; EDEN iki yerde sayılmaz');
  assert.ok(!sep._test.FN.includes('ETH'), 'gözlem adlarında coin yok');
});

test('R2544.275 yürütme: çift açılır (TEST kâğıt borsa, 40 $ × 10x, borsada %3 stop), aynı kalan bacak tutulur, değişen bacak kapanıp yenisi açılır', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const h = harness(); const { tx, exec, sep, box } = h;
  let r = await sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(box), 'SEPET_YENILEME');
  assert.equal(r.result, 'CIFT_ACIK'); const lots = exec.list(); assert.equal(lots.length, 2);
  const L = lots.find(l => l.sym === 'AUSDT'), Sh = lots.find(l => l.sym === 'BUSDT'); assert.equal(L.side, 'LONG'); assert.equal(Sh.side, 'SHORT');
  assert.ok(Math.abs(L.qty * 100 - 400) < 0.2, 'bacak = 40 $ × 10x = 400 $'); assert.ok(Math.abs(Sh.qty * 50 - 400) < 0.2);
  const stops = tx.calls.filter(c => c[0] === 'STOP'); assert.equal(stops.length, 2);
  assert.equal(stops.find(c => c[1] === 'AUSDT')[3], 97, 'AL stopu %3 aşağıda'); assert.equal(stops.find(c => c[1] === 'BUSDT')[3], 51.5, 'SAT stopu %3 yukarıda');
  assert.ok(tx.calls.some(c => c[1] === '/fapi/v1/leverage' && c[2].leverage === '10'), 'kaldıraç 10x');
  const nOrders = () => tx.calls.filter(c => c[1] === '/fapi/v1/order').length, before = nOrders();
  r = await sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(box), 'SEPET_YENILEME');
  assert.equal(nOrders(), before, 'aynı çift: emir yok (ücret yok)'); assert.equal(r.result, 'CIFT_ACIK');
  box.now += 15 * 60000; box.px.AUSDT = 102; box.px.CUSDT = 20;
  r = await sep.reconcile(pick('CUSDT', 'BUSDT'), snapOf(box), 'SEPET_YENILEME');
  assert.deepEqual(r.closed.map(x => x.sym), ['AUSDT']); assert.deepEqual(r.opened.map(x => x.sym), ['CUSDT']);
  assert.deepEqual(exec.list().map(l => l.sym + ':' + l.side).sort(), ['BUSDT:SHORT', 'CUSDT:LONG']);
  assert.equal(h.lessons.length, 1, 'kapanan bacak beyne ders (sabit kural A)'); assert.equal(h.lessons[0].why, 'SEPET_YENILEME'); assert.ok(h.lessons[0].netUsd > 0, 'AUSDT 100 → 102 AL kârda');
  assert.ok(fs.existsSync(path.join(h.root, 'data', 'sepet', 'anlik', 'yurutucu-acik.json')), 'SEPET açık lot dosyası ANLIK dosyasından ayrı');
  assert.ok(!fs.existsSync(path.join(h.root, 'data', 'anlik', 'yurutucu-acik.json')));
});

test('R2544.276 açık bacağın anlık fiyatı: saniyelik işaret fiyatı yürütücüye gider, K/Z canlı görünür (kullanıcı 08.12 onayı)', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const h = harness(); await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  h.sep._test.onMarket([{ e: 'markPriceUpdate', s: 'AUSDT', p: '102', r: '0.0001' }, { e: 'markPriceUpdate', s: 'BUSDT', p: '49', r: '0.0001' }, { e: 'markPriceUpdate', s: 'ZZUSDT', p: '5', r: '0' }]);
  const o = h.exec.status().open, a = o.find(l => l.sym === 'AUSDT'), b = o.find(l => l.sym === 'BUSDT');
  assert.equal(a.curPx, 102); assert.equal(a.pnlPct, 2, 'AL 100 → 102 = +%2'); assert.equal(b.curPx, 49); assert.equal(b.pnlPct, 2, 'SAT 50 → 49 = +%2');
  assert.equal(S.SEPET_VERSION, 'R2544.284-SEPET');
});

test('R2544.277 CANLI zarar sınırı (kullanıcı 08.12: "-30 dolar zararda kendisi dursun, teste geçsin"): sınırın üstünde hiçbir şey olmaz', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const calls = []; const h = harness({ live: true, onLossLimit: i => calls.push(i) });
  let r = await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME'); assert.equal(r.result, 'CIFT_ACIK');
  assert.ok(h.exec.list().every(l => l.mode === 'LIVE'));
  h.sep._test.onMarket([{ e: 'markPriceUpdate', s: 'AUSDT', p: '98', r: '0' }, { e: 'markPriceUpdate', s: 'BUSDT', p: '50.5', r: '0' }]); // AL -8 $, SAT -4 $ (+ ücret)
  const L = await h.sep.lossCheck(); assert.ok(L.total < -12 && L.total > -13, 'şu an ' + L.total); assert.equal(L.openLegs, 2);
  assert.equal(h.exec.list().length, 2); assert.equal(calls.length, 0); assert.equal(S.readConfig(h.root).exec.live, true);
});
test('R2544.277 CANLI zarar sınırı: -30 $ aşılınca CANLI bacaklar kapanır, SEPET CANLI kapanır (TEST açık), TEST e dönüş istenir', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const calls = []; const h = harness({ live: true, onLossLimit: i => calls.push(i) });
  await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  h.box.px.AUSDT = 95; h.box.px.BUSDT = 52.5; // AL -20 $, SAT -20 $
  h.sep._test.onMarket([{ e: 'markPriceUpdate', s: 'AUSDT', p: '95', r: '0' }, { e: 'markPriceUpdate', s: 'BUSDT', p: '52.5', r: '0' }]);
  const L = await h.sep.lossCheck();
  assert.equal(L.hit, true); assert.ok(L.total <= -40, 'toplam ' + L.total); assert.equal(h.exec.list().length, 0, 'CANLI bacaklar kapandı');
  const c = S.readConfig(h.root).exec; assert.equal(c.live, false); assert.equal(c.test, true); assert.ok(c.lossHitAt); assert.ok(c.lossHitUsd <= -40);
  assert.equal(calls.length, 1, 'TEST e dönüş bir kez istendi'); assert.ok(h.lessons.every(x => x.why === 'SEPET_ZARAR_SINIRI'));
  await h.sep.lossCheck(); assert.equal(calls.length, 1, 'ikinci kez tetiklenmez (CANLI kapalı)');
});
test('R2544.277 CANLI zarar sınırı: kapanmış CANLI bacakların zararı da sayılır (CANLI açıldığı andan beri, gerçek dolum kaydından)', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const calls = []; const h = harness({ live: true, onLossLimit: i => calls.push(i) });
  await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  h.box.px.AUSDT = 96; h.box.now += 15 * 60000; // AL -16 $ kapanır
  await h.sep.reconcile(pick('CUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  let L = h.sep.liveLoss(); assert.equal(L.closedLegs, 1); assert.ok(L.realized < -16 && L.realized > -17, 'kapanan ' + L.realized);
  h.box.px.CUSDT = 18.4; h.sep._test.onMarket([{ e: 'markPriceUpdate', s: 'CUSDT', p: '18.4', r: '0' }]); // AL C -32 $ açık
  L = await h.sep.lossCheck(); assert.equal(L.hit, true); assert.equal(calls.length, 1); assert.equal(h.exec.list().length, 0);
});

test('R2544.277 tek bacak koruması: bir bacak borsada stopla kapanınca diğeri yenilemeyi beklemeden kapatılır (08.12 RIVER/SOXS)', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const h = harness(); await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME'); assert.equal(h.exec.list().length, 2);
  assert.equal(await h.sep.pairGuard(), null, 'iki bacak açıkken dokunmaz');
  delete h.tx.pos.AUSDT; h.tx.trades.push({ symbol: 'AUSDT', side: 'SELL', qty: '4', price: '97', realizedPnl: '-12', commission: '0.19', time: h.box.now }); // borsadaki stop çalıştı
  h.box.now += 5000; await h.exec.manage(); assert.equal(h.exec.list().length, 1, 'AL bacağı borsada kapandı');
  const g = await h.sep.pairGuard(); assert.equal(g.result, 'TEK_BACAK_KAPATILDI'); assert.equal(h.exec.list().length, 0, 'SAT bacağı da kapandı');
  assert.ok(h.lessons.some(x => x.why === 'SEPET_TEK_BACAK'));
});

test('R2544.275 tek bacak kalırsa kapatılır (çıplak yön bahsi yok); hedef yoksa bütün bacaklar kapanır', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async () => {
  const h = harness({ known: ['AUSDT', 'BUSDT'] }); const { exec, sep, box } = h;
  let r = await sep.reconcile(pick('AUSDT', 'CUSDT'), snapOf(box), 'SEPET_YENILEME');
  assert.equal(r.result, 'TEK_BACAK_KAPATILDI'); assert.equal(exec.list().length, 0);
  assert.ok(r.skipped.some(x => x.sym === 'CUSDT' && x.reason === 'ANLIK_SYMBOL_INFO_MISSING'));
  r = await sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(box), 'SEPET_YENILEME'); assert.equal(exec.list().length, 2);
  r = await sep.reconcile(null, snapOf(box), 'SEPET_YENILEME'); assert.equal(r.result, 'HEDEF_YOK'); assert.equal(exec.list().length, 0);
});

test('R2544.275 anahtar kapalıyken ya da sistem çalışmıyorken emir yok', async () => {
  let h = harness({ testOn: false }); let r = await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  assert.equal(h.exec.list().length, 0); assert.ok(r.skipped.every(x => x.reason === 'ANLIK_EXEC_TEST_OFF'));
  assert.equal(h.tx.calls.filter(c => c[1] === '/fapi/v1/order').length, 0);
  h = harness({ armed: false }); r = await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  assert.ok(r.skipped.length === 2); assert.equal(h.exec.list().length, 0);
  // R2544.284: SEPET SPARTACUS ajanı — dosyada TEST/CANLI açık yazılı olsa da emir yok
  h = harness({ testOn: true, live: true }); r = await h.sep.reconcile(pick('AUSDT', 'BUSDT'), snapOf(h.box), 'SEPET_YENILEME');
  assert.equal(h.exec.list().length, 0); assert.equal(h.tx.calls.filter(c => c[1] === '/fapi/v1/order').length, 0, 'ajan kipinde borsaya emir gitmez');
  const c = S.readConfig(h.root); assert.equal(c.ajan, true); assert.equal(c.exec.test, false); assert.equal(c.exec.live, false); assert.equal(c.exec.jev, false);
});

// ---- dakika döngüsü: gerçek gözlemler + alfa paneli + IC + kalıcı kayıt (yeniden başlatmada kaybolmaz) ----
function rnd(seed) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
function bars(seed, n, t0) { const r = rnd(seed); let p = 10 + 90 * r(); const out = [];
  for (let i = 0; i < n; i++) { const o = p; p *= 1 + (r() - 0.5) * 0.01; const v = 100 + 900 * r(); out.push({ t: t0 + i * 60000, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v, q: v * (o + p) / 2, V: v * r() }); } return out; } // VWAP ≠ kapanış (gerçek veride olduğu gibi; WQ083/GT114 VWAP-CLOSE ile böler)
test('R2544.275 dakika döngüsü: 458 gözlem, alfa değerleri dolu, IC ölçülür ve diske yazılır; yeni süreç kaydı geri okur', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet-min-')), t0 = Date.parse('2026-12-08T08:00:00Z'), N = 22, T = 320, box = { now: 0 };
  const syms = Array.from({ length: N }, (_, i) => 'S' + i + 'USDT').concat('BTCUSDT'), all = new Map(syms.map((s, i) => [s, bars(i + 1, T + 20, t0)]));
  const sep = S.createSepet({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: async () => ({ json: async () => [] }), autoTimers: false });
  sep._test.setSyms(syms);
  for (let k = 0; k <= 16; k++) { const m = t0 + (T - 1 + k) * 60000; for (const s of syms) sep._test.KL.set(s, all.get(s).slice(0, T + k)); box.now = m + 65000; await sep.minute(m); }
  const st = sep.status();
  assert.equal(st.gozlemSayisi, 16 + 158 + 284); assert.equal(st.alfaDoluPct, 100, 'bütün alfa değerleri dolu');
  assert.ok(sep._test.ic[sep._test.FN.indexOf('GETIRI_15DK') + '|15']?.length >= 2, '15 dk IC ölçüldü');
  const f = fs.readdirSync(path.join(root, 'data', 'sepet')).filter(x => /^ic-.*\.jsonl$/.test(x)); assert.equal(f.length, 1);
  const lines = fs.readFileSync(path.join(root, 'data', 'sepet', f[0]), 'utf8').trim().split('\n'); assert.ok(JSON.parse(lines[0]).adlar.length === 458);
  const sep2 = S.createSepet({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: async () => ({ json: async () => [] }), autoTimers: false });
  await sep2.start(); sep2.stop();
  assert.equal(sep2._test.ic[sep2._test.FN.indexOf('GETIRI_15DK') + '|15']?.length, sep._test.ic[sep._test.FN.indexOf('GETIRI_15DK') + '|15'].length, 'IC kaydı yeniden başlatmada geri okundu');
  assert.equal(st.ogrenme.durum, 'ISINIYOR', '30 ölçüm olmadan ağırlık yok');
});

// ---- alfa motoru: elle hesap + bağımsız hesap + "son satır = tam panel" ----
function panelFrom(cols) { const f = k => (cols[k] || cols.C).map(r => Float64Array.from(r)); return { N: cols.C.length, T: cols.C[0].length, O: f('O'), H: f('H'), L: f('L'), C: f('C'), V: f('V'), Q: f('Q'), W: f('W'), BC: Float64Array.from(cols.C[0]), BO: Float64Array.from(cols.C[0]) }; }
const run1 = (src, d) => AM.evaluate([{ name: 'x', ast: AM.keyed(AM.norm(AM.parse(AM.tokenize(src)))) }], d, { throwErr: true }).x;
test('R2544.275 alfa motoru: işleçler elle hesaplanan değerleri verir', () => {
  const close = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, m + ': ' + a + ' ≠ ' + b);
  let d = panelFrom({ C: [[3], [1], [2]] }); const rk = run1('RANK(CLOSE)', d); close(rk[0], 1, 'rank'); close(rk[1], 1 / 3, 'rank'); close(rk[2], 2 / 3, 'rank');
  d = panelFrom({ C: [[1, 3, 2, 5, 4]], V: [[10, 20, 30, 40, 50]] });
  close(run1('TSRANK(CLOSE,3)', d)[0], 2 / 3, 'tsrank'); close(run1('DECAYLINEAR(CLOSE,3)', d)[0], 24 / 6, 'decay'); close(run1('DELTA(CLOSE,3)', d)[0], 1, 'delta');
  close(run1('STD(CLOSE,5)', d)[0], Math.sqrt(2.5), 'std'); close(run1('CORR(CLOSE,VOLUME,5)', d)[0], 0.8, 'corr'); close(run1('COVIANCE(CLOSE,VOLUME,5)', d)[0], 20, 'cov');
  close(run1('MAX(CLOSE,3)', d)[0], 5, 'MAX(X,n) = TSMAX'); close(run1('HIGHDAY(CLOSE,3)', d)[0], 1, 'highday'); close(run1('REGBETA(CLOSE,SEQUENCE(5))', d)[0], 0.8, 'eğim');
  close(run1('COUNT(CLOSE>DELAY(CLOSE,1),4)', d)[0], 2, 'count'); close(run1('SUMIF(VOLUME,4,CLOSE>DELAY(CLOSE,1))', d)[0], 60, 'sumif');
  close(run1('CLOSE=DELAY(CLOSE,1)?0:7', d)[0], 7, 'tek ='); close(run1('SIGNEDPOWER(DELTA(CLOSE,1),2)', d)[0], -1, 'signedpower');
  assert.ok(Number.isNaN(run1('TSRANK(CLOSE,9)', d)[0]), 'kısa geçmiş → NaN');
});
test('R2544.275 alfa motoru: 284 formül, 8 gerekçeli dışarıda; son satır hesabı = tam panel; GT001 bağımsız hesapla aynı', () => {
  const { list, dropped } = AM.loadFormulas(); assert.equal(list.length, 284); assert.equal(dropped.length, 8);
  assert.deepEqual(dropped.map(x => x.name).sort(), ['GT030', 'GT143', 'GT146', 'GT149', 'GT165', 'GT166', 'GT183', 'WQ056']);
  const r = rnd(7), N = 12, T = 300, C = [], O = [], H = [], L = [], V = [], Q = [];
  for (let i = 0; i < N; i++) { let p = 10 + 100 * r(); const c = [], o = [], h = [], l = [], v = [], q = []; for (let t = 0; t < T; t++) { const op = p; p *= 1 + (r() - 0.5) * 0.02; const vol = 100 + 1000 * r(); o.push(op); c.push(p); h.push(Math.max(op, p) * 1.002); l.push(Math.min(op, p) * 0.998); v.push(vol); q.push(vol * (op + p) / 2); }
    C.push(c); O.push(o); H.push(h); L.push(l); V.push(v); Q.push(q); }
  const d = panelFrom({ C, O, H, L, V, Q, W: Q.map((q, i) => q.map((x, t) => x / V[i][t])) });
  const a = AM.evaluate(list, d, { throwErr: true }), b = AM.evaluate(list, d, { full: true, throwErr: true });
  for (const f of list) for (let i = 0; i < N; i++) { const p = a[f.name][i], q = b[f.name][i]; assert.ok((Number.isNaN(p) && Number.isNaN(q)) || Math.abs(p - q) <= 1e-7 * Math.max(1, Math.abs(q)), f.name); }
  const rkv = vals => { const idx = vals.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const o = []; idx.forEach(([, i], k) => { o[i] = (k + 1) / vals.length; }); return o; };
  const ra = [], rb = []; for (let t = T - 6; t < T; t++) { ra.push(rkv(V.map(v => Math.log(v[t]) - Math.log(v[t - 1])))); rb.push(rkv(C.map((c, i) => (c[t] - O[i][t]) / O[i][t]))); }
  for (let i = 0; i < N; i++) { const x = ra.map(q => q[i]), y = rb.map(q => q[i]), mx = x.reduce((s, v) => s + v) / 6, my = y.reduce((s, v) => s + v) / 6; let sxy = 0, sx = 0, sy = 0;
    for (let k = 0; k < 6; k++) { sxy += (x[k] - mx) * (y[k] - my); sx += (x[k] - mx) ** 2; sy += (y[k] - my) ** 2; } assert.ok(Math.abs(a.GT001[i] - -sxy / Math.sqrt(sx * sy)) < 1e-9, 'GT001 coin ' + i); }
});

// ---- bağlantılar: sunucu, kontrol paneli, Office, kurulum listeleri ----
test('R2544.275 bağlantılar: uç noktalar, ayrı yürütücü, çakışma koruması, Office kartı, kurulum listeleri', () => {
  const srv = read('server.js'), lc = read('live-controller.js'), osrv = read('office-dashboard/office-server.js'), html = read('office-dashboard/public/office.html');
  assert.match(srv, /u\.pathname==='\/live\/sepet'\)\{return send\(res,200,sepet\.status\(\)\);\}/);
  assert.match(srv, /'kaldıraç 10-25x'/); assert.match(srv, /licenseGuard\.canOpenNewTrades\(\)/);
  assert.match(srv, /createSepet\(\{root:ROOT,executor:live\.sepetExec/);
  assert.match(srv, /arena:\(\)=>\(spartacus\.status\(\)\?\.universe\|\|\[\]\)\.filter\(u=>u&&\['TOP6','ADAY'\]\.includes\(u\.tier\)\)/, 'oyun alanı = SPARTACUS Top 6 + ADAY');
  assert.match(lc, /sepetExec:\(sepetExec=createAnlikExecutor\(\{/); assert.match(lc, /readExec:\(\)=>sepetLib\.readConfig\(root\)\.exec/);
  assert.match(lc, /dataDir:path\.join\(root,'data','sepet'\)/, 'açık lot dosyası ANLIK ile karışmaz');
  assert.match(lc, /activeAnlikFor=symbol=>!!\(\(anlikExec&&anlikExec\.hasOpen\(symbol\)\)\|\|\(sepetExec&&sepetExec\.hasOpen\(symbol\)\)/, 'normal sistem SEPET lotunu yönetmez');
  assert.ok((lc.match(/\(sepetExec&&sepetExec\.hasOpen\(s\)\)/g) || []).length >= 2, 'ANLIK ve SPARTACUS SEPET coinine girmez');
  assert.match(osrv, /'\/live\/sepet', \/\/ R2544\.275/); assert.match(osrv, /'\/api\/control\/sepet': '\/live\/sepet'/);
  assert.match(osrv, /\['test', 'live'(, 'jev')?\]\.includes\(k\) && typeof v === 'boolean'\) \|\| \(\['marginQuote', 'leverage'/);
  assert.match(html, /id="sepetCard"/); assert.match(html, /\['sepet',renderSepet\]/); assert.match(html, /wcPost\('\/api\/control\/sepet'/);
  assert.match(html, /Kenar kanıtlı mı\? HAYIR/, 'CANLI anahtarında dürüstlük penceresi');
  assert.match(html, /CANLI ZARAR SINIRI: -\$\{ex\.liveLossLimitUsd\?\?30\} \$/); assert.match(html, /wcPost\('\/api\/control\/run',\{action:'GO_LIVE',confirm:'LIVE'\}\)/, 'tek düğme: SEPET CANLI + sistem CANLI');
  assert.match(srv, /if\(ex\.live===true\)\{ex\.liveAt=new Date\(\)\.toISOString\(\);ex\.lossHitAt=null;/); assert.match(srv, /live\.runControl\(\{action:'GO_TEST'\}\)/); assert.match(srv, /live\.runControl\(\{action:'START_TEST'\}\)/);
  assert.match(osrv, /\['marginQuote', 'leverage', 'liveLossLimitUsd'\]/);
  for (const f of ['manage.ps1', 'jev-brain/JEV-DEPLOY.ps1']) for (const js of ['sepet.js', 'alfa-motoru.js', 'alfa-formulleri.js', 'qlib158.js']) assert.ok(read(f).includes("'" + js + "'"), f + ' listesinde ' + js);
});
