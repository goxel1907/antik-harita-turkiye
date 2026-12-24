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
function kur({ cfg = {}, armed = true, test: tst = true, b = mumlar(), ek = {} } = {}) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372-')); for (const d of ['config', 'data']) fs.mkdirSync(path.join(root, d));
  const st = { now: b[b.length - 1][0] + DK5 + 500, armed, test: tst }, P = new Map(), emirler = [], notlar = [], dersler = [];
  const paper = new PaperExchange({ root, clock: () => st.now, priceOf: async s => ({ bid: P.get(s), ask: P.get(s) }), defaultMode: 'TEST', startBalance: 1000, autoTick: false });
  const tr = { _fetchJson: async (m, e, o = {}) => { if (m === 'POST') emirler.push([e, o.params]); if (e === '/fapi/v1/leverageBracket') return [{ symbol: o.params.symbol, brackets: [{ notionalFloor: 0, notionalCap: 1e9, maintMarginRatio: 0.015 }] }]; if (st.bozStop && e.includes('algo') && m === 'POST') throw Object.assign(new Error('BINANCE_HTTP_400'), { status: 400 }); return paper.handle(m, e, o); } };
  for (const n of ['placeRunnerStop', 'cancelAlgoOrder']) tr[n] = BinanceLiveTransport.prototype[n];
  const E = FH.createFiboHacim({ root, transport: tr, credentials: () => ({ apiKey: 'uydurma', secret: 'uydurma' }), armed: () => st.armed, testMode: () => st.test, clock: () => st.now, fetchImpl: async () => { throw new Error('ağ yok'); }, WebSocketImpl: null, autoTimers: false, journal: (k, s, p) => notlar.push([k, s, p]), onLesson: r => dersler.push(r), ...ek });
  E.setConfig(cfg); const T = E._test, S = 'DENEMEUSDT'; T.sembol.set(S, { tik: 0.001, adim: 0.001, enAz: 0.001, enAzDolar: 5 }); T.evren.set(S, st.now); T.mum.set(S + '|5', b); T.yenidenTara(S, 5);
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

test('yeniden açılışta açık işlem kaybolmaz', async () => { const k = await acik(); const E2 = FH.createFiboHacim({ root: k.root, transport: {}, clock: () => k.st.now, WebSocketImpl: null, autoTimers: false }); assert.ok(E2.hasOpen(k.S)); assert.equal(E2.status().acik[0].side, 'SHORT'); });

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
function denetleyici({ avail = 250, sp = null } = {}) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fibo372c-')), y = (f, v) => fs.writeFileSync(path.join(root, 'config', f), JSON.stringify(v)); fs.mkdirSync(path.join(root, 'config'));
  y('live-policy.json', { armMinutes: 1440, expectedLeverage: 5, maxEntryDeviationPct: 1, limits: { maxRiskPctPerTrade: 1, maxNotionalPctPerTrade: 20, maxDailyLossPct: 100, maxOpenPositions: 3, maxFamilyExposurePct: 40 }, apiPermissions: { configured: true, futuresEnabled: true, withdrawalsEnabled: false, ipRestricted: true } });
  y('leader-auto.json', { enabled: false, marginQuote: 32, leverage: 10, maxOpenPositions: 1, allowLong: true, allowShort: true }); y('lane-selection.json', { normal: false }); y('top3-hunter.json', { enabled: false }); y('zirve5.json', { enabled: false }); if (sp) y('spartacus.json', sp);
  writeTradingMode(root, { mode: 'TEST', changedAt: '2026-10-13T10:00:00.000Z', testStartedAt: null, testAutoRun: true }); const st = { now: 1791370000000 }, tamam = b => ({ ok: true, status: 200, async text() { return JSON.stringify(b); } });
  const fetchImpl = async (url, o = {}) => { const p = new URL(url).pathname; if (p === '/fapi/v1/time') return tamam({ serverTime: st.now }); if (p === '/fapi/v3/account') return tamam({ availableBalance: String(avail), totalWalletBalance: String(avail), positions: [] }); if (p === '/fapi/v3/positionRisk' || p === '/fapi/v1/income') return tamam([]); if (p === '/fapi/v1/positionSide/dual') return tamam({ dualSidePosition: false }); if (p === '/fapi/v1/ticker/bookTicker') return tamam({ bidPrice: '10', askPrice: '10.01' }); throw new Error('UNEXPECTED ' + (o.method || 'GET') + ' ' + p); };
  const c = require('../live-controller').createLiveController({ root, clock: () => st.now, store: { journal() {} }, scanner: { scan: async () => ({}) }, pipeline: {}, committee: async () => ({}), credentials: { apiKey: 'uydurma-r372', apiSecret: 'uydurma-r372' }, fetchImpl, paperAutoTick: false, defaultTradingMode: 'TEST', market: { marketStream: { snapshot: () => ({ available: false }), ensureSymbol() {} } } });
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
  assert.match(src('live-controller.js'), /\(fiboInst&&fiboInst\.hasOpen\(symbol\)\)\);/); });

test('zarar sayacı marj kaydedince ya da yeniden başlatınca sıfırlanmaz; yalnız sınır rakamı değişince sıfırlanır', () => { const k = kur(), E = k.E;
  E.setConfig({ live: true, zararSiniriUsd: 75 }); const a = E.readConfig().liveAt; assert.ok(a); k.T.kapali.push({ mode: 'LIVE', cikisAt: k.st.now + 1000, net: -27.6 }); k.st.now += 60000;
  E.setConfig({ marginQuote: 60, leverage: 10, maxPositions: 2, zararSiniriUsd: 75 }); E.setConfig({ live: false }); E.setConfig({ live: true }); assert.equal(E.readConfig().liveAt, a); assert.equal(E.status().canliZarar, -27.6);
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

test('kart: her açık işlemin grafiği alt alta, JEV paneli kapalı, hacim denetimi yazılı', () => { const h = src('office-dashboard/public/office.html'); assert.ok(h.includes('id="fbEk"')); assert.ok(h.includes('id="fbDen"')); assert.ok(h.includes('body.fb-tek #spartacusCard .sp-hero{display:none}')); assert.ok(h.includes("p.openedBy==='BRAINHUB_FIBO'?'Fibo + hacim'")); });

test('kurulum: yeni dosya iki listede, uçlar ve kart bağlı, sürüm etiketi aynı', () => {
  assert.match(src('manage.ps1'), /'fibo-hacim\.js'/); assert.match(src('jev-brain/JEV-DEPLOY.ps1'), /'fibo-hacim\.js'/); assert.match(src('jev-brain/JEV-DEPLOY.ps1'), /EXPECTED_RELEASE = 'R2544\.373'/);
  const sv = src('server.js'), of = src('office-dashboard/office-server.js'), h = src('office-dashboard/public/office.html'); for (const u of ['/live/fibo-hacim', '/live/fibo-hacim-grafik']) { assert.ok(sv.includes(`'${u}'`)); assert.ok(of.includes(`'${u}'`)); }
  assert.match(sv, /p\.live===true&&b\.confirm!=='LIVE'/); assert.match(sv, /licenseGuard\.canOpenNewTrades/); assert.ok(h.includes('id="fiboCard"')); assert.ok(h.includes('renderFibo(s)')); assert.ok(h.includes("keep.add('fiboCard')")); assert.match(of, /2\.5\.314-R2544\.373-JEV-Brain/); assert.equal(FH.FIBO_VERSION, 'R2544.373-FIBO-HACIM'); });
