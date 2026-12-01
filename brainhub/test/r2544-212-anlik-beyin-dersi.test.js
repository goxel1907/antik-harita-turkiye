'use strict';
// R2544.212 (kullanıcı 01.12: "bunca işlem beyne doğru iletiliyor mu; beyin hataları ve başarıları öğreniyor mu?"); sabit kural A:
// "açılan bütün işlemler beyne yazılır". ANLIK yürütücüsünün gerçek/kâğıt lotları ana beyne ders olur; beyin bulguları ve sonuçlar yeniden JEV'e gider.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createAnlikExecutor, buildAnlikLesson } = require('../anlik-yurutucu'), top3Lib = require('../top3-hunter'), A = require('../anlik-hat');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('R2544.212 ANLIK dersi ana beynin ders biçiminde: kazanç/kayıp, çıkış türü, R, giriş koşulları, kaldıraç, kapı', () => {
  const rec = { id: 'x1', mode: 'LIVE', sym: 'XUSDT', side: 'SHORT', variant: 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN', gate: 'BULGU', entry: 100, exit: 99.5, qty: 1.5, leverage: 10, leverageBy: 'AYAR',
    marginQuote: 15, why: 'HEDEF', grossUsd: 0.75, feeUsd: 0.15, netUsd: 0.6, sec: 41, facts: { chg10s: 0.1, spreadBps: 2 }, slPct: 0.005, tpPx: 99, openedAt: 1e12, closedAt: 1e12 + 41000 };
  const l = buildAnlikLesson(rec, top3Lib.buildLesson);
  assert.equal(l.lane, 'ANLIK'); assert.equal(l.verdict, 'WIN'); assert.equal(l.exitType, 'TOP3_TAKE_PROFIT'); assert.ok(l.tags.includes('TARGET_HIT'));
  assert.equal(l.rMultiple, 0.8, 'R = 0,6 $ / (150 $ × %0,5)'); assert.equal(l.mode, 'LIVE'); assert.equal(l.gate, 'BULGU'); assert.deepEqual(l.screenFacts, rec.facts);
  assert.match(l.lessonTr, /kazanç/); assert.equal(l.id, 'anlik-x1');
  const k = buildAnlikLesson({ ...rec, why: 'STOP', netUsd: -0.9, exit: 100.5 }, top3Lib.buildLesson); assert.equal(k.verdict, 'LOSS'); assert.ok(k.tags.includes('STOPPED'));
});

test('R2544.212 yürütücü kapanan her lotu ders olarak iletir (gerçek ya da kâğıt)', async () => {
  const box = { now: 1e12 }, lessons = [], pos = {};
  const tx = { async _fetchJson(m, ep, o = {}) { const P = o.params || {};
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }] }] };
      if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false }; if (ep === '/fapi/v1/leverage') return { leverage: Number(P.leverage) };
      if (ep === '/fapi/v1/order') { if (P.reduceOnly === 'true') { delete pos.X; return { executedQty: P.quantity, avgPrice: '100.2' }; } pos.X = 1; return { executedQty: P.quantity, avgPrice: '100' }; }
      if (ep === '/fapi/v1/userTrades') return [{ side: 'BUY', qty: '1.5', price: '100', realizedPnl: '0', commission: '0.075', time: box.now - 61000 }, { side: 'SELL', qty: '1.5', price: '100.2', realizedPnl: '0.3', commission: '0.075', time: box.now }];
      if (ep === '/fapi/v3/positionRisk') return []; throw new Error(ep); },
    placeRunnerStop: async () => ({ ok: true, algoId: 1 }), placeTakeProfit: async () => ({ ok: true, algoId: 2 }), cancelAlgoOrder: async () => ({ ok: true }) };
  const ex = createAnlikExecutor({ transport: tx, credentials: () => ({ apiKey: 'uydurma', apiSecret: 'uydurma' }), armed: () => true, testMode: () => true, clock: () => box.now, autoTimers: false,
    readExec: () => ({ test: true, gate: 'BULGU', marginQuote: 15, maxPositions: 5, leverage: 10, maxLeverage: 25 }), onLesson: r => lessons.push(r) });
  await ex.open({ sym: 'XUSDT', side: 'LONG', variant: 'V', gate: 'BULGU', tpPct: 0.004, slPct: 0.004, maxMs: 60000, px: 100 }); box.now += 61000; await ex.manage();
  assert.equal(lessons.length, 1); const r = lessons[0]; assert.equal(r.why, 'SURE'); assert.equal(r.slPct, 0.004); assert.ok(r.openedAt > 0 && r.closedAt > r.openedAt); assert.equal(r.mode, 'TEST');
  assert.ok(Math.abs(r.netUsd - 0.15) < 1e-6, 'net = 0,3 kâr - 0,15 ücret'); assert.equal(buildAnlikLesson(r, top3Lib.buildLesson).verdict, 'WIN');
});

