'use strict';
// R2544.372 FİBO + HACİM: robotta işlem açan tek strateji (kullanıcı 24.12). Yalnız SHORT; erken çıkış ve JEV yok; stop ve hedefler gerçek emir yolundan.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const FH = require('../fibo-hacim'), { PaperExchange, BinanceLiveTransport, readTradingMode, writeTradingMode } = require('../binance-live-transport');
const src = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const DK5 = 3e5, BAS = Math.floor(1797000000000 / DK5) * DK5;

// 60 yatay mum, 12 mumluk hacimli düşüş (100 → 88), sonra hacimsiz geri çekilme
function mumlar({ bacakHacim = 3000, cek = 2, cekHacim = 500 } = {}) { const b = []; let t = BAS; const ek = (o, h, l, c, v, al = 0.5) => { b.push([t, o, h, l, c, v, v * al]); t += DK5; };
  for (let i = 0; i < 60; i++) { const y = i % 2 ? 0.2 : -0.2; ek(99 + y, 99.4, 98.6, 99 - y, 1000); } ek(99, 100, 98.9, 99, 1000);
  for (let i = 0; i < 12; i++) ek(99 - i * 0.9, 99.1 - i * 0.9, i === 11 ? 88 : 98 - i * 0.9, 98.1 - i * 0.9, bacakHacim, 0.3);
  for (let i = 0; i < cek; i++) ek(88.4 + i * 0.6, 89.2 + i * 0.6, 88.3 + i * 0.6, 89 + i * 0.6, cekHacim, 0.6); return b; }
// 12 coinlik canlı sıralama; deneme coini istenen sırada
const liste = sira => { const L = Array.from({ length: 11 }, (_, i) => 'COIN' + i + 'USDT'); L.splice(sira - 1, 0, 'DENEMEUSDT'); return L.map((s, i) => ({ symbol: s, priceChangePercent: 60 - i, quoteVolume: 3e7 })); };
function kur({ cfg = {}, armed = true, test: tst = true, b = mumlar(), ek = {} } = {}) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372-')); for (const d of ['config', 'data']) fs.mkdirSync(path.join(root, d));
  const st = { now: b[b.length - 1][0] + DK5 + 500, armed, test: tst, liste: liste(1) }, P = new Map(), emirler = [], notlar = [], dersler = [];
  const paper = new PaperExchange({ root, clock: () => st.now, priceOf: async s => ({ bid: P.get(s), ask: P.get(s) }), defaultMode: 'TEST', startBalance: 1000, autoTick: false });
  const tr = { _fetchJson: async (m, e, o = {}) => { if (m === 'POST') emirler.push([e, o.params]); if (e === '/fapi/v1/leverageBracket') return [{ symbol: o.params.symbol, brackets: [{ notionalFloor: 0, notionalCap: 1e9, maintMarginRatio: 0.015 }] }]; if (st.bozStop && e.includes('algo') && m === 'POST') throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400 }); return paper.handle(m, e, o); } };
  for (const n of ['placeRunnerStop', 'cancelAlgoOrder']) tr[n] = BinanceLiveTransport.prototype[n];
  const E = FH.createFiboHacim({ root, transport: tr, credentials: () => ({ apiKey: 'uydurma', secret: 'uydurma' }), armed: () => st.armed, testMode: () => st.test, clock: () => st.now, fetchImpl: async () => { throw new Error('ağ yok'); }, WebSocketImpl: null, autoTimers: false, tickerRows: () => st.liste, journal: (k, s, p) => notlar.push([k, s, p]), onLesson: r => dersler.push(r), ...ek });
  E.setConfig(cfg); const T = E._test, S = 'DENEMEUSDT'; for (const x of liste(1)) T.sembol.set(x.symbol, {}); T.sembol.set(S, { tik: 0.001, adim: 0.001, enAz: 0.001, enAzDolar: 5 }); T.evren.set(S, st.now); T.mum.set(S + '|5', b); T.yenidenTara(S, 5);
  const git = async (...f) => { for (const x of f) { st.now += 1000; P.set(S, x); await T.fiyatGeldi(S, x, x, st.now); await paper.tick(); } };
  return { E, T, S, st, P, paper, tr, git, emirler, notlar, dersler, root, giris: () => emirler.filter(([e, p]) => e === '/fapi/v1/order' && p.newClientOrderId.startsWith('FBHE')) }; }

test('ayar: varsayılan yalnız SHORT, tek strateji, CANLI kapalı; sınır dışı değer sınıra çekilir', () => {
  const c = FH.ayarDuzelt({}); assert.equal(c.live, false); assert.equal(c.long, false); assert.equal(c.tek, true); assert.equal(c.marginQuote, 70); assert.equal(c.leverage, 10); assert.equal(c.maxPositions, 5);
  const d = FH.ayarDuzelt({ leverage: 50, maxPositions: 99, marginQuote: null, live: 'evet' }); assert.equal(d.leverage, 20); assert.equal(d.maxPositions, 10); assert.equal(d.marginQuote, 70); assert.equal(d.live, false); });

test('çizim: 1 hareketin başındaki tepe, 0 en dip; hacim şartı tutunca girişe hazır', () => {
  const k = kur(), t = k.T.tablo.get(k.S + '|5'); assert.equal(t.bekleyen.length, 1); const f = t.bekleyen[0]; assert.equal(f.y, -1); assert.equal(f.bir, 100); assert.equal(f.sifir, 88); assert.ok(f.hacim.ok);
  const g = k.E.grafik(k.S, 5); assert.ok(g.ok); assert.equal(g.cizim.durum, 'HAZIR'); assert.equal(g.cizim.hacim.cekMum, 2); assert.ok(Math.abs(g.cizim.giris[0] - 94) < 1e-9); assert.ok(Math.abs(g.cizim.hedef[4] - 76) < 1e-9); });

test('hareket hacimsizse ya da geri çekilme hacimliyse giriş yok', async () => {
  for (const b of [mumlar({ bacakHacim: 800 }), mumlar({ cekHacim: 6000 })]) { const k = kur({ b }); await k.git(92, 94, 95.5); assert.equal(k.giris().length, 0); assert.equal(k.T.lots.size, 0); } });

test('bölgeye dönünce SHORT açılır, stop borsaya konur; hedefler beşte birer alınır, kâr doğru kaydedilir', async () => {
  const k = kur(); await k.git(92, 93.9); assert.equal(k.giris().length, 0, 'seviyeden önce emir yok');
  await k.git(94.01); let l = k.T.lots.get(k.S); assert.equal(l.side, 'SHORT'); assert.deepEqual(l.dolu, [0]); assert.equal(k.giris()[0][1].side, 'SELL'); assert.equal(k.giris()[0][1].timeInForce, 'IOC'); assert.equal(l.stop, 100);
  await k.git(95.45, 95.9); l = k.T.lots.get(k.S); assert.deepEqual(l.dolu, [0, 1, 2]); assert.ok(Math.abs(l.toplam * l.ort - 700) < 1, 'marj × kaldıraç = ' + l.toplam * l.ort);
  assert.equal(k.emirler.filter(([e]) => e === '/fapi/v1/leverage').length, 1, 'açık işleme eklerken kaldıraç yeniden sorulmaz');
  const ort = l.ort; await k.git(93, 92, 91); assert.equal(l.hi, 0, 'hedeften önce çıkış yok'); await k.git(90.8); assert.equal(l.hi, 1); assert.equal(l.stop, 100); await k.git(87.9); assert.equal(l.hi, 2); assert.ok(Math.abs(l.stop - ort) < 0.0011, 'TP2 sonrası stop girişte');
  await k.git(85.1); assert.equal(l.hi, 3); assert.equal(l.stop, 88); await k.git(81.9); assert.equal(l.hi, 4); assert.ok(Math.abs(l.stop - 85.168) < 0.0011); await k.git(75.9); assert.equal(k.T.lots.size, 0);
  const r = k.T.kapali[0]; assert.equal(r.neden, 'SON HEDEF'); assert.equal(r.hedef, 5); assert.ok(r.okundu); assert.ok(r.net > 60 && r.net < 110, 'net ' + r.net); assert.ok(r.ucret > 0); assert.equal(k.dersler.length, 1); assert.equal(k.E.status().karne.TEST.n, 1);
  for (const [e, p] of k.emirler) if (e === '/fapi/v1/order') assert.ok(p.newClientOrderId.startsWith('FBH')); });

test('LONG kapalıyken yükseliş çizimi girişe dönüşmez; açılınca dönüşür', () => {
  const ayna = mumlar().map(x => [x[0], 200 - x[1], 200 - x[3], 200 - x[2], 200 - x[4], x[5], x[5] - x[6]]), k = kur({ b: ayna }); assert.equal(k.T.tablo.get(k.S + '|5').bekleyen.length, 0);
  k.E.setConfig({ long: true }); const f = k.T.tablo.get(k.S + '|5').bekleyen[0]; assert.equal(f.y, 1); assert.equal(f.bir, 100); assert.equal(f.sifir, 112); });

async function acik(ayar) { const k = kur(ayar); await k.git(94.01, 95.45, 95.9); assert.equal(k.T.lots.size, 1); return k; }
const mumEkle = async (k, x) => { const b = k.T.mum.get(k.S + '|5'), t = b[b.length - 1][0] + DK5; b.push([t, ...x]); k.st.now = t + DK5 + 300; k.P.set(k.S, x[3]); await k.T.fiyatGeldi(k.S, x[3], x[3], k.st.now); await k.T.mumKapandi(k.S, 5); };
test('erken çıkış yok: ters mumda da beklenir; yalnız 0,786 kapanışı, stop ya da 8 kat ters hacim kapatır', async () => {
  let k = await acik(); await mumEkle(k, [95, 97, 94.8, 96.5, 3000, 2500]); assert.equal(k.T.lots.size, 1, 'ters ama aşırı değil'); await mumEkle(k, [96.5, 97.3, 96, 97.2, 9000, 7000]); assert.equal(k.T.lots.size, 1);
  await mumEkle(k, [97.2, 98, 97, 97.6, 900, 500]); assert.equal(k.T.lots.size, 0); assert.equal(k.T.kapali[0].neden, '0,786 KAPANIŞ');
  k = await acik(); await mumEkle(k, [94, 95, 93.8, 94.2, 300, 150]); await mumEkle(k, [94.2, 97, 94, 96.8, 30000, 24000]); assert.equal(k.T.kapali[0]?.neden, 'AŞIRI TERS HACİM');
  k = await acik(); await mumEkle(k, [94, 95, 93.8, 94.2, 300, 150]); await mumEkle(k, [96.8, 97, 94, 94.1, 30000, 6000]); assert.equal(k.T.lots.size, 1, 'işlem yönündeki hacim kapatmaz');
  k = await acik(); await k.git(99, 100.2); await k.T.yonet(); k.st.now += 3000; await k.T.yonet(); await k.git(100.3); assert.equal(k.T.lots.size, 0); assert.ok(k.T.kapali[0].net < 0); });

test('akış susarsa açık işlemin fiyatı borsadan sorulur ve hedef alınır', async () => { let sorgu = 0; const k = await acik({ ek: { fetchImpl: async u => { sorgu++; assert.match(u, /bookTicker\?symbol=DENEMEUSDT/); return { json: async () => ({ bidPrice: '90.7', askPrice: '90.7' }) }; } } });
  k.st.now += 9000; k.P.set(k.S, 90.7); await k.T.yonet(); await new Promise(r => setTimeout(r, 60)); assert.equal(sorgu, 1); assert.equal(k.T.lots.get(k.S).hi, 1); });

test('stop konamazsa işlem açık bırakılmaz', async () => { const k = kur(); k.st.bozStop = true; await k.git(94.01); assert.equal(k.T.lots.size, 0); assert.equal(k.T.kapali[0].neden, 'STOP KONAMADI'); });

