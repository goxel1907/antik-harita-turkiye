'use strict';
// R2544.385 ALFA STRATEJİ (kullanıcı 29.12): videolardaki üç kurulum; Fibo + hacim ile aynı emir motoru, kendi anahtarı, kendi karnesi.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const AS = require('../alfa-strateji'), { PaperExchange, BinanceLiveTransport } = require('../binance-live-transport');
const src = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const DK5 = 3e5, BAS = Math.floor(1797000000000 / DK5) * DK5, S = 'DENEMEUSDT';
const cevir = b => b.map(x => [x[0], 200 - x[1], 200 - x[3], 200 - x[2], 200 - x[4], x[5], x[5] - x[6]]);
const diz = L => L.map((x, i) => [BAS + i * DK5, ...x, 1000, 500]);
const yatay = (n, f = 100) => Array.from({ length: n }, (_, i) => (i % 2 ? [f - 0.2, f + 0.4, f - 0.4, f + 0.2] : [f + 0.2, f + 0.4, f - 0.4, f - 0.2]));
// A: 50 yatay mum, 6 hızlı düşüş, 2 küçük mum, sonra dibi delip içeride kapanan mum (LONG)
const mumA = () => { const L = yatay(50); let f = 100; for (let i = 0; i < 6; i++) { L.push([f, f + 0.1, f - 1.3, f - 1.2]); f -= 1.2; } L.push([92.8, 93.1, 92.65, 92.95], [92.95, 93.15, 92.6, 92.75]); L.push([92.75, 93.2, 92.2, 93.1]); return diz(L); };
// B: dibe iki kez dönüş (98), arada 101; sonra 97,8'e sarkıp 98,3'te kapanan mum (LONG)
const mumB = () => { const L = yatay(42); const d = [[100, 100.2, 99, 99.1], [99.1, 99.3, 98, 98.6], [98.6, 99.6, 98.5, 99.5], [99.5, 100.6, 99.4, 100.5], [100.5, 101, 100.2, 100.8], [100.8, 100.9, 100, 100.1], [100.1, 100.2, 99.2, 99.3], [99.3, 99.4, 98.05, 98.7], [98.7, 99.6, 98.6, 99.5], [99.5, 100.2, 99.4, 100], [100, 100.3, 99.6, 99.7], [99.7, 99.8, 98.4, 98.5]]; L.push(...d, [98.2, 98.55, 97.8, 98.5]); return diz(L); };
const liste = Array.from({ length: 12 }, (_, i) => ({ symbol: i ? 'COIN' + i + 'USDT' : S, priceChangePercent: 60 - i, quoteVolume: 3e7 }));
function kur({ cfg = {}, armed = true, test: tst = true, b = mumA(), ek = {} } = {}) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alfa385-')); for (const d of ['config', 'data']) fs.mkdirSync(path.join(root, d));
  const st = { now: b[b.length - 1][0] + DK5 + 500, armed, test: tst }, P = new Map(), emirler = [], notlar = [], dersler = [];
  const paper = new PaperExchange({ root, clock: () => st.now, priceOf: async s => ({ bid: P.get(s), ask: P.get(s) }), defaultMode: 'TEST', startBalance: 1000, autoTick: false });
  const tr = { _fetchJson: async (m, e, o = {}) => { if (m === 'POST') emirler.push([e, o.params]); if (e === '/fapi/v1/leverageBracket') return [{ symbol: o.params.symbol, brackets: [{ notionalFloor: 0, notionalCap: 1e9, maintMarginRatio: 0.015 }] }]; return paper.handle(m, e, o); } };
  for (const n of ['placeRunnerStop', 'cancelAlgoOrder']) tr[n] = BinanceLiveTransport.prototype[n];
  const E = AS.createAlfa({ root, transport: tr, credentials: () => ({ apiKey: 'uydurma', secret: 'uydurma' }), armed: () => st.armed, testMode: () => st.test, clock: () => st.now, fetchImpl: async () => { throw new Error('ağ yok'); }, WebSocketImpl: null, autoTimers: false, tickerRows: () => liste, journal: (k, s, p) => notlar.push([k, s, p]), onLesson: r => dersler.push(r), ...ek });
  E.setConfig({ long: true, topSayi: 20, ...cfg }); const T = E._test; /* iki yön de sınanır; robotun kendi ayarı alfa-secim-r390 testinde */ for (const x of liste) T.sembol.set(x.symbol, {}); T.sembol.set(S, { tik: 0.001, adim: 0.001, enAz: 0.001, enAzDolar: 5 }); T.evren.set(S, st.now); T.mum.set(S + '|5', b); T.yenidenTara(S, 5);
  T.dak.get = s => { const f = s === S && T.tablo.get(S + '|5')?.bekleyen[0], t = Math.floor(st.now / 6e4) * 6e4; return f ? Array.from({ length: 300 }, (_, i) => [t - (300 - i) * 6e4, f.giris, f.giris * 1.0002, f.giris * 0.9998, f.giris, 1000, 500]) : undefined; }; /* R2544.391: hacim giriş seviyesinde; kuralın kendisi alfa-profil-r391 testinde */
  const git = async (...f) => { for (const x of f) { st.now += 1000; P.set(S, x); await T.fiyatGeldi(S, x, x, st.now); await paper.tick(); } };
  const mum = async x => { const M = T.mum.get(S + '|5'), t = M[M.length - 1][0] + DK5; M.push([t, ...x, 1000, 500]); st.now = t + DK5 + 300; T.yenidenTara(S, 5); };
  return { E, T, tr, paper, st, P, git, mum, emirler, notlar, dersler, root, giris: () => emirler.filter(([e, p]) => e === '/fapi/v1/order' && p.newClientOrderId.startsWith('ALFE')) }; }