test('R2544.212 çekirdek: ders ANLIK hafızasına (en çok 500), olay akışına ve öğrenim kaydına yazılır (İlk 3 dersleriyle karışmaz)', () => {
  const lc = read('live-controller.js');
  assert.match(lc, /onLesson:rec=>\{const lesson=buildAnlikLesson\(rec,top3Lib\.buildLesson\);/);
  assert.match(lc, /path\.join\(root,'data','anlik','anlik-dersler\.json'\)/); assert.match(lc, /if\(list\.length>500\)list=list\.slice\(-500\)/);
  assert.match(lc, /store\.journal\('ANLIK_LESSON',rec\.sym,lesson\)/); assert.match(lc, /authority:'ANLIK_LANE_MEMORY'/);
  assert.doesNotMatch(lc.slice(lc.indexOf('onLesson:rec=>'), lc.indexOf('onLesson:rec=>') + 900), /top3State\.lessons/, 'İlk 3 hafızasına yazmaz');
});

test('R2544.212 JEV karnesi: beyin bulguları ve yürütücünün gerçek/kâğıt sonuçları yeniden JEV\'e gider', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'b212-'));
  const executor = { open: async () => ({ ok: true }), warm: async () => {}, hasOpen: () => false,
    status: () => ({ enabled: {}, open: [], stats: { LIVE: { n: 3, netUsd: 1.2 } }, skips: {}, recent: [{ mode: 'LIVE', sym: 'XUSDT', side: 'SHORT', variant: 'V', why: 'HEDEF', sec: 40, netUsd: 0.6, leverage: 10 }] }) };
  const l = A.createAnlikLane({ root, clock: () => Date.now(), WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor });
  for (let i = 0; i < 16; i++) (l._test.brain.DONUS_MAKER_60S || (l._test.brain.DONUS_MAKER_60S = [])).push({ f: { chg60s: i }, net: i < 8 ? -1 : 1 });
  const k = l._test.duayenKarne(); assert.ok(k.brain.findings.DONUS_MAKER_60S, 'neden bulguları JEV\'e'); assert.equal(k.executed.last10[0].why, 'HEDEF'); assert.equal(k.executed.stats.LIVE.n, 3);
  assert.match(read('jev-decision.js'), /record\.karne\.brain\.findings = entry conditions that separated better from worse trades \(hint\); record\.karne\.executed = the executor\\'s real\/paper trades/);
  assert.match(read('office-dashboard/public/office.html'), /ANLIK_LESSON:\['g','ANLIK: işlem beyne ders olarak yazıldı'\]/);
});

test('R2544.212 gölge hafızası: JEV planları ve Bulgu işlemleri ana beyin biçiminde ders olur; diğer binlerce gölge işlem yazılmaz; diske ve olay akışına', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g212-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 11, 1, 15) }, ev = [];
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root, journal: (k, s, p) => ev.push({ k, p }) }), t = l._test; t.setTop(['XUSDT']);
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); } box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now); box.now += 61000; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  const d = t.golgeDers(); assert.equal(d.length, 1, 'yalnız Bulgu çalışanının işlemi (diğer EMILIM çalışanları yazılmaz)'); assert.equal(d[0].gate, 'BULGU'); assert.equal(d[0].mode, 'GOLGE'); assert.equal(d[0].lane, 'ANLIK');
  assert.equal(d[0].exitType, 'TOP3_TIME_EXIT'); assert.ok(['WIN', 'LOSS', 'FLAT'].includes(d[0].verdict)); assert.equal(l.status().golgeHafiza.ders, 1);
  box.now += 600e3; t.golgeKaydet(box.now); assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'anlik', 'anlik-golge-dersler.json'), 'utf8')).length, 1);
  assert.ok(ev.some(e => e.k === 'ANLIK_GOLGE_DERS' && e.p.kapilar.BULGU.n === 1));
  const l2 = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root }); assert.equal(l2._test.golgeDers().length, 1, 'yeniden açılışta korunur');
});