test('giriş kapıları: anahtar, çalışmıyor, işlem sayısı, CANLI zarar sınırı; kapalıyken emir gitmez', async () => {
  let k = kur({ cfg: { test: false } }); await k.git(94.01); assert.equal(k.giris().length, 0); assert.equal(k.E.girisEngeli(), 'TEST_ANAHTARI_KAPALI');
  k = kur({ armed: false }); await k.git(94.01); assert.equal(k.giris().length, 0); assert.equal(k.E.girisEngeli(), 'SISTEM_CALISMIYOR');
  k = await acik({ cfg: { maxPositions: 1 } }); assert.equal(k.E.girisEngeli(), 'ISLEM_SAYISI_DOLU');
  k = kur({ test: false }); assert.equal(k.E.girisEngeli(), 'CANLI_ANAHTARI_KAPALI'); k.E.setConfig({ live: true, zararSiniriUsd: 50 }); assert.equal(k.E.girisEngeli(), null);
  k.T.kapali.push({ mode: 'LIVE', net: -51, cikisAt: k.st.now + 1 }); assert.equal(k.E.girisEngeli(), 'ZARAR_SINIRI'); k.E.setConfig({ zararSiniriUsd: 0 }); assert.equal(k.E.girisEngeli(), null); });

test('işlem yalnız o an listede olan coinde açılır; Top 6 / Top 10 ayarı; listeden düşen coinin açık işlemi sürer', async () => {
  let k = kur(); k.st.liste = liste(7); await k.git(94.01); assert.equal(k.giris().length, 0, '7. sıradaki coin Top 6 ayarında açılmaz'); assert.ok(k.T.evren.has(k.S)); assert.equal(k.E.status().engelSay.LISTEDE_DEGIL, 1);
  k.st.liste = liste(6); await k.git(94.02); assert.equal(k.giris().length, 1, 'listeye girince açılır');
  k.st.liste = liste(12); const once = k.giris().length; await k.git(95.2, 95.7); assert.ok(k.E.hasOpen(k.S), 'listeden düşünce kapanmaz'); assert.ok(k.giris().length > once, 'açık işlemin kalan parçaları girer');
  k = kur({ cfg: { topSayi: 10 } }); k.st.liste = liste(10); await k.git(94.01); assert.equal(k.giris().length, 1, 'Top 10 ayarında 10. coin açılır'); k = kur({ cfg: { topSayi: 10 } }); k.st.liste = liste(11); await k.git(94.01); assert.equal(k.giris().length, 0);
  k = kur(); k.st.liste = liste(1).map(x => ({ ...x, updatedAt: k.st.now - 3e5 })); await k.git(94.01); assert.equal(k.giris().length, 0, 'fiyat akışı susmuşsa eski sıralamayla açılmaz'); k = kur(); k.st.liste = []; await k.git(94.01); assert.equal(k.giris().length, 0, 'sıralama bilinmiyorsa işlem yok'); assert.equal(FH.ayarDuzelt({}).topSayi, 6); });

test('tek harfli coin (4USDT, OUSDT) da listeye girer (24.12: ilk sürümden beri süzülüyordu)', async () => {
  const mk = s => ({ symbol: s, contractType: 'PERPETUAL', underlyingType: 'COIN', quoteAsset: 'USDT', status: 'TRADING', filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }] });
  const R = ['4USDT', 'OUSDT', 'BIRBUSDT', 'STRKUSDT'].map((s, i) => ({ symbol: s, priceChangePercent: 40 - i, quoteVolume: 3e7 }));
  const E = FH.createFiboHacim({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372t-')), transport: {}, WebSocketImpl: null, autoTimers: false, tickerRows: () => R, fetchImpl: async () => ({ ok: true, json: async () => ({ symbols: R.map(x => mk(x.symbol)) }) }) });
  await E._test.sembolOku(); assert.deepEqual(E._test.evrenIsle().map(x => x.s), ['4USDT', 'OUSDT', 'BIRBUSDT', 'STRKUSDT']); });

test('yeniden açılışta açık işlem kaybolmaz', async () => { const k = await acik(); { const x = k.E.status().acik[0]; assert.equal(x.hedefler.length, 5); assert.equal(x.hedefler[x.hedef], x.sonraki); assert.ok(x.hedefler[4] < x.hedefler[0] && x.hedefler[0] < x.ort); } const E2 = FH.createFiboHacim({ root: k.root, transport: {}, clock: () => k.st.now, WebSocketImpl: null, autoTimers: false }); assert.ok(E2.hasOpen(k.S)); assert.equal(E2.status().acik[0].side, 'SHORT'); });

test('emir kapısı: tek strateji açıkken yabancı giriş durur; kapanış, azaltma ve Fibo emirleri geçer', async () => {
  const t = Object.create(BinanceLiveTransport.prototype); t.paper = { active: () => true, handles: () => true, handle: async () => ({ ok: 1 }) }; t.girisBekcisi = p => String(p.newClientOrderId || '').startsWith('FBH') ? null : 'YALNIZ_FIBO_HACIM'; const g = p => t._fetchJson('POST', '/fapi/v1/order', { params: p });
  await assert.rejects(g({ side: 'BUY', positionSide: 'BOTH', newClientOrderId: 'SPx' }), e => e.message.includes('YALNIZ_FIBO_HACIM') && e.requestSent === false); await assert.rejects(g({ side: 'SELL', positionSide: 'SHORT' }));
  for (const p of [{ side: 'SELL', newClientOrderId: 'FBHEa' }, { side: 'SELL', reduceOnly: 'true' }, { side: 'SELL', closePosition: 'true' }, { side: 'SELL', positionSide: 'LONG' }, { side: 'BUY', positionSide: 'SHORT' }]) assert.deepEqual(await g(p), { ok: 1 }); });

test('fiyat akışı: yavaş kurulan bağlantı kesilmez; kapanınca ara uzayarak yeniden bağlanılır', async () => {
  const W = []; class WS { constructor(u) { this.u = u; this.readyState = 0; this.g = []; W.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 2600); } send(x) { this.g.push(JSON.parse(x)); } close() { this.kapandi = true; this.readyState = 3; this.onclose?.(); } }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372w-')); const E = FH.createFiboHacim({ root, transport: {}, fetchImpl: async () => ({ ok: true, json: async () => [] }), WebSocketImpl: WS }); E._test.evren.set('DENEMEUSDT', Date.now());
  E.start(); await new Promise(r => setTimeout(r, 3300)); assert.equal(W.length, 2, 'bağlantı sayısı ' + W.length); assert.ok(W.every(w => !w.kapandi)); assert.ok(W[0].g.some(x => x.method === 'SUBSCRIBE' && x.params.includes('denemeusdt@kline_5m')));
  W[0].close(); await new Promise(r => setTimeout(r, 1000)); assert.equal(W.length, 2, 'hemen yüklenmez'); await new Promise(r => setTimeout(r, 900)); assert.equal(W.length, 3); E.stop(); });

// CANLI'ya geçiş gerçek denetleyiciyle (uydurma anahtar, sahte borsa)
function denetleyici({ ek = {}, avail = 250, sp = null } = {}) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372c-')), y = (f, v) => fs.writeFileSync(path.join(root, 'config', f), JSON.stringify(v)); fs.mkdirSync(path.join(root, 'config'));
  y('live-policy.json', { armMinutes: 1440, expectedLeverage: 5, maxEntryDeviationPct: 1, limits: { maxRiskPctPerTrade: 1, maxNotionalPctPerTrade: 20, maxDailyLossPct: 100, maxOpenPositions: 3, maxFamilyExposurePct: 40 }, apiPermissions: { configured: true, futuresEnabled: true, withdrawalsEnabled: false, ipRestricted: true } });
  y('leader-auto.json', { enabled: false, marginQuote: 32, leverage: 10, maxOpenPositions: 1, allowLong: true, allowShort: true }); y('lane-selection.json', { normal: false }); y('top3-hunter.json', { enabled: false }); y('zirve5.json', { enabled: false }); if (sp) y('spartacus.json', sp);
  writeTradingMode(root, { mode: 'TEST', changedAt: '2026-10-13T10:00:00.000Z', testStartedAt: null, testAutoRun: true }); const st = { now: 1791370000000 }, tamam = b => ({ ok: true, status: 200, async text() { return JSON.stringify(b); } });
  const fetchImpl = async (url, o = {}) => { const p = new URL(url).pathname; if (p === '/fapi/v1/time') return tamam({ serverTime: st.now }); if (p === '/fapi/v3/account') return tamam({ availableBalance: String(avail), totalWalletBalance: String(avail), positions: [] }); if (p === '/fapi/v3/positionRisk' || p === '/fapi/v1/income') return tamam([]); if (p === '/fapi/v1/positionSide/dual') return tamam({ dualSidePosition: false }); if (p === '/fapi/v1/ticker/bookTicker') return tamam({ bidPrice: '10', askPrice: '10.01' }); throw new Error('UNEXPECTED ' + (o.method || 'GET') + ' ' + p); };
  const c = require('../live-controller').createLiveController({ root, clock: () => st.now, store: { journal() {}, ...ek }, scanner: { scan: async () => ({}) }, pipeline: {}, committee: async () => ({}), credentials: { apiKey: 'uydurma-r372', apiSecret: 'uydurma-r372' }, fetchImpl, paperAutoTick: false, defaultTradingMode: 'TEST', market: { marketStream: { snapshot: () => ({ available: false }), ensureSymbol() {} } } });
  const E = FH.createFiboHacim({ root, ...c.fiboDeps(), WebSocketImpl: null, autoTimers: false }); c.registerFibo(E); return { root, c, E, st }; }
test('CANLI geçişi: yalnız Fibo açıkken gereken bakiye bir Fibo işleminin marjıdır; CANLI anahtarı kapalıysa geçilmez', async () => {
  let k = denetleyici({ avail: 250, sp: { enabled: true, live: true, marginQuote: 5000 } }); await k.c.testSupervisorTick(); assert.deepEqual((await k.c.runControl({ action: 'GO_LIVE' })).reasons, ['FIBO_HACIM_CANLI_ANAHTARI_KAPALI']); assert.notEqual(readTradingMode(k.root).mode, 'LIVE');
  k.E.setConfig({ live: true }); const r = await k.c.runControl({ action: 'GO_LIVE' }); assert.equal(r.ok, true, JSON.stringify(r)); for (let i = 0; i < 8 && readTradingMode(k.root).mode !== 'LIVE'; i++) { k.st.now += 5000; await k.c.testSupervisorTick(); } assert.equal(readTradingMode(k.root).mode, 'LIVE');
  k = denetleyici({ avail: 50 }); k.E.setConfig({ live: true }); await k.c.testSupervisorTick(); const z = await k.c.runControl({ action: 'GO_LIVE' }); assert.deepEqual(z.reasons, ['BINANCE_BALANCE_TOO_LOW']); assert.equal(z.detail.required, 70 / 0.95); });
test('SPARTACUS bağı: Fibo tek strateji iken ona haber gider, anahtar kapanınca kalkar', () => { const k = denetleyici(), d = k.c.spartacusDeps(); assert.equal(d.tekBaska(), true); k.E.setConfig({ tek: false }); assert.equal(d.tekBaska(), false); assert.match(src('spartacus.js'), /enabledNow = c => !tekBaska\(\) &&/); });

// ---- R2544.373 (24.12: ilk iki CANLI işlemden sonra bulunan hatalar) ----
test('JEV aradan çıktı: tek strateji Fibo iken açık işlem JEV\'e / kurula sorulmaz', async () => { const k = denetleyici();
  assert.equal((await k.c.activePositionReviewTick()).reason, 'YALNIZ_FIBO_HACIM'); assert.equal((await k.c.planWorkerTick()).reason, 'YALNIZ_FIBO_HACIM');
  k.E.setConfig({ tek: false }); assert.notEqual((await k.c.activePositionReviewTick()).reason, 'YALNIZ_FIBO_HACIM');
  assert.match(src('live-controller.js'), /\(fiboInst&&fiboInst\.hasOpen\(symbol\)\)\|\|\(alfaInst&&alfaInst\.hasOpen\(symbol\)\)\);/); });

test('zarar sayacı marj kaydedince ya da yeniden başlatınca sıfırlanmaz; yalnız sınır rakamı değişince sıfırlanır', () => { const k = kur(), E = k.E;
  E.setConfig({ live: true, zararSiniriUsd: 75 }); const a = E.readConfig().liveAt; assert.ok(a); k.T.kapali.push({ mode: 'LIVE', cikisAt: k.st.now + 1000, net: -27.6 }); k.st.now += 60000;
  E.setConfig({ marginQuote: 60, leverage: 10, maxPositions: 2, zararSiniriUsd: 75 }); E.setConfig({ live: false }); E.setConfig({ live: true }); assert.equal(E.readConfig().liveAt, a); assert.equal(E.status().canliZarar, -27.6); assert.deepEqual(E.status().bugun.LIVE, { n: 1, kazanan: 0, net: -27.6 }); assert.deepEqual(E.status().seri.map(x => x[1]), [-27.6]);
  E.setConfig({ zararSiniriUsd: 80 }); assert.notEqual(E.readConfig().liveAt, a); assert.equal(E.status().canliZarar, 0); });