test('ayar: TEST açık, CANLI kapalı, yalnız SHORT; 40 $ × 10x, 3 işlem, ilk 20 coin; kaldıraç 10-20', () => { const k = kur(), c = require('../fibo-hacim').ayarDuzelt({}, AS.ALFA_PROFIL);
  assert.equal(c.test, true); assert.equal(c.live, false); assert.equal(c.long, false); assert.deepEqual([c.marginQuote, c.leverage, c.maxPositions, c.topSayi, c.zararSiniriUsd], [40, 10, 3, 20, 50]); assert.deepEqual([c.tek, c.hoca, c.fitil, c.duzen], [false, true, false, 'asil']);
  k.E.setConfig({ tek: true, hoca: true, fitil: true, leverage: 50 }); const d = k.E.readConfig(); assert.deepEqual([d.tek, d.hoca, d.fitil, d.leverage], [false, true, false, 20], 'tek ve fitil düğmeleri Alfada yok; beyin düğmesi var');
  assert.ok(fs.existsSync(path.join(k.root, 'config', 'alfa-strateji.json'))); assert.ok(!fs.existsSync(path.join(k.root, 'config', 'fibo-hacim.json'))); });

test('A kurulumu: hız, yavaşlama ve sahte kırılım tanınır; SHORT aynası aynı', () => { for (const [b, y] of [[mumA(), 1], [cevir(mumA()), -1]]) { const i = b.length - 1, r = AS.alfaTara(b, AS.atr(b), i), f = r.giris.find(x => x.tur === 'A'); assert.ok(f, 'kurulum yok'); assert.equal(f.y, y); assert.equal(f.t0, b[i][0]);
  const g = v => (y > 0 ? v : 200 - v); assert.ok(Math.abs(g(f.giris) - (93.1 + 92.2) / 2) < 1e-9, 'giriş kapanış ile iğnenin ortası'); assert.ok(g(f.bir) < 92.2 && g(f.bir) > 91.9, 'stop iğnenin hemen ötesi'); assert.ok(Math.abs(g(f.cizgi) - 92.6) < 1e-9); assert.ok(f.oran >= 2.5); assert.ok(g(f.hedefler[0]) > g(f.giris) && g(f.hedefler[1]) > g(f.hedefler[0])); }
  const b = mumA().slice(0, -1), h = AS.alfaTara(b, AS.atr(b), b.length - 1).hepsi.find(x => x.tur === 'A' && x.y === 1); assert.equal(h.durum, 'YAVASLADI'); });

test('B kurulumu: eşit dipler süpürülüp geri kapanınca girilir; önce bekleyen kurulum olarak görünür', () => { const b = mumB(), A = AS.atr(b), i = b.length - 1, f = AS.alfaTara(b, A, i).giris.find(x => x.tur === 'B'); assert.ok(f); assert.equal(f.y, 1); assert.equal(f.dokunma, 2); assert.ok(Math.abs(f.cizgi - 98) < 1e-9); assert.ok(f.hedefler[1] >= 100.9, 'ikinci hedef karşı uç');
  const o = AS.alfaTara(b, A, i - 1).hepsi.find(x => x.tur === 'B' && x.y === 1); assert.equal(o.durum, 'SUPURME_BEKLIYOR'); });

test('C kurulumu: hareketin 0,618-0,786 dönüşünde yutan mum; yutmayan mum giriş vermez', () => {
  const kurC = son => { const L = yatay(45); let f = 100; for (let i = 0; i < 10; i++) { L.push([f, f + 1.3, f - 0.1, f + 1.2]); f += 1.2; } for (let i = 0; i < 6; i++) { L.push([f, f + 0.1, f - 1.45, f - 1.3]); f -= 1.3; } L.push(son(f)); return diz(L); };
  const b = kurC(f => [f - 0.05, f + 1.6, f - 0.5, f + 1.5]), r = AS.alfaTara(b, AS.atr(b), b.length - 1).giris.find(x => x.tur === 'C'); assert.ok(r, 'yutan mum'); assert.equal(r.y, 1); assert.ok(r.fibo.derin > 0.6 && r.fibo.derin < 0.82);
  const z = kurC(f => [f, f + 0.5, f - 0.3, f + 0.4]); assert.equal(AS.alfaTara(z, AS.atr(z), z.length - 1).giris.filter(x => x.tur === 'C').length, 0); });

test('giriş yalnız geri testte: kapanışta açılmaz, seviyede açılır; stop borsada, ilk hedefte yarısı satılır, stop girişe gelir, kalan ikinci hedefte', async () => {
  const k = kur(), f = k.T.tablo.get(S + '|5').bekleyen[0]; assert.ok(f, 'bekleyen kurulum'); await k.git(93.1, 92.9); assert.equal(k.giris().length, 0, 'seviyeden önce emir yok');
  await k.git(f.giris - 0.005); let l = k.T.lots.get(S); assert.ok(l, 'açılmadı ' + JSON.stringify(k.E.status().olaylar.slice(0, 3))); assert.equal(l.side, 'LONG'); assert.equal(l.neden, 'ALFA'); assert.equal(k.giris().length, 1); assert.equal(k.giris()[0][1].side, 'BUY'); assert.ok(Math.abs(l.toplam * l.ort - 400) < 1, 'marj × kaldıraç ' + l.toplam * l.ort);
  assert.ok(Math.abs(l.stop - f.bir) < 0.0011); const tam = l.miktar, ort = l.ort; await k.git(f.hedefler[0] - 0.05); assert.equal(l.hi, 0); await k.git(f.hedefler[0] + 0.01); assert.equal(l.hi, 1); assert.ok(Math.abs(l.miktar - tam / 2) <= 0.0011, 'yarısı kaldı'); assert.ok(Math.abs(l.stop - ort) < 0.0011, 'stop girişte');
  await k.git(f.hedefler[1] + 0.01); assert.equal(k.T.lots.size, 0); const r = k.T.kapali[0]; assert.equal(r.hedef, 2); assert.equal(r.neden, 'SON HEDEF'); assert.ok(r.net > 0); assert.equal(k.dersler.length, 1);
  const s = k.E.status(); assert.equal(s.karneKurulum.TEST.A.n, 1); assert.equal(s.karneKurulum.TEST.B.n, 0); for (const [e, p] of k.emirler) if (e === '/fapi/v1/order') assert.ok(p.newClientOrderId.startsWith('ALF'), p.newClientOrderId); assert.ok(k.notlar.every(([n]) => n.startsWith('ALFA_')), k.notlar.map(x => x[0]).join()); });

test('stop: iğnenin altına inince kapanır, zarar yazılır; aynı kurulumdan ikinci kez girilmez', async () => { const k = kur(), f = k.T.tablo.get(S + '|5').bekleyen[0]; await k.git(f.giris - 0.005); assert.equal(k.T.lots.size, 1);
  await k.git(f.bir - 0.02); await k.T.yonet(); k.st.now += 3000; await k.T.yonet(); await k.git(f.bir - 0.03); assert.equal(k.T.lots.size, 0); assert.equal(k.T.kapali[0].neden, 'STOP'); assert.ok(k.T.kapali[0].net < 0); const n = k.giris().length; await k.git(f.giris + 0.1, f.giris - 0.005); assert.equal(k.giris().length, n); });