test('gerçek giriş fiyatı: borsa ortalamayı yazmazsa dolum tutarından, sonra pozisyondan okunur', async () => { let giris = null; const k = kur(), ham = k.E;
  assert.ok(ham); await k.git(94.01); const l = k.T.lots.get(k.S); const onceki = l.ort; assert.ok(onceki > 0);
  const tr = k.paper.handle.bind(k.paper); k.paper.handle = async (m, e, o) => { const r = await tr(m, e, o); if (e === '/fapi/v3/positionRisk') { giris = 93.9; return r.map(x => (Number(x.positionAmt) ? { ...x, entryPrice: '93.9' } : x)); } return r; };
  k.st.now += 6000; k.P.set(k.S, 94); await k.T.fiyatGeldi(k.S, 94, 94, k.st.now); await k.T.yonet(); assert.equal(giris, 93.9); assert.equal(k.T.lots.get(k.S).ort, 93.9); assert.equal(k.T.lots.get(k.S).girisler[0][1], 93.9);
  assert.match(src('fibo-hacim.js'), /cumQuote/); });

test('PC saati ileriyse kapanmamış mum kapanmış sayılmaz; yeni kapanan mum kesinleşince okunur', async () => { const b = mumlar(), son = b[b.length - 1]; const ham = x => [x[0], x[1], x[2], x[3], x[4], 0, 0, x[5], 0, 0, x[6]]; const acik = [son[0] + DK5, 89, 90, 88.9, 89.5, 700, 300];
  const k = kur({ b: b.slice(), ek: { fetchImpl: async () => ({ ok: true, json: async () => [...b, acik].map(ham) }) } }); k.st.now = acik[0] + DK5 + 400; // PC'ye göre mum kapandı
  k.T.saatOku(k.st.now - 1500); await k.T.mumYukle(k.S, 5); const m = k.T.mum.get(k.S + '|5'); assert.equal(m[m.length - 1][0], son[0], 'borsaya göre hâlâ açık'); assert.equal(k.T.olusan.get(k.S + '|5')[0], acik[0]); });

test('hacim denetimi: borsadaki kayıttan farklı mum düzeltilir ve çizim yeniden ölçülür', () => { const k = kur(), b = k.T.mum.get(k.S + '|5'), i = b.length - 1, dogru = b[i].slice(); k.st.now += 10000;
  assert.equal(k.T.mumKarsilastir(k.S, 5, b.slice(-4).map(x => x.slice())), 0); b[i] = dogru.map((v, j) => (j === 5 ? v - 7 : v)); assert.equal(k.T.mumKarsilastir(k.S, 5, [dogru]), 1); assert.deepEqual(b[i], dogru); const d = k.E.status().denetim; assert.equal(d.duzeltilen, 1); assert.equal(d.bakilan, 5);
  assert.ok(k.notlar.some(n => n[0] === 'FIBO_HACIM_MUM_DUZELTILDI')); });

test('saat reddinde saat eşitlenip istek bir kez yinelenir; başka hatada yinelenmez', async () => { const k = kur(); await k.git(94.01); const ham = k.paper.handle.bind(k.paper); let red = 1, esit = 0, say = 0, kod = -1021;
  k.paper.handle = async (m, e, o) => { if (e === '/fapi/v3/positionRisk') { say++; if (red-- > 0) throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: kod, msg: 'saat' } }); } return ham(m, e, o); };
  k.tr._syncServerTime = async () => { esit++; }; k.st.now += 6000; await k.T.fiyatGeldi(k.S, 94, 94, k.st.now); await k.T.yonet(); assert.equal(esit, 1); assert.equal(say, 2); assert.equal(k.E.status().sonHata, null);
  red = 1; kod = -1102; k.st.now += 6000; await k.T.fiyatGeldi(k.S, 94, 94, k.st.now); await k.T.yonet(); assert.equal(esit, 1); assert.equal(say, 3); assert.match(k.E.status().sonHata.ne, /-1102/); });

// ---- R2544.375 (kullanıcı 24.12: "stop ta zarar, tp1 tp2 tp3 te kâr dolar cinsinden grafikte görünsün; marjı ve kaldıracı ne ayarlarsam ona göre değişsin") ----
test('grafikteki dolarlar: ayardaki marj ve kaldıraçla hesaplanır, ayar değişince kendiliğinden değişir', () => { const k = kur({ cfg: { marginQuote: 50, leverage: 10 } }), D = () => k.E.grafik(k.S, 5).dolar, a = D(); assert.equal(a.boyut, 500); assert.equal(a.islem, false); assert.equal(a.parca, 3); assert.deepEqual(a.hedef.map(h => h.r), [0.236, 0, -0.236, -0.5, -1]);
  const P = [94, 95.416, 95.8], q = P.reduce((t, p) => t + 500 / 3 / p, 0), ort = 500 / q; assert.ok(Math.abs(a.ort - ort) < 1e-3); assert.equal(a.stop.fiyat, 100); assert.ok(Math.abs(a.stop.usd - (-(100 - ort) * q - 0.0005 * q * (100 + ort))) < 0.02, 'stop ' + a.stop.usd); assert.ok(Math.abs(a.hedef[0].usd - ((ort - 90.832) * q / 5 - 0.0005 * q / 5 * (90.832 + ort))) < 0.02); assert.ok(a.kapanis < 0 && a.kapanis > a.stop.usd);
  a.hedef.reduce((t, h) => { assert.ok(Math.abs(h.toplam - t - h.usd) < 0.011); return h.toplam; }, 0);
  k.E.setConfig({ marginQuote: 100 }); let b = D(); assert.equal(b.boyut, 1000); assert.ok(Math.abs(b.stop.usd / a.stop.usd - 2) < 0.01); assert.ok(Math.abs(b.hedef[2].usd / a.hedef[2].usd - 2) < 0.01); k.E.setConfig({ marginQuote: 50, leverage: 12 }); b = D(); assert.equal(b.boyut, 600); assert.ok(Math.abs(b.hedef[1].usd / a.hedef[1].usd - 1.2) < 0.01);
  k.E.setConfig({ leverage: 20 }); b = D(); assert.equal(b.stop.sinir, 2, 'yüksek kaldıraçta stop tasfiyeden önceki sınıra gelir'); assert.ok(b.stop.fiyat < 100 && b.stop.fiyat > b.ort); assert.equal(b.kapanis, null, '0,786 kapanışından önce borsadaki stop çalışır'); });

test('grafikteki dolarlar açık işlemde gerçekten girene göre: tahmin, işlem bitince çıkan net ile aynı', async () => { const k = kur({ cfg: { marginQuote: 50, leverage: 10 } }), D = () => k.E.grafik(k.S, 5).dolar; await k.git(94.01); let d = D(); assert.equal(d.islem, true); assert.equal(d.parca, 1); assert.ok(d.stop.usd > -12 && d.stop.usd < -9, 'bir parça ' + d.stop.usd); assert.ok(Math.abs(D().hedef[4].toplam) < 34);
  await k.git(95.42, 95.81); d = D(); assert.equal(d.parca, 3); const son = d.hedef[4].toplam, ilk = d.hedef[0].usd; k.E.setConfig({ marginQuote: 200 }); assert.equal(D().boyut, 500, 'açık işlemin kendi marjı değişmez');
  await k.git(90.8); d = D(); assert.equal(d.hedef[0].alindi, true); assert.ok(Math.abs(d.hedef[0].usd - ilk) < 0.1, d.hedef[0].usd + ' / ' + ilk); await k.git(87.99); d = D(); assert.ok(d.stop.usd > 0, 'TP2 sonrası stop girişte: işlem artıda biter'); assert.equal(d.kapanis, null); await k.git(85.16, 81.99); await k.git(75.99); assert.equal(k.T.lots.size, 0);
  const r = k.dersler[0]; assert.ok(Math.abs(r.net - son) < 0.4, 'tahmin ' + son + ' gerçek ' + r.net); d = k.E.grafik(k.S, 5, r.id).dolar; assert.equal(d.acik, false); assert.equal(d.stop, null); assert.equal(d.hedef.length, 5); assert.ok(d.hedef.every(h => h.alindi)); assert.ok(Math.abs(d.hedef[4].toplam - r.net) < 0.05); });

test('borsa cevabında ortalama fiyat yoksa kart gerçek dolumu yazar; emir ve stop bunu beklemez', async () => { const k = kur(), as = k.tr._fetchJson, sira = []; k.tr._fetchJson = async (m, e, o = {}) => { sira.push(m + ' ' + e + ' ' + (o.params?.origClientOrderId || o.params?.newClientOrderId || '')); const r = await as(m, e, o); return m === 'POST' && e === '/fapi/v1/order' ? { ...r, avgPrice: '0.00000', cumQuote: '0' } : r; };
  await k.git(94.01, 95.42, 95.81); const l = k.T.lots.get(k.S); await k.git(90.5); await new Promise(r => setImmediate(() => setTimeout(r, 20))); assert.equal(l.hi, 1); assert.equal(l.cikislar[0][1], 90.5, 'emir fiyatı 90,832 değil gerçek dolum'); assert.equal(l.girisler[0][1], 94.01); const s = sira.findIndex(x => x.startsWith('GET /fapi/v1/order FBHH')), al = sira.findIndex(x => x.startsWith('POST /fapi/v1/order FBHH')), st = sira.findIndex((x, i) => i > al && x.includes('algo')); assert.ok(al >= 0 && st > al && s > st, 'önce emir, sonra stop, en son fiyat sorgusu');
  const a = k.E.status().acik[0]; assert.ok(Math.abs(a.alinan - (l.ort - 90.5) * l.cikislar[0][2]) < 0.011); await k.E.kapatId(l.id); const r = k.dersler[0]; assert.ok(Math.abs(r.cikislar.reduce((t, c) => t + (r.ort - c[1]) * c[2], 0) - r.brut) < 0.05, 'kayıttaki fiyatlar borsadaki sonuçla tutar'); });

test('grafik yazıları: stop, TP1, TP2, TP3 yanında dolar; TP3 hep görünür', () => { const h = src('office-dashboard/public/office.html'); assert.ok(h.includes("r>=-0.236||")); assert.ok(h.includes("fbD(dh.usd)")); assert.ok(h.includes("fbD(D.stop.usd)")); assert.ok(h.includes('üç parça da girerse')); assert.ok(h.includes('Diğer parçalar da girerse rakamlar büyür.')); });

// ---- R2544.374 (kullanıcı 24.12: "eski taramaları durdur"; giriş emrinden stopa 5 sn geçiyordu) ----
test('eski motorlar: Fibo tek iken durur, kapanınca başlar; açık işi olan ya da okunamayan motor durmaz', () => { let tek = true, bozuk = false; const say = {}, acik = { A: false, B: true, C: false }, m = ad => ({ ad, acik: () => { if (ad === 'C' && bozuk) throw new Error('okunamadı'); return acik[ad]; }, basla: () => { say[ad] = (say[ad] || 0) + 1; }, dur: () => { say[ad + '-dur'] = (say[ad + '-dur'] || 0) + 1; } });
  const D = FH.createHatDuraklatici({ tekMi: () => tek, motorlar: ['A', 'B', 'C'].map(m) }); assert.deepEqual(D.kontrol(), { A: false, B: true, C: false }); assert.deepEqual(say, { B: 1 }, 'açılışta boş motor hiç başlamaz');
  acik.B = false; bozuk = true; assert.deepEqual(D.kontrol(), { A: false, B: false, C: true }); assert.equal(say['B-dur'], 1); assert.equal(say.C, 1); D.kontrol(); assert.equal(say['B-dur'], 1);
  bozuk = false; tek = false; assert.deepEqual(D.kontrol(), { A: true, B: true, C: true }); assert.equal(say.A, 1); assert.equal(say.B, 2); tek = true; assert.deepEqual(D.kontrol(), { A: false, B: false, C: false }); assert.equal(say['A-dur'], 1); });