test('kurulum düşer: hedef ya da stop önce görülürse, 6 mum dolarsa', async () => {
  let k = kur(); const h1 = k.T.tablo.get(S + '|5').bekleyen[0].hedefler[0]; await k.mum([93.1, h1 + 0.1, 93, h1]); assert.equal(k.T.tablo.get(S + '|5').bekleyen.filter(x => x.tur === 'A' && x.t0 === mumA().at(-1)[0]).length, 0, 'ilk hedef önce görüldü');
  k = kur(); const t0 = mumA().at(-1)[0]; for (let i = 0; i < 5; i++) await k.mum([93.1, 93.3, 92.9, 93.1]); assert.equal(k.T.tablo.get(S + '|5').bekleyen.filter(x => x.t0 === t0).length, 1); await k.mum([93.1, 93.3, 92.9, 93.1]); assert.equal(k.T.tablo.get(S + '|5').bekleyen.filter(x => x.t0 === t0).length, 0, '6 mum doldu'); });

test('düğmeler: kapalı kurulum, kapalı LONG, kapalı TEST ya da duran sistem işlem açmaz', async () => { const f = kur().T.tablo.get(S + '|5').bekleyen[0].giris - 0.005;
  for (const o of [{ cfg: { kurA: false } }, { cfg: { long: false } }, { cfg: { test: false } }, { armed: false }]) { const k = kur(o); await k.git(f); assert.equal(k.giris().length, 0, JSON.stringify(o)); }
  const k = kur({ test: false }); assert.equal(k.E.girisEngeli(), 'CANLI_ANAHTARI_KAPALI'); k.E.setConfig({ live: true }); assert.equal(k.E.girisEngeli(), null); });

test('Fibo + hacim işlemi olan coine Alfa girmez', async () => { let dolu = true; const k = kur({ ek: { komsuMesgul: s => dolu && s === S } }), f = k.T.tablo.get(S + '|5').bekleyen[0]; await k.git(f.giris - 0.005); assert.equal(k.giris().length, 0); assert.equal(k.E.status().engelSay.COIN_MESGUL, 1); dolu = false; });

test('grafik: kurulumun işaretleri, giriş, stop, iki hedef ve dolarları; açık işlemde de aynı', async () => { const k = kur(); k.P.set(S, 93); let g = k.E.grafik(S, 5); assert.ok(g.ok); assert.equal(g.cizim.tur, 'A'); assert.equal(g.cizim.durum, 'GIRIS'); assert.equal(g.cizim.ad, AS.ALFA_AD.A); assert.ok(g.cizim.hiz && g.cizim.yavas && g.cizim.cizgi); assert.equal(g.dolar.hedef.length, 2); assert.ok(g.dolar.stop.usd < 0 && g.dolar.hedef[1].toplam > 0); assert.equal(g.islem, null);
  await k.git(g.cizim.giris - 0.005); g = k.E.grafik(S, 5); assert.equal(g.islem.side, 'LONG'); assert.equal(g.cizim.durum, 'ISLEMDE'); assert.ok(g.dolar.islem); const s = k.E.status(); assert.equal(s.acik[0].kurulum, 'A'); assert.equal(s.acik[0].hedefBorsada !== undefined, true); JSON.stringify(s); });

test('çekirdek: ayrı ad, ayrı uç, ayrı emir öneki; CANLI için iki anahtardan biri yeter; kurulum listelerinde', () => { const lc = src('live-controller.js'), sv = src('server.js'), of = src('office-dashboard/office-server.js');
  assert.ok(lc.includes('!/^(FBH|ALF)/.test(')); assert.ok(lc.includes("if(yalnizFibo&&!fiboLive&&!alfaLive)return {ok:false,reasons:['FIBO_HACIM_CANLI_ANAHTARI_KAPALI']}")); assert.ok(lc.includes("alfaDeps(){return this.fiboDeps('ALFA',()=>fiboInst);}")); assert.equal(lc.split('(alfaInst&&alfaInst.hasOpen(s))').length, 4, 'üç meşguliyet kapısı');
  assert.ok(sv.includes('createAlfa({root:ROOT,...live.alfaDeps()')); assert.ok(sv.includes('live.registerAlfa(alfa)')); assert.ok(sv.includes("['kurA','kurB','kurC','hoca']")); assert.ok(of.includes("'/live/alfa', '/live/alfa-grafik'")); assert.ok(of.includes("'/api/control/alfa': '/live/alfa'"));
  for (const p of ['manage.ps1', 'jev-brain/JEV-DEPLOY.ps1']) assert.match(src(p), /'alfa-strateji\.js'/); assert.equal(AS.ALFA_VERSION, 'R2544.391-ALFA'); });

test('Office: Alfa kartı, açıklamalı grafik ve tek CANLI düğmesi; onayda kanıtsız olduğu yazar', () => { const h = src('office-dashboard/public/office.html');
  for (const id of ['strSekme', 'alfaCard', 'alUst', 'alKur', 'alAcik', 'alListe', 'alGraf', 'alEk', 'alAyar', 'alAnah', 'alKapanan', 'alOlay', 'alDen']) assert.equal(h.split(`id="${id}"`).length, 2, id);
  for (const x of ['renderAlfa(s)', 'data-al="canliya"', "Alfa'yı CANLI'ya geçir", 'Alfa strateji GERÇEK PARAYLA başlasın mı?', "action:'GO_LIVE',confirm:'LIVE'", 'Sahte kırılım', 'Yavaşlama', 'Eşit ${uc}ler', 'Yutan mum']) assert.ok(h.includes(x), x); assert.match(h, /async function alCanliya[^\n]*Kazandıracağı kanıtlı mı\? HAYIR/); });

// R2544.386: 29.12 02:30 ALGO SHORT, stop emri borsaya 2,8 sn'de kondu; boş stop SHORT'ta "aşıldı" sayıldığı için işlem 14 sn'de kapandı.
test('R2544.386 stop emri geç konursa işlem kapatılmaz; fiyat gerçekten stopu geçerse yine kapatılır (LONG ve SHORT)', async () => { for (const y of [1, -1]) for (const asti of [false, true]) for (const gecCevap of [false, true]) {
  const k = kur({ b: y > 0 ? mumA() : cevir(mumA()) }), f = k.T.tablo.get(S + '|5').bekleyen[0], ne = (y > 0 ? 'LONG' : 'SHORT') + (asti ? ' aştı' : '') + (gecCevap ? ' emir kondu, cevap geç' : ' emir geç'); assert.equal(f.y, y); const asil = k.tr.placeRunnerStop; let birak; const kapi = new Promise(z => { birak = z; }); k.tr.placeRunnerStop = async function (...a) { if (gecCevap) { const c = await asil.apply(k.tr, a); await kapi; return c; } await kapi; return asil.apply(k.tr, a); };
  const gel = async x => { k.st.now += 1000; k.P.set(S, x); const is = k.T.fiyatGeldi(S, x, x, k.st.now); await Promise.race([is, new Promise(z => setTimeout(z, 40))]); return is; };
  const g = f.giris - y * 0.005; void gel(g).catch(() => {}); for (let i = 0; i < 100 && !k.T.lots.get(S); i++) await new Promise(z => setTimeout(z, 5)); const l = k.T.lots.get(S); assert.ok(l, 'açılmadı ' + ne); assert.equal(l.stop, null, 'stop henüz konmadı');
  const x = asti ? f.bir - y * 0.02 : g; for (let i = 0; i < 5; i++) { k.st.now += 1000; k.P.set(S, x); void k.T.fiyatGeldi(S, x, x, k.st.now); await new Promise(z => setTimeout(z, 25)); }
  const cikis = k.emirler.filter(([e, p]) => e === '/fapi/v1/order' && p.newClientOrderId.startsWith('ALFX')); assert.equal(cikis.length, asti ? 1 : 0, ne + ' ' + JSON.stringify(k.T.kapali[0]?.neden)); birak(); await new Promise(z => setTimeout(z, 60));
  if (asti) { assert.equal(k.T.kapali[0]?.neden, 'STOP', ne); assert.equal(k.paper.state.algos.filter(z => z.algoStatus === 'NEW').length, 0, 'sahipsiz stop ' + ne); } else { assert.equal(k.T.lots.get(S), l, ne); assert.ok(Math.abs(l.stop - f.bir) < 0.0011); assert.equal(l.stopHata, null); } } });