test('eski hatların taraması Fibo tek iken çalışmaz, anahtar kapanınca geri gelir; açık İlk 3 işlemi yönetilmeye devam eder', async () => { const k = denetleyici(), T = ['leaderAutoTick', 'scalpFastLaneTick', 'burstArmTick', 'burstScalpTick', 'top3Tick', 'z5Tick', 'moverAuditTick'], neden = r => r?.reason || r?.execution;
  for (const t of T) assert.equal(neden(await k.c[t]()), 'YALNIZ_FIBO_HACIM', t); const S = k.c._testTop3State(); S.active = { x: { id: 'x', symbol: 'ESKIUSDT', side: 'LONG' } }; assert.notEqual(neden(await k.c.top3Tick()), 'YALNIZ_FIBO_HACIM'); S.active = {};
  k.E.setConfig({ tek: false }); for (const t of ['burstArmTick', 'burstScalpTick', 'top3Tick', 'z5Tick']) assert.notEqual(neden(await k.c[t]()), 'YALNIZ_FIBO_HACIM', t); });

test('sunucu: eski motorlar durdurucudan geçer; coin listesi, yürütücüler ve Fibo hep açık kalır', () => { const s = src('server.js'); for (const ad of ['ANLIK', 'SPARTACUS', 'SEPET']) assert.ok(s.includes(`{ad:'${ad}',acik:`)); assert.match(s, /live\.anlikExec\?\.start\?\.\(\);spLiveTop3\.start\(\)/); assert.match(s, /live\.sepetExec\?\.start\?\.\(\);/); assert.match(s, /eskiMotorlar\.start\(\)/); assert.match(s, /spWarmTimer=setInterval\(\(\)=>\{try\{\n  if\(yalnizFibo\(\)\)return;/); assert.match(src('spartacus.js'), /start, stop, isiVar, status/); });

test('başarı raporu: gruplama her masa ve sürümde tek tek süzmeyle aynı sayıyı verir', () => { const P = require('../office-performance'), L = ['SCALP_MOMENTUM', 'MAIN_15M', 'ZIRVE5', 'BASKA'], R = []; for (let i = 0; i < 400; i++) R.push({ id: 'o' + i, ts: 1e12 + i, kind: 'R2542_OFFICE_EVENT', symbol: 'A', payload: { kind: 'ANALYSIS', symbol: 'S' + (i % 7), lane: L[i % 4], releaseContract: 'V' + (i % 3), tradingMode: i % 5 ? 'LIVE' : 'TEST', jevCalled: i % 2 === 0, jevFinalAction: i % 3 ? 'LONG' : 'WAIT', stage: i % 11 ? null : 'APPROVED', decisionId: 'd' + i } });
  for (let i = 0; i < 90; i++) R.push({ id: 'k' + i, ts: 1e12 + i, kind: 'POSITION_CLOSED', symbol: 'A', payload: { eventId: 'e' + i, symbol: 'A', lane: L[i % 4], releaseContract: 'V' + (i % 2), tradingMode: i % 6 ? 'LIVE' : 'TEST', netPnl: i % 3 - 1, closedAt: new Date(1e12 + i).toISOString() } });
  const r = P.performanceReport(R, [], 1e12 + 500), ev = R.filter(x => x.kind !== 'POSITION_CLOSED').map(x => x.payload), ka = R.filter(x => x.kind === 'POSITION_CLOSED').map(x => x.payload);
  for (const d of r.desks) for (const c of d.cohorts) { const uy = x => P.laneOf(x) === d.desk && (c.version === 'TEST' ? x.tradingMode === 'TEST' : x.tradingMode !== 'TEST' && x.releaseContract === c.version); assert.equal(c.analyses, ev.filter(uy).length); assert.equal(c.closed, ka.filter(uy).length); assert.equal(c.approved, ev.filter(x => uy(x) && x.stage === 'APPROVED').length); }
  assert.equal(r.desks.reduce((a, d) => a + d.cohorts.reduce((b, c) => b + c.closed, 0), 0), 90); });

test('açık pozisyon ucu: rapor defter değişmedikçe yeniden hesaplanmaz, yeni kapanış hemen görünür', () => { const R = [{ id: '1', ts: 1000, kind: 'POSITION_CLOSED', symbol: 'A', payload: { eventId: 'a', symbol: 'A', netPnl: 5, closedAt: '2026-10-01T00:00:00Z' } }]; const k = denetleyici({ ek: { officeRecords: () => R.slice(), recentJournal: () => [] } });
  const a = k.c.positionsStatus(); assert.equal(a.summary.closed, 1); k.st.now += 300000; assert.equal(k.c.positionsStatus().performance.generatedAt, a.performance.generatedAt); assert.equal(a.performance.total.open, 0);
  R.unshift({ id: '2', ts: 2000, kind: 'POSITION_CLOSED', symbol: 'B', payload: { eventId: 'b', symbol: 'B', netPnl: -2, closedAt: '2026-10-02T00:00:00Z' } }); const b = k.c.positionsStatus(); assert.equal(b.summary.closed, 2); assert.equal(b.closed[0].symbol, 'B'); assert.notEqual(b.performance.generatedAt, a.performance.generatedAt);
  k.st.now += 600001; assert.notEqual(k.c.positionsStatus().performance.generatedAt, b.performance.generatedAt); k.E.setConfig({ tek: false }); const c = k.c.positionsStatus(); k.st.now += 60001; assert.notEqual(k.c.positionsStatus().performance.generatedAt, c.performance.generatedAt); });

test('üst panel: tek strateji Fibo iken onun marjı, kaldıracı, işlem sayısı ve zarar sayacı yazar', () => { const h = src('office-dashboard/public/office.html'); assert.ok(h.includes("if(fb)$('#modeInfo').innerHTML=fbDurumYaz(fb,s.alfa||AL.son);")); assert.ok(h.includes('${p.acik.length} / ${c.maxPositions}')); assert.ok(h.includes("kutu('Zarar sayacı',fbUsd(p.canliZarar)")); assert.ok(h.includes('Bir işlem ${fbS(c.marginQuote*c.leverage,0)} $ büyüklüğünde')); assert.ok(h.includes("'JEV devre dışı'")); });

test('kart: her açık işlemin grafiği alt alta, JEV paneli kapalı, hacim denetimi yazılı', () => { const h = src('office-dashboard/public/office.html'); assert.ok(h.includes('id="fbEk"')); assert.ok(h.includes('Sıradaki hedef (borsada)')); assert.ok(h.includes('l.hedefBorsada')); assert.ok(h.includes('id="fbDen"')); assert.ok(h.includes('body.fb-tek #spartacusCard .sp-hero{display:none}')); assert.ok(h.includes("p.openedBy==='BRAINHUB_FIBO'?'Fibo + hacim'")); });

test('hedef payı: ilk hedef bir an görülüp emir dolmasa da sonradan giren parça paya katılır, her hedef beşte bir satar (24.12 RVN)', async () => {
  const k = kur(), ham = k.tr._fetchJson; await k.git(94.01); let l = k.T.lots.get(k.S); assert.deepEqual(l.dolu, [0]); const bir = l.miktar; let kis = 0;
  k.tr._fetchJson = async (m, e, o = {}) => { if (m === 'POST' && e === '/fapi/v1/order' && String(o.params.newClientOrderId).startsWith('FBHH')) { if (kis === 0) return { orderId: 1, status: 'EXPIRED', executedQty: '0', avgPrice: '0' }; if (kis > 0) { const q = Math.floor(kis * 1000) / 1000; kis = -1; return ham(m, e, { ...o, params: { ...o.params, quantity: String(q) } }); } } return ham(m, e, o); };
  await k.git(90.8); assert.equal(l.hi, 0, 'emir dolmadı'); await k.git(95.45, 95.9); l = k.T.lots.get(k.S); assert.deepEqual(l.dolu, [0, 1, 2]); const top = l.miktar, beste = Math.floor(top / 5 * 1000) / 1000; assert.ok(top > bir * 2.9);
  const g = k.E.grafik(k.S, 5).dolar.hedef, son = g[4].usd / g[3].usd; assert.ok(son < 1.9, 'grafikte son hedefe yığılma yok: ' + son);
  kis = beste / 2; await k.git(90.8); assert.equal(l.hi, 0, 'yarısı doldu'); await k.git(90.79); assert.equal(l.hi, 1); assert.ok(Math.abs(top - l.miktar - beste) < 0.0015, 'TP1 toplamın beşte biri: ' + (top - l.miktar));
  await k.git(87.9); assert.equal(l.hi, 2); assert.ok(Math.abs(top - l.miktar - 2 * beste) < 0.0025); await k.git(85.1, 81.9); assert.ok(Math.abs(l.miktar - top / 5) < 0.006, 'son hedefe beşte bir kalır: ' + l.miktar / top); });

// R2544.377: hedef emri borsada bekler
const bekleyen = k => k.paper.state.orders.filter(o => o.resting && o.status === 'NEW'), tam3 = async ayar => { const k = kur(ayar); await k.git(94.01, 95.45, 95.9); await k.T.yonet(); return k; };
test('hedef emri stopla birlikte borsada bekler: yalnız azaltır, toplamın beşte biri; giriş parçası eklenince yenilenir', async () => {
  const k = kur(); await k.git(94.01); await k.T.yonet(); let b = bekleyen(k), l = k.T.lots.get(k.S); assert.equal(b.length, 1); assert.equal(b[0].side, 'BUY'); assert.equal(b[0].timeInForce, 'GTX'); assert.equal(b[0].reduceOnly, true); assert.equal(Number(b[0].price), 90.832); assert.ok(Math.abs(b[0].origQty - l.miktar / 5) < 0.0011); const ilk = b[0].orderId;
  await k.git(95.45, 95.9); await k.T.yonet(); b = bekleyen(k); assert.equal(b.length, 1, 'eski emir iptal, tek emir'); assert.notEqual(b[0].orderId, ilk); assert.ok(Math.abs(b[0].origQty - l.toplam / 5) < 0.0011); assert.equal(k.E.status().acik[0].hedefBorsada, true); await k.T.yonet(); assert.equal(bekleyen(k)[0].orderId, b[0].orderId, 'değişmeyen emir yeniden gönderilmez');
  assert.equal(k.paper.state.algos.filter(x => x.algoStatus === 'NEW').length, 1, 'stop yerinde'); });
test('bekleyen hedef emriyle beş hedef: her biri kendi fiyatından dolar, stop taşınır, kapanınca borsada emir kalmaz', async () => {
  const k = await tam3(), l = k.T.lots.get(k.S), top = l.miktar; for (const [f, h] of [[90.8, 1], [87.9, 2], [85.1, 3], [81.9, 4]]) { await k.git(f); assert.equal(l.hi, h); assert.ok(Math.abs(l.stopMiktar - l.miktar) < 1e-9, 'stop kalan miktarla'); await k.T.yonet(); assert.equal(bekleyen(k).length, 1); }
  assert.ok(Math.abs(l.miktar - top / 5) < 0.006); assert.ok(Math.abs(l.stop - 85.168) < 0.0011); await k.git(75.9); assert.equal(k.T.lots.size, 0); assert.equal(bekleyen(k).length, 0); const r = k.T.kapali[0]; assert.equal(r.neden, 'SON HEDEF'); assert.equal(r.hedef, 5); assert.equal(r.cikislar[0][1], 90.832, 'hedef fiyatından'); assert.equal(r.cikislar.length, 5);
  assert.ok(Math.abs(r.cikislar.reduce((t, c) => t + (r.ort - c[1]) * c[2], 0) - r.brut) < 0.05); assert.equal(k.emirler.filter(([e, p]) => p?.timeInForce === 'IOC' && p.newClientOrderId.startsWith('FBHH')).length, 0, 'anında emir gerekmedi'); assert.ok(k.paper.state.trades.filter(t => t.maker).length === 5); });
test('iğne: fiyat akışı görmeden dolan hedef de deftere geçer ve stop taşınır; program kapalıyken dolan da', async () => {
  const k = await tam3(), l = k.T.lots.get(k.S), once = l.miktar; k.P.set(k.S, 90.8); await k.paper.handle('GET', '/fapi/v1/order', { params: { symbol: k.S, origClientOrderId: l.tp.kimlik } }); k.P.set(k.S, 93); assert.equal(l.hi, 0); k.st.now += 4000; await k.T.yonet(); assert.equal(l.hi, 1); assert.ok(l.miktar < once); assert.ok(Math.abs(l.stopMiktar - l.miktar) < 1e-9); assert.equal(l.cikislar[0][1], 90.832);
  await k.T.yonet(); k.P.set(k.S, 87.9); await k.paper.handle('GET', '/fapi/v1/order', { params: { symbol: k.S, origClientOrderId: l.tp.kimlik } }); k.P.set(k.S, 89); k.st.now += 60000;
  const E2 = FH.createFiboHacim({ root: k.root, transport: k.tr, credentials: () => ({ apiKey: 'uydurma', secret: 'uydurma' }), armed: () => true, testMode: () => true, clock: () => k.st.now, fetchImpl: async () => { throw new Error('ağ yok'); }, WebSocketImpl: null, autoTimers: false }), l2 = E2._test.lots.get(k.S); assert.ok(l2.tp, 'bekleyen emir kayıtta'); await E2._test.yonet(); assert.equal(l2.hi, 2); assert.ok(Math.abs(l2.stop - l2.ort) < 0.0011, 'stop girişe taşındı'); await E2._test.yonet(); assert.equal(bekleyen(k).length, 1); });
test('hedef emri yarım dolarsa kalan bekler; stop vurunca ya da elle kapanınca bekleyen emir iptal edilir', async () => {
  const k = await tam3(), l = k.T.lots.get(k.S), ham = k.tr._fetchJson, pay = l.tp.miktar, yar = Math.floor(pay * 500) / 1000, once = l.miktar; let kis = true;
  k.tr._fetchJson = async (m, e, o = {}) => { const r = await ham(m, e, o); if (kis && m === 'GET' && e === '/fapi/v1/order' && o.params.origClientOrderId === l.tp?.kimlik) return { ...r, status: 'PARTIALLY_FILLED', executedQty: String(yar), avgPrice: '90.832' }; return r; };
  k.P.set(k.S, 90.833); await k.T.fiyatGeldi(k.S, 90.832, 90.834, k.st.now += 1000); assert.equal(l.hi, 0); assert.ok(Math.abs(once - l.miktar - yar) < 1e-6); assert.ok(Math.abs(l.hedefKalan - (pay - yar)) < 1e-6); await k.T.fiyatGeldi(k.S, 90.832, 90.834, k.st.now += 1000); assert.ok(Math.abs(once - l.miktar - yar) < 1e-6, 'aynı dolum iki kez yazılmaz'); assert.equal(l.cikislar.length, 1); const kim = l.tp.kimlik; await k.T.yonet(); assert.equal(l.tp.kimlik, kim, 'yarım emir yerinde kalır'); kis = false;
  const k2 = await tam3(); await k2.E.kapatId(k2.T.lots.get(k2.S).id); assert.equal(k2.T.lots.size, 0); assert.equal(bekleyen(k2).length, 0); assert.equal(k2.T.kapali[0].neden, 'SEN KAPATTIN');
  const k3 = await tam3(); await k3.git(100.2); k3.st.now += 4000; await k3.T.yonet(); assert.equal(k3.T.lots.size, 0); assert.equal(bekleyen(k3).length, 0); assert.equal(k3.T.kapali[0].hedef, 0); });
test('hedef emri reddedilirse hedef eskisi gibi anında alınır; iptal anında dolan hedef sayılır; iptal edilemeyen emir sonra yeniden iptal edilir', async () => {
  const k = kur(), ham = k.tr._fetchJson; let red = 0; k.tr._fetchJson = async (m, e, o = {}) => { if (m === 'POST' && o.params?.timeInForce === 'GTX') { red++; throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -2022 } }); } return ham(m, e, o); };
  await k.git(94.01, 95.45, 95.9); await k.T.yonet(); await k.T.yonet(); const l = k.T.lots.get(k.S); assert.equal(red, 1, 'ret sonrası ara verilir'); assert.equal(l.tp, null); assert.equal(k.E.status().acik[0].hedefBorsada, false); await k.git(90.8); assert.equal(l.hi, 1); assert.equal(l.cikislar[0][1], 90.8);
  const k2 = kur(); await k2.git(94.01); await k2.T.yonet(); const l2 = k2.T.lots.get(k2.S); k2.P.set(k2.S, 90.8); await k2.paper.handle('GET', '/fapi/v1/order', { params: { symbol: k2.S, origClientOrderId: l2.tp.kimlik } }); k2.P.set(k2.S, 95.45); l2.toplam += 0; l2.miktar = Number((l2.miktar + 1).toFixed(3)); await k2.T.yonet(); assert.equal(l2.hi, 1, 'iptal ederken dolduğu görüldü');
  const k3 = await tam3(), h3 = k3.tr._fetchJson; let kes = true; k3.tr._fetchJson = async (m, e, o = {}) => { if (kes && m === 'DELETE' && e === '/fapi/v1/order') throw Object.assign(new Error('timeout'), { requestSent: true }); return h3(m, e, o); }; await k3.E.kapatId(k3.T.lots.get(k3.S).id); assert.equal(k3.T.lots.size, 0); assert.equal(k3.T.yetim.size, 1); assert.equal(bekleyen(k3).length, 1); kes = false; await k3.T.yetimSil(); assert.equal(k3.T.yetim.size, 0); assert.equal(bekleyen(k3).length, 0); });
test('tepki mumu beklenen coin de önceden hazırlanır: giriş kaldıraç sorgusu beklemez (24.12 O, BIRB)', async () => {
  const mk = s => ({ symbol: s, contractType: 'PERPETUAL', underlyingType: 'COIN', quoteAsset: 'USDT', status: 'TRADING', filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.001' }, { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }] }), ek = { fetchImpl: async u => { if (!u.includes('exchangeInfo')) throw new Error('ağ yok'); return { ok: true, json: async () => ({ symbols: liste(1).map(x => mk(x.symbol)) }) }; } };
  const hz = async sira => { const k = kur({ ek }); k.st.liste = liste(sira); const t = k.T.tablo.get(k.S + '|5'); t.bekleyen = []; for (const x of t.hepsi) x.durum = 'HACIM_YOK'; const tur = async () => { k.st.now += 61000; await k.T.tur(); return k.emirler.filter(([e]) => e === '/fapi/v1/leverage').length; }; return { t, tur }; };
  const a = await hz(1); assert.equal(await a.tur(), 0, 'hacim şartı tutmayan coin hazırlanmaz'); a.t.hepsi[0].durum = 'BOLGEDE'; assert.equal(await a.tur(), 1); assert.equal(await a.tur(), 1, 'hazırlık süresi dolmadan yinelenmez');
  const b = await hz(9); b.t.hepsi[0].durum = 'BOLGEDE'; assert.equal(await b.tur(), 0, 'listede olmayan coin hazırlanmaz'); });
test('kapanış reddedilir ama pozisyon borsada duruyorsa işlem kapandı sayılmaz, yeniden denenir', async () => {
  const k = await tam3(), l = k.T.lots.get(k.S), ham = k.tr._fetchJson; let red = true; k.tr._fetchJson = async (m, e, o = {}) => { if (red && m === 'POST' && o.params?.type === 'MARKET') throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -2022 } }); return ham(m, e, o); };
  const r = await k.E.kapatId(l.id); assert.equal(r.reason, 'KAPANIS_REDDI'); assert.equal(k.T.lots.size, 1); red = false; await k.T.yonet(); assert.equal(k.T.lots.size, 0); assert.equal(k.T.kapali[0].neden, 'SEN KAPATTIN'); assert.equal(bekleyen(k).length, 0); });

test('kurulum: yeni dosya iki listede, uçlar ve kart bağlı, sürüm etiketi aynı', () => {
  assert.match(src('manage.ps1'), /'fibo-hacim\.js'/); assert.match(src('jev-brain/JEV-DEPLOY.ps1'), /'fibo-hacim\.js'/); assert.match(src('jev-brain/JEV-DEPLOY.ps1'), /EXPECTED_RELEASE = 'R2544\.391'/);
  const sv = src('server.js'), of = src('office-dashboard/office-server.js'), h = src('office-dashboard/public/office.html'); assert.ok(sv.includes('(fibo-hacim|alfa)(-grafik)?$')); for (const u of ['/live/fibo-hacim', '/live/fibo-hacim-grafik']) assert.ok(of.includes(`'${u}'`));
  assert.match(sv, /p\.live===true&&b\.confirm!=='LIVE'/); assert.match(sv, /licenseGuard\.canOpenNewTrades/); assert.ok(h.includes('id="fiboCard"')); assert.ok(h.includes('renderFibo(s)')); assert.ok(h.includes("for(const k of ['fiboCard','alfaCard','strSekme'])keep.add(k)")); assert.match(of, /2\.5\.331-R2544\.391-JEV-Brain/); assert.equal(FH.FIBO_VERSION, 'R2544.391-FIBO-HACIM'); });

// ---- R2544.379 beyin (kullanıcı 25.12: "beyin bu stratejiye uyumlu olsun, net öğrensin, çıkarım yapsın") ----
const sira = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };
const satirlar = (k, ad) => { const d = path.join(k.root, 'data', 'fibo-hacim', 'beyin'); return fs.readdirSync(d).filter(f => f.startsWith(ad + '-')).flatMap(f => fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').map(x => JSON.parse(x))); };
const gitB = async (k, ...f) => { for (const x of f) { await k.git(x); await sira(); } };

test('beyin: karar sonuçtan önce yazılır, izleme robotun kapanan işlemiyle aynı sonucu bulur', async () => {
  const k = kur(); await gitB(k, 94.01, 95.45, 95.85); const t = satirlar(k, 'tahmin'); assert.equal(t.length, 1); assert.equal(satirlar(k, 'sonuc').length === 0, true); assert.ok(['GIR', 'GIRME', 'EMIN_DEGIL'].includes(t[0].karar)); assert.ok(t[0].neden.length > 20); assert.equal(t[0].engel, null);
  await gitB(k, 90.7, 87.9, 85.1, 81.9, 75.9); assert.equal(k.T.lots.size, 0); const r = k.T.kapali[0], s = satirlar(k, 'sonuc'), g = satirlar(k, 'gercek'); assert.equal(s.length, 1); assert.ok(t[0].yazildi <= s[0].bitti); assert.equal(s[0].id, t[0].id); assert.equal(s[0].karar, t[0].karar); assert.equal(s[0].hedef, r.hedef); assert.ok(Math.abs(s[0].usd - r.net) < 1.2, `beyin ${s[0].usd} robot ${r.net}`); assert.equal(s[0].lot, r.id); assert.equal(g[0].lot, r.id); assert.equal(g[0].net, r.net); });

test('beyin: stop olan işlemi de aynı sonuçla öğrenir ve nedenini yazar', async () => {
  const k = kur(); await gitB(k, 94.01, 95.45, 95.85, 100.2); k.st.now += 3000; await gitB(k, 100.2); const r = k.T.kapali[0], s = satirlar(k, 'sonuc')[0]; assert.ok(r.net < 0); assert.ok(Math.abs(s.usd - r.net) < 1.5, `beyin ${s.usd} robot ${r.net}`); assert.match(s.otopsi, /stop/); assert.equal(s.dogru, s.karar === 'EMIN_DEGIL' ? null : s.karar === 'GIRME'); });

test('çırak beyin girişi engellemez ve geciktirmez: GİRME dese de, hata verse de robot işlemini açar', async () => {
  const k = kur(), B = k.T.beyin; for (const r of B._test.bellek()) { r.y = -5; r.e = null; } B._test.tazele(); await gitB(k, 94.01); assert.equal(satirlar(k, 'tahmin')[0].karar, 'GIRME'); assert.equal(k.T.lots.size, 1); assert.equal(k.giris().length, 1);
  const h = kur(); h.T.beyin.sinyal = () => { throw new Error('deneme arızası'); }; h.T.beyin.fiyat = () => { throw new Error('deneme arızası'); }; await gitB(h, 94.01, 90.7); assert.equal(h.T.lots.size, 1); assert.ok(h.T.lots.get(h.S).hi >= 1); assert.match(h.E.status().sonHata.ne, /beyin/); });

test('beyin: listede olmayan coinin sinyalini de izler; emir gitmez, aynı sinyal bir kez yazılır', async () => {
  const k = kur(); k.st.liste = liste(9); k.st.now += 2000; await gitB(k, 94.01, 94.1, 94.2, 94.3); assert.equal(k.giris().length, 0); const t = satirlar(k, 'tahmin'); assert.equal(t.length, 1); assert.equal(t[0].engel, 'LISTEDE_DEGIL'); await gitB(k, 90.7, 87.9, 85.1, 81.9, 75.9); const s = satirlar(k, 'sonuc'); assert.equal(s.length, 1); assert.ok(s[0].usd > 0); assert.equal(s[0].lot, null); assert.equal(k.giris().length, 0); const d = k.E.status().beyin; assert.equal(d.karne.n, 1); assert.equal(d.hafiza.canli, 1); });

test('beyin: elle kapatılan işlemin gerçek sonucunu yazar, plana bırakılsaydı sonucunu da öğrenir', async () => {
  const k = kur(); await gitB(k, 94.01, 95.45, 95.85); const l = k.T.lots.get(k.S); await k.E.kapatId(l.id); await sira(); assert.equal(k.T.lots.size, 0); assert.equal(satirlar(k, 'gercek')[0].neden, 'SEN KAPATTIN'); assert.equal(k.E.status().beyin.acik.length, 1); await gitB(k, 90.7, 87.9, 85.1, 81.9, 75.9); const s = satirlar(k, 'sonuc'); assert.equal(s.length, 1); assert.equal(s[0].hedef, 5); const e = k.E.status().beyin.son[0]; assert.equal(e.gercek.neden, 'SEN KAPATTIN'); assert.ok(e.usd > e.gercek.net); });

test('beyin: 0,786 ötesinde kapanan mum izlemeyi de bitirir', async () => {
  const k = kur(); await gitB(k, 94.01, 95.45, 95.85); const b = k.T.mum.get(k.S + '|5'), t = b[b.length - 1][0] + DK5; k.st.now = t + DK5 + 300; await gitB(k, 97.6); b.push([t, 95.8, 97.8, 95.5, 97.6, 900, 500]); await k.T.mumKapandi(k.S, 5); await sira(); const s = satirlar(k, 'sonuc'); assert.equal(k.T.kapali[0].neden, '0,786 KAPANIŞ'); assert.equal(s[0].cikis, '0,786 KAPANIŞ'); assert.ok(Math.abs(s[0].usd - k.T.kapali[0].net) < 1.2); });

test('akıl hocası beyin: GİRME dediği sinyale robot girmez ama sonucu izlenir; GİR ve EMİN DEĞİL\'de strateji sürer; düğme kapalıysa ya da hata verirse karışmaz', async () => {
  const kurH = (y, cfg = {}) => { const k = kur({ cfg }), B = k.T.beyin._test; for (const r of B.bellek()) { r.y = y + (r.y % 1) / 10; r.e = null; } B.tazele(); B.D().yetki = { hoca: true, at: 1, n: 100, son: null }; return k; };
  const k = kurH(-3); await gitB(k, 94.01, 94.1, 95.45); assert.equal(k.giris().length, 0); assert.equal(k.T.lots.size, 0); assert.ok(k.E.status().olaylar.some(o => o.neden === 'BEYIN_GIRME')); const t = satirlar(k, 'tahmin'); assert.equal(t.length, 1); assert.equal(t[0].karar, 'GIRME'); await gitB(k, 95.85, 90.7, 87.9, 85.1, 81.9, 75.9); const s = satirlar(k, 'sonuc'); assert.equal(s.length, 1); assert.equal(s[0].hoca, 'GIRILMEDI'); assert.equal(k.giris().length, 0);
  const g = kurH(3); await gitB(g, 94.01); assert.equal(g.T.lots.size, 1); assert.equal(satirlar(g, 'tahmin')[0].karar, 'GIR'); const d = kurH(-3, { hoca: false }); await gitB(d, 94.01); assert.equal(d.T.lots.size, 1); const h = kurH(-3); h.T.beyin.denetle = () => { throw new Error('deneme arızası'); }; await gitB(h, 94.01); assert.equal(h.T.lots.size, 1); });

test('akıl hocası beyin açık işleme dokunmaz: stop, hedef ve ek parçalar aynı sürer', async () => {
  const k = kur(); await gitB(k, 94.01); const B = k.T.beyin._test; B.D().yetki = { hoca: true, at: 1, n: 100, son: null }; for (const r of B.bellek()) { r.y = -5; r.e = null; } B.tazele(); await gitB(k, 95.45, 95.85); assert.equal(k.T.lots.get(k.S).dolu.length, 3); await gitB(k, 90.7, 87.9, 85.1, 81.9, 75.9); assert.equal(k.T.kapali[0].hedef, 5); });

// ---- R2544.380 (kullanıcı 25.12: "officede gereksiz kullanılmayan kartları kaldır, daha profesyonel hale getir") ----
test('R2544.380 Office: tek strateji açıkken duran kartlar kalkar, tek başlatma düğmesi, sonuç çizgisi', () => { const h = src('office-dashboard/public/office.html');
  for (const k of ['#spartacusCard', '#ccCard', '#walletCard', '#sepetCard', '.wrap>section.row2']) assert.ok(h.includes('body.fb-tek.sp-tek-cati:not(.fb-arsiv) ' + k), k);
  assert.ok(h.includes('id="fbArsiv"')); assert.ok(h.includes("if(AL.sekme==='alfa'&&AL.son)alCanliya();else fbBasla();return;}")); assert.ok(h.includes('Kazandıracağı kanıtlı mı? HAYIR')); assert.ok(!h.includes('data-fb="basla"') && !h.includes("dg('basla'"));
  for (const id of ['fbUst', 'fbAcik', 'fbListe', 'fbGraf', 'fbEk', 'fbAyar', 'fbAnah', 'fbKapanan', 'fbOlay', 'fbDen', 'fbBeyin']) assert.equal(h.split(`id="${id}"`).length, 2, id); });

// R2544.381 (kullanıcı 25.12: "5 dakikalıkta işlem açınca 15 dakika grafikte fiboyu göstermiyor"; 15 dk fitil uçlarını işaretledi)
const onbes = b => { const o = []; for (const x of b) { const t = Math.floor(x[0] / 9e5) * 9e5, c = o[o.length - 1]; if (!c || c[0] !== t) o.push([t, ...x.slice(1)]); else { c[2] = Math.max(c[2], x[2]); c[3] = Math.min(c[3], x[3]); c[4] = x[4]; c[5] += x[5]; c[6] += x[6]; } } return o; };
test('R2544.381 5 dk işlemin Fibo çizimi 15 dk grafikte de aynı fiyatlarla görünür; hacimler 5 dk mumlarından', async () => {
  const b = mumlar(), k = kur({ b }); k.T.mum.set(k.S + '|15', onbes(b)); k.T.yenidenTara(k.S, 15); const once5 = k.E.grafik(k.S, 5);
  const bos = k.E.grafik(k.S, 15); assert.equal(bos.cizim.dk, 5, 'işlem yokken de 15 dk çizimi yoksa 5 dk çizimi görünür'); assert.equal(bos.islem, null);
  await k.git(93, 94.1); assert.equal(k.T.lots.size, 1); const g5 = k.E.grafik(k.S, 5), g = k.E.grafik(k.S, 15);
  assert.equal(g.dk, 15); assert.equal(g.cizim.dk, 5); assert.equal(g.cizim.durum, 'ISLEMDE'); assert.equal(g.cizim.bir, 100); assert.equal(g.cizim.sifir, 88); assert.deepEqual(g.cizim.seviye, g5.cizim.seviye); assert.deepEqual(g.cizim.hacim, g5.cizim.hacim); assert.equal(g.cizim.hacim.bacak, once5.cizim.hacim.bacak);
  const p = g.mumlar.find(x => x[0] === g.cizim.t1), q = g.mumlar.find(x => x[0] === g.cizim.t0); assert.equal(p[2], 100, '1 noktası o fiyatı gören 15 dk mumunda'); assert.equal(q[3], 88, '0 noktası o fiyatı gören 15 dk mumunda');
  assert.equal(g.islem.ort, g5.islem.ort); assert.deepEqual(g.dolar, g5.dolar); assert.equal(g5.cizim.t1, once5.cizim.t1); });
test('R2544.381 15 dk fitil uçları: aşılan uç listeden çıkar, yalnız iki yanından uzun olan sayılır', () => {
  const m = (h, l) => [0, 10, h, l, 10, 1, 1], b = [m(11, 9), m(11, 9), m(11, 9), m(15, 9), m(11, 9), m(11, 9), m(11, 9), m(11, 6), m(11, 9), m(11, 9), m(11, 9)].map((x, i) => [i * 9e5, ...x.slice(1)]);
  assert.deepEqual(FH.fitiller(b), [{ t: 3 * 9e5, yon: 'ust', fiyat: 15 }, { t: 7 * 9e5, yon: 'alt', fiyat: 6 }]);
  assert.deepEqual(FH.fitiller([...b, [11 * 9e5, 10, 15.1, 9, 10, 1, 1]]).map(x => x.yon), ['alt'], 'üstünden geçilen tepe silinir'); assert.deepEqual(FH.fitiller([]), []); assert.deepEqual(FH.fitiller(undefined), []); });
test('R2544.381 fitil uçları yalnız ekranda; giriş, stop ve hedef kodunda kullanılmaz', () => { const t = src('fibo-hacim.js'); assert.equal((t.match(/fitiller\(/g) || []).length, 2, 'bir tanım, bir grafik kullanımı'); const h = src('office-dashboard/public/office.html'); assert.match(h, /yalnız bilgi, işlem kararına girmez/); assert.match(h, /dakikalık \$\{o\.islem\?'işlemin':'grafiğin'\} çizimi/); });

// ---- R2544.382 fitil emri ----
const fitilEmri = k => k.paper.state.orders.filter(o => String(o.clientOrderId).startsWith('FBHF') && o.resting && o.status === 'NEW');
// 1 = 100, 0 = 88 → emir 101,2; stop 104,032; hedef 88 (alttaki fitil). İlk işlem 0,786 kapanışıyla (97,432) kapanır.
async function fitilli(cfg = {}, ayar = {}) { const k = await acik({ cfg: { fitil: true, ...cfg }, ...ayar }); await mumEkle(k, [97.2, 98, 97, 97.6, 900, 500]); assert.equal(k.T.kapali.length, 1); assert.equal(k.T.kapali[0].neden, '0,786 KAPANIŞ'); return k; }
test('R2544.382 fitil emri kapalı gelir; kapalıyken stoptan sonra hiçbir emir konmaz', async () => {
  assert.equal(FH.ayarDuzelt({}).fitil, false); assert.equal(FH.ayarDuzelt({ fitil: 'evet' }).fitil, false); const k = await fitilli({ fitil: false }); await k.T.fitilTur(); assert.equal(k.T.fitil.size, 0); assert.equal(fitilEmri(k).length, 0); });
test('R2544.382 ilk işlem stop olunca 1,1 seviyesine süreli SHORT konur', async () => {
  const k = await fitilli(); await k.T.fitilTur(); const o = fitilEmri(k); assert.equal(o.length, 1); assert.equal(o[0].side, 'SELL'); assert.equal(o[0].timeInForce, 'GTD'); assert.ok(Math.abs(Number(o[0].price) - 101.2) < 0.0011); assert.equal(o[0].reduceOnly, false);
  assert.ok(Math.abs(o[0].origQty * 101.2 - 490) < 0.2, 'marjın %70i × kaldıraç'); const om = o[0].goodTillDate - k.st.now; assert.ok(om > 6e5 && om <= 9e5, 'en çok 15 dk ömür: ' + om);
  const b = k.E.status().fitilEmirleri[0]; assert.equal(b.borsada, true); assert.ok(b.hedefUsd > 0 && b.stopUsd < 0); assert.equal(k.E.grafik(k.S, 5).fitilEmri.fiyat, 101.2); assert.equal(k.T.lots.size, 0);
  assert.ok(k.notlar.some(([a, , p]) => a === 'FIBO_HACIM_FITIL' && p.olay === 'KONDU')); });
test('R2544.382 iğne gelince dolar, stopu 1,336 olur, alttaki fitilde (TP2) tamamı kapanır; beyne ilk işlem gibi yazılmaz', async () => {
  const k = await fitilli(); await k.T.fitilTur(); await k.git(99, 101.3); await k.T.fitilTur(); const l = k.T.lots.get(k.S); assert.ok(l); assert.equal(l.neden, 'FITIL'); assert.equal(l.side, 'SHORT'); assert.ok(Math.abs(l.stop - 104.032) < 0.0011); assert.equal(k.T.fitil.size, 0);
  await mumEkle(k, [97.6, 101.4, 97.5, 98.5, 30000, 24000]); assert.equal(k.T.lots.size, 1, '0,786 kapanışı ve aşırı hacim fitil işlemini kapatmaz'); await k.git(96, 94, 90.5, 88.1); assert.equal(k.T.lots.size, 1, 'TP1 fiyatında satılmaz'); assert.equal(l.dolu.length, 1, 'parça eklenmez');
  await k.git(87.9); await k.T.yonet(); assert.equal(k.T.lots.size, 0); const r = k.T.kapali[1]; assert.equal(r.tur, 'FITIL'); assert.equal(r.neden, 'SON HEDEF'); assert.ok(r.okundu, 'dolum dökümü ilk işlemin çıkışını saymaz'); const bek = r.toplam * (r.ort - r.cikislar[0][1]) - r.ucret; assert.ok(Math.abs(r.net - bek) < 0.01, r.net + ' / ' + bek); assert.ok(r.net > 62 && r.net < 66, String(r.net));
  const st = k.E.status(); assert.equal(st.karneFitil.TEST.n, 1); assert.equal(st.karne.TEST.n, 2); assert.equal(k.T.fitil.size, 0, 'fitil işleminden sonra ikinci fitil emri yok'); assert.equal(k.E.grafik(k.S, 5, r.id).dolar.hedef.length, 1); });
test('R2544.382 fitil işlemi 1,336 stopunda kapanır, zararı sınırlı', async () => {
  const k = await fitilli(); await k.T.fitilTur(); await k.git(101.3); await k.git(103, 104.1); await k.T.yonet(); k.st.now += 3000; await k.git(104.1); await k.T.yonet(); assert.equal(k.T.lots.size, 0); const r = k.T.kapali[1]; assert.equal(r.neden, 'FİTİL STOPU'); assert.ok(r.net < -13 && r.net > -16, String(r.net)); });
test('R2544.382 stop anında fiyat zaten 1,1 üstündeyse emir hemen dolar', async () => {
  const k = await acik({ cfg: { fitil: true } }); await k.git(101.5); await k.T.yonet(); k.st.now += 3000; await k.git(101.5); await k.T.yonet(); assert.equal(k.T.kapali[0].neden, '1 NOKTASI'); await k.T.fitilTur(); const l = k.T.lots.get(k.S); assert.equal(l?.neden, 'FITIL'); assert.ok(Math.abs(l.ort - 101.5) < 0.002, 'emir fiyatından kötü dolmaz: ' + l.ort); assert.ok(l.stop > l.ort); });
test('R2544.383 stop anında fiyat fitil emrinin stop yerini de geçmişse emir hiç konmaz', async () => {
  const k = await acik({ cfg: { fitil: true } }); await k.git(105); await k.T.yonet(); k.st.now += 3000; await k.git(105); await k.T.yonet(); assert.equal(k.T.kapali.length, 1); await k.T.fitilTur(); await k.T.fitilTur(); assert.equal(k.T.lots.size, 0); assert.equal(k.T.kapali.length, 1, 'aç-kapa işlemi yok'); assert.equal(k.T.fitil.size, 0); assert.equal(fitilEmri(k).length, 0); });
test('R2544.382 emir çekilir: 0 noktasına inince, sistem durunca, listeden düşünce, işlem sayısı dolunca, düğme kapanınca, 24 saat dolunca', async () => {
  let k = await fitilli(); await k.T.fitilTur(); await k.git(90, 87.9); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0); assert.equal(k.T.fitil.size, 0); await k.git(101.5); await k.T.fitilTur(); assert.equal(k.T.lots.size, 0);
  k = await fitilli(); await k.T.fitilTur(); k.st.armed = false; k.st.now += 500; await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0, 'sistem durdu'); assert.equal(k.T.fitil.size, 1); k.st.armed = true; k.st.now += 5000; await k.git(97); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 1, 'başlayınca yeniden konur');
  k.st.liste = liste(12); k.st.now += 2000; await k.git(97); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0, 'listeden düştü'); k.st.liste = liste(1); k.st.now += 5000; await k.git(97); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 1);
  k.T.lots.set('BASKAUSDT', { sym: 'BASKAUSDT', mode: 'TEST', id: 'x', girisler: [[0]], cikislar: [], f: {}, dolu: [], marj: 70 }); k.E.setConfig({ maxPositions: 1 }); k.st.now += 1000; await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0, 'işlem sayısı dolu'); assert.equal(k.E.status().fitilEmirleri[0].neden, 'ISLEM_SAYISI_DOLU'); k.T.lots.delete('BASKAUSDT');
  k.st.now += 5000; await k.git(97); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 1); k.E.setConfig({ fitil: false }); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0); assert.equal(k.T.fitil.size, 0);
  k = await fitilli(); await k.T.fitilTur(); k.st.now += 864e5; await k.T.fitilTur(); assert.equal(k.T.fitil.size, 0); assert.equal(fitilEmri(k).length, 0); });
test('R2544.382 emrin ömrü bitmeden yenilenir; marj değişirse yeni büyüklükle konur; robot susarsa borsa emri siler', async () => {
  const k = await fitilli(); await k.T.fitilTur(); const a = fitilEmri(k)[0]; k.st.now += 5 * 6e4; await k.git(97); await k.T.fitilTur(); assert.equal(fitilEmri(k)[0].orderId, a.orderId, 'erken yenilenmez'); k.st.now += 7 * 6e4; await k.git(97); await k.T.fitilTur(); const b = fitilEmri(k); assert.equal(b.length, 1); assert.notEqual(b[0].orderId, a.orderId); assert.equal(a.status, 'CANCELED');
  k.E.setConfig({ marginQuote: 35 }); await k.T.fitilTur(); const c = fitilEmri(k); assert.equal(c.length, 1); assert.ok(Math.abs(c[0].origQty * 101.2 - 245) < 0.2);
  k.st.now += 16 * 6e4; k.P.set(k.S, 101.5); const q = await k.tr._fetchJson('GET', '/fapi/v1/order', { params: { symbol: k.S, origClientOrderId: c[0].clientOrderId } }); assert.equal(q.status, 'EXPIRED', 'süresi dolan emir sonradan dolmaz'); });
test('R2544.382 aynı coinde yeni çizim girişi önceliklidir; fitil emri çekilir', async () => {
  const k = await fitilli(); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 1); k.T.lots.set(k.S, { sym: k.S, mode: 'TEST', id: 'yeni', neden: 'BOLGE', isliyor: true, girisler: [[k.st.now]], cikislar: [], f: {}, dolu: [], marj: 70 }); await k.T.fitilTur(); assert.equal(fitilEmri(k).length, 0); assert.equal(k.T.fitil.size, 0); });
test('R2544.384 boşta fitil marjı kadar (marjın %70i) bakiye yoksa fitil emri beklemede kalır', async () => {
  const F = fs.readFileSync(path.join(__dirname, '..', 'fibo-hacim.js'), 'utf8'), g = /function fitilBakiye\(e\) \{([\s\S]*?)\n  async function fitilOku/.exec(F)[1].replace(/\}\s*$/, ''), hesap = (w, max, lotlar = []) => new Function('kip', 'balance', 'sayi', 'lots', 'fitil', 'cfg', 'lotSayi', 'e', 'FITIL', g)(() => 'LIVE', () => ({ ok: true, kip: 'LIVE', wallet: w }), v => v, new Map(lotlar.map((m, i) => [i, { mode: 'LIVE', marj: m }])), new Map(), { marginQuote: 60, maxPositions: max }, () => lotlar.length, {}, FH.FITIL);
  assert.equal(hesap(164, 2), true); assert.equal(hesap(41, 2), false); assert.equal(hesap(43, 5), true); assert.equal(hesap(103, 2, [60]), true); assert.equal(hesap(101, 2, [60]), false); });
test('R2544.382 program yeniden başlayınca bekleyen emir dosyadan sürer; kapalıyken dolduysa stop konur', async () => {
  const k = await fitilli(); await k.T.fitilTur(); const e = JSON.parse(fs.readFileSync(path.join(k.root, 'data', 'fibo-hacim', 'fitil-emri.json'), 'utf8')); assert.equal(e.length, 1); assert.ok(e[0].emir.kimlik.startsWith('FBHF')); k.st.now += 1000; k.P.set(k.S, 101.4); // program kapalıyken iğne
  const E2 = FH.createFiboHacim({ root: k.root, transport: k.tr, credentials: () => ({ apiKey: 'uydurma', secret: 'uydurma' }), armed: () => true, testMode: () => true, clock: () => k.st.now, fetchImpl: async () => { throw new Error('ağ yok'); }, WebSocketImpl: null, autoTimers: false, tickerRows: () => k.st.liste }); k.st.now += 5000; await E2._test.fitilTur(); const l = E2._test.lots.get(k.S); assert.equal(l?.neden, 'FITIL'); assert.ok(l.stopId !== null); assert.ok(Math.abs(l.stop - 104.032) < 0.0011); assert.equal(E2._test.fitil.size, 0); });
test('R2544.382 borsa emri reddederse ya da cevap gelmezse iki emir konmaz', async () => {
  let k = await fitilli(); const ham = k.tr._fetchJson; let n = 0; k.tr._fetchJson = async (m, e, o = {}) => { if (m === 'POST' && o.params?.timeInForce === 'GTD') { n++; throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -2019 } }); } return ham(m, e, o); }; await k.T.fitilTur(); await k.T.fitilTur(); assert.equal(n, 1, 'redden sonra beklenir'); assert.equal(k.E.status().fitilEmirleri[0].neden, 'BAKIYE_YETMEDI');
  k = await fitilli(); const h2 = k.tr._fetchJson; n = 0; k.tr._fetchJson = async (m, e, o = {}) => { const r = await h2(m, e, o); if (m === 'POST' && o.params?.timeInForce === 'GTD') { n++; throw Object.assign(new Error('BINANCE_REQUEST_TIMEOUT'), { requestSent: true }); } return r; }; await k.T.fitilTur(); k.st.now += 4000; await k.git(97); await k.T.fitilTur(); assert.equal(n, 1); assert.equal(fitilEmri(k).length, 1, 'cevapsız emir sorguyla bulunur'); });
test('R2544.382 elle kapatılan ya da TP2 alan işlemden sonra fitil emri konmaz', async () => {
  let k = await acik({ cfg: { fitil: true } }); await k.E.kapatId(k.T.lots.get(k.S).id); await k.T.fitilTur(); assert.equal(k.T.fitil.size, 0); k = await acik({ cfg: { fitil: true } }); await k.git(90.8, 87.9); k.T.lots.get(k.S); await k.git(96); await k.T.yonet(); k.st.now += 3000; await k.git(96); await k.T.yonet(); assert.equal(k.T.lots.size, 0); assert.equal(k.T.fitil.size, 0); });
test('R2544.382 borsada fitil emri beklerken TEST/CANLI değişmez; çekilince değişir', async () => {
  const k = await fitilli(); assert.equal(k.E.bekleyenEmir(), false); await k.T.fitilTur(); assert.equal(k.E.bekleyenEmir(), true); k.st.armed = false; k.st.now += 500; await k.T.fitilTur(); assert.equal(k.E.bekleyenEmir(), false);
  const lc = src('live-controller.js'); assert.equal(lc.split("if(fiboInst?.bekleyenEmir?.())").length, 3, 'iki kip yolu da bakar'); });
test('R2544.382 Office: fitil düğmesi, bekleyen emir tablosu ve grafik çizgileri; ayar yolu fitil alanını geçirir', () => { const h = src('office-dashboard/public/office.html'); for (const x of ["an('fitil',", 'p.fitilEmirleri', 'o.fitilEmri', "'FİTİL STOPU'", 'Kazandıracağı kanıtlı mı? HAYIR. 30 günlük']) assert.ok(h.includes(x), x); assert.match(src('office-dashboard/office-server.js'), /'hoca', 'fitil'\]\) if \(typeof b\[k\]/); assert.match(src('server.js'), /\['tek','hoca','fitil'\]\)\]\)if\(typeof b/); });

test('R2544.383 uzaktan kapatma: onaysız ve robot çalışırken olmaz, dosyaları kapatmadan hazırda bekletir; MAC yalnız ev ağından', () => {
  const sv = src('server.js'), k = sv.slice(sv.indexOf("u.pathname==='/live/pc-guc'"), sv.indexOf('// R2544.217 SPARTACUS STRATEJİSİ — durum + ayar'));
  const onay = k.indexOf("b?.confirm!=='PC_KAPAT'"), robot = k.indexOf('fiboHacim.status().armed)return send(res,409'), kapat = k.indexOf("'shutdown.exe'),['/h']");
  assert.ok(onay > 0 && robot > onay && kapat > robot); assert.doesNotMatch(k, /'\/s'|'\/r'|'\/f'/);
  const pcMac = new Function(sv.match(/function pcMac\(ag\)\{.*\}\n/)[0] + 'return pcMac;')();
  assert.equal(pcMac({ Tailscale: [{ family: 'IPv4', address: '100.64.0.5', mac: '11:11:11:11:11:11', internal: false }], Ethernet: [{ family: 'IPv6', address: 'fe80::1', mac: '22:22:22:22:22:22', internal: false }, { family: 'IPv4', address: '192.168.1.20', mac: '22:22:22:22:22:22', internal: false }] }), '22:22:22:22:22:22');
  assert.equal(pcMac({ lo: [{ family: 'IPv4', address: '127.0.0.1', mac: '00:00:00:00:00:00', internal: true }] }), null);
});

test('R2544.384 yarım dolan giriş (GWEI 25.12): kalan miktar aynı seviyede tamamlanır, marj aşılmaz; fiyat uzaklaşır ya da TP1 alınırsa tamamlanmaz', async () => {
  const yarim = (k, sinir) => { const ham = k.tr._fetchJson; k.sinir = sinir; k.tr._fetchJson = async (m, e, o = {}) => ham(m, e, m === 'POST' && e === '/fapi/v1/order' && String(o.params.newClientOrderId).startsWith('FBHE') && +o.params.quantity > k.sinir ? { ...o, params: { ...o.params, quantity: String(k.sinir) } } : o); };
  let k = kur({ cfg: { marginQuote: 40 } }); yarim(k, 0.1); await k.git(94.01); let l = k.T.lots.get(k.S), tam = 400 / 3 / 94; assert.equal(l.miktar, 0.1); assert.deepEqual(l.dolu, [0]); assert.ok(Math.abs(l.eksik[0] - (tam - 0.1)) < 0.0015, 'eksik ' + l.eksik[0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(k.root, 'data', 'fibo-hacim', 'acik.json'), 'utf8'))[0].eksik[0], l.eksik[0], 'yeniden başlatmada unutulmaz');
  await k.git(93.5); assert.equal(l.miktar, 0.1, 'seviyeden kötü fiyattan eklenmez'); k.sinir = 0.5; await k.git(94.02); assert.ok(Math.abs(l.miktar - 0.6) < 1e-9); k.sinir = 99; await k.git(94.02); assert.ok(Math.abs(l.miktar * l.ort - 400 / 3) < 0.3, 'ilk parça tamam: ' + l.miktar * l.ort); assert.deepEqual(l.eksik, {}); assert.equal(l.stopMiktar, l.miktar, 'stop bütün miktarı korur');
  const n = k.giris().length; await k.git(94.02, 94.03); assert.equal(k.giris().length, n, 'tamamlanınca emir bitmiştir'); await k.git(95.45, 95.9); assert.ok(Math.abs(l.toplam * l.ort - 400) < 1, 'marj × kaldıraç aşılmaz: ' + l.toplam * l.ort);
  k = kur({ cfg: { marginQuote: 40 } }); yarim(k, 0.1); await k.git(94.01); l = k.T.lots.get(k.S); k.sinir = 99; await k.git(90.8); assert.equal(l.hi, 1); await k.git(94.02); assert.ok(l.miktar < 0.1, 'TP1 alındıktan sonra ekleme yok');
  k = kur({ cfg: { marginQuote: 40 } }); yarim(k, 1); await k.git(95.95); l = k.T.lots.get(k.S); assert.deepEqual(Object.keys(l.eksik), ['0', '1', '2']); k.sinir = 99; await k.git(95.95); assert.ok(Math.abs(l.toplam * l.ort - 400) < 5, 'üç parça birden: ' + l.toplam * l.ort); assert.deepEqual(l.eksik, {}); });

// ---- R2544.384 fitil emri: marjın %70'i, coinin izin verdiği en yüksek kaldıraç (kullanıcı 25.12, CAP) ----
const BRAKET = [{ notionalFloor: 0, notionalCap: 5000, initialLeverage: 50, maintMarginRatio: 0.015 }, { notionalFloor: 5000, notionalCap: 10000, initialLeverage: 20, maintMarginRatio: 0.025 }];
const braketli = (k, B = BRAKET, izin = 125) => { const ham = k.tr._fetchJson; k.kal = []; k.tr._fetchJson = async (m, e, o = {}) => { if (e === '/fapi/v1/leverageBracket') return [{ symbol: o.params.symbol, brackets: B }]; if (e === '/fapi/v1/leverage') { k.kal.push(+o.params.leverage); if (+o.params.leverage > izin) throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -4028 } }); } return ham(m, e, o); }; return k; };
async function fitilli384(B, izin) { const k = braketli(kur({ cfg: { fitil: true, marginQuote: 40 } }), B, izin); await k.git(94.01, 95.45, 95.9); await mumEkle(k, [97.2, 98, 97, 97.6, 900, 500]); await mumEkle(k, [97.2, 98, 97, 97.6, 900, 500]); assert.equal(k.T.kapali[0]?.neden, '0,786 KAPANIŞ'); await k.T.fitilTur(); return k; }
test('R2544.384 fitil kaldıracı: coinin izni, büyüklük basamağı ve tasfiye stoptan sonra şartı', () => {
  const f = FH.fitilKaldirac, B = BRAKET; assert.equal(f(B, 28, 0.0139, 10).kaldirac, 29, 'BIRB: 50x izinli ama tasfiye stoptan önce gelirdi'); assert.equal(f(B, 28, 0.0001, 10).kaldirac, 49);
  assert.equal(f([{ notionalFloor: 0, notionalCap: 10000, initialLeverage: 10, maintMarginRatio: 0.05 }], 28, 0.0114, 10).kaldirac, 10, 'CAP: Binance en çok 10x'); assert.equal(f(B, 400, 0.001, 10).kaldirac, 20, 'büyük pozisyonda üst basamağın izni'); assert.equal(f(B, 28, 0.09, 10), null); assert.equal(f([], 28, 0.01, 10), null); assert.equal(f(undefined, 28, 0.01, 10), null);
  for (const u of [0.005, 0.01, 0.02, 0.04]) { const x = f(B, 28, u, 10); assert.ok(1 / x.kaldirac - 0.015 >= u + 0.005 - 1e-12, 'tasfiye payı'); } });
test("R2544.384 stoptan sonra fitil emri marjın %70'i ve en yüksek kaldıraçla konur; dolunca tek hedef, stop aynı yerde; sonraki işlem kendi kaldıracına döner", async () => {
  const k = await fitilli384(), o = fitilEmri(k)[0], b = k.E.status().fitilEmirleri[0]; assert.equal(b.marj, 28); assert.equal(b.kaldirac, 20, 'stop uzaklığı %2,8: 1/20 − 0,015 − 0,005 ≥ 0,028'); assert.ok(Math.abs(o.origQty * 101.2 - 560) < 0.2); assert.deepEqual(k.kal, [10, 20]);
  await k.git(99, 101.3); await k.T.fitilTur(); const l = k.T.lots.get(k.S); assert.equal(l.neden, 'FITIL'); assert.equal(l.kaldirac, 20); assert.equal(l.marj, 28); assert.ok(Math.abs(l.stop - 104.032) < 0.0011, 'stop 1,336: ' + l.stop); await k.git(96, 88.1); assert.equal(k.T.lots.size, 1); await k.git(87.9); await k.T.yonet(); assert.equal(k.T.lots.size, 0); assert.ok(k.T.kapali[1].net > 70);
  await k.T.hazirla(k.S); assert.equal(k.kal.at(-1), 10, 'yeni işlemden önce kaldıraç geri alınır'); const n = k.kal.length; await k.T.hazirla(k.S); assert.equal(k.kal.length, n, 'bir kez'); });
test('R2544.384 fitil emri beklerken aynı coinde yeni çizim girişi gelirse önce fitil emri çekilir, işlem kendi kaldıracıyla açılır', async () => {
  const k = await fitilli384(), o = fitilEmri(k)[0]; assert.equal(k.kal.at(-1), 20); k.T.tablo.get(k.S + '|5').bekleyen = [{ y: -1, bir: 99, sifir: 90, boy: 9, anahtar: 'yeni', t1: 1, t0: 2, hacim: { ok: true } }];
  await k.git(94.6); const l = k.T.lots.get(k.S); assert.equal(l?.neden, 'BOLGE'); assert.equal(o.status, 'CANCELED'); assert.equal(k.T.fitil.size, 0); assert.equal(k.kal.at(-1), 10); assert.equal(l.kaldirac, 10); assert.equal(l.marj, 40); });
test('R2544.384 ilk işlemin marjı yetmezse bekleyen fitil emri yer açar', async () => {
  const k = await fitilli384(), S2 = 'COIN1USDT', ham = k.tr._fetchJson, o = fitilEmri(k)[0]; let red = 1; k.T.sembol.set(S2, { tik: 0.001, adim: 0.001, enAz: 0.001, enAzDolar: 5 });
  k.tr._fetchJson = async (m, e, p = {}) => { if (red && m === 'POST' && e === '/fapi/v1/order' && p.params.symbol === S2) { red--; throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -2019 } }); } return ham(m, e, p); };
  const git2 = async x => { k.st.now += 1000; k.P.set(S2, x); k.T.tablo.set(S2 + '|5', { bekleyen: [{ y: -1, bir: 100, sifir: 88, boy: 12, anahtar: 'b', t1: 1, t0: 2, hacim: { ok: true } }] }); k.T.evren.set(S2, k.st.now); await k.T.fiyatGeldi(S2, x, x, k.st.now); };
  await git2(94.01); assert.equal(k.T.lots.has(S2), false); assert.equal(o.status, 'CANCELED', 'fitil emri çekildi'); assert.ok(k.T.fitil.has(k.S), 'kayıt durur, sonra yeniden konur'); await git2(94.02); assert.ok(k.T.lots.has(S2), 'giriş 1 sn içinde yeniden denendi'); });
test('R2544.384 borsa yüksek kaldıracı reddederse işlemlerin kaldıracıyla konur', async () => { const k = await fitilli384(BRAKET, 10), b = k.E.status().fitilEmirleri[0]; assert.equal(b.borsada, true); assert.equal(b.kaldirac, 10); assert.equal(b.marj, 28); assert.equal(k.kal.at(-1), 10); });
test('R2544.384 yarım dolan fitil emrinin kalanı aynı fiyattan tamamlanır', async () => { const k = await fitilli384(), e = k.T.fitil.get(k.S), ham = k.tr._fetchJson, tam = e.emir.miktar;
  k.tr._fetchJson = async (m, u, o = {}) => { const r = await ham(m, u, o); return u === '/fapi/v1/order' && o.params?.origClientOrderId === e.emir?.kimlik ? { ...r, status: m === 'DELETE' ? 'CANCELED' : 'PARTIALLY_FILLED', executedQty: '1', avgPrice: '101.2', cumQuote: '101.2' } : r; };
  await k.T.fiyatGeldi(k.S, 101.2, 101.2, k.st.now); await new Promise(r => setTimeout(r, 30)); const l = k.T.lots.get(k.S); assert.equal(l?.neden, 'FITIL'); assert.equal(l.miktar, 1); assert.ok(Math.abs(l.eksik[0] - (tam - 1)) < 0.0011); await k.git(100.5); assert.equal(l.miktar, 1, 'kötü fiyattan eklenmez'); await k.git(101.3); assert.ok(Math.abs(l.miktar - tam) < 0.002, l.miktar + ' / ' + tam); assert.equal(l.stopMiktar, l.miktar); });
