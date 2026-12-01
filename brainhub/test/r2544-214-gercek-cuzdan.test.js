'use strict';
// R2544.214 GERÇEK CÜZDAN (kullanıcı 01.12 16:2x: "canlı bakiyeden hesaplamıyor; sağ taraf eski test bakiyesi"): CANLI'da Binance bakiyesi ve
// ANLIK'ın gerçek işlemleri ayrı kartta; başlangıç CANLI'nın ilk görüldüğü andaki bakiye; yeniden başlatmada kaybolmaz.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), { buildAnlikLesson } = require('../anlik-yurutucu'), top3Lib = require('../top3-hunter');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const T0 = Date.UTC(2026, 11, 1, 13, 16);
const fakeEx = st => ({ open: async () => ({ ok: true }), warm: async () => {}, hasOpen: () => false,
  status: () => ({ mode: st.mode, armed: st.armed, enabled: { test: false, live: st.live }, gate: 'BULGU', marginQuote: 15, hesap: st.hesap, open: st.open || [], recent: st.recent || [], stats: {}, skips: st.skips || {} }) });
const rec = (id, net, fee, at, mode = 'LIVE') => ({ id, mode, sym: 'XUSDT', side: 'SHORT', variant: 'V', gate: 'BULGU', exitAt: new Date(at).toISOString(), sec: 61, leverage: 10, why: 'SURE', netUsd: net, feeUsd: fee });
function lane(st, root = fs.mkdtempSync(path.join(os.tmpdir(), 'ger214-'))) {
  fs.mkdirSync(path.join(root, 'config'), { recursive: true }); if (!fs.existsSync(path.join(root, 'config', 'anlik.json'))) fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0 }));
  const box = { now: T0 }; const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root, executor: st ? fakeEx(st) : null });
  return { l, t: l._test, box, root };
}
const LIVE = (wallet, extra = {}) => ({ mode: 'LIVE', armed: true, live: true, hesap: { ok: true, kip: 'LIVE', available: wallet, wallet }, ...extra });

test('R2544.214 CANLI açık değilken gerçek cüzdan kartı yok (TEST kipi, CANLI anahtarı kapalı, çalışma izni yok)', () => {
  assert.equal(lane({ ...LIVE(170), live: false }).l.status().gercek, null);
  assert.equal(lane({ ...LIVE(170), mode: 'TEST' }).l.status().gercek, null);
  assert.equal(lane({ ...LIVE(170), armed: false }).l.status().gercek, null);
  assert.equal(lane(null).l.status().gercek, null, 'yürütücü yoksa kart yok');
});

test('R2544.214 CANLI: başlangıç = o anki Binance bakiyesi; yalnız GERÇEK işlemler sayılır (TEST değil), ikinci okumada çift sayılmaz; bakiye sütunu, düşüş, açık lot, atlananlar', () => {
  const st = LIVE(170.07), { l, box } = lane(st);
  let g = l.status().gercek;
  assert.deepEqual([g.canli, g.kapi, g.bakiyeUsd, g.baslangicUsd, g.islem, g.netUsd], [true, 'BULGU', 170.07, 170.07, 0, 0]); assert.equal(g.baslangicNot, 'CANLI başladığında Binance bakiyesi');
  assert.equal(g.baslangicAt, new Date(T0).toISOString());
  box.now += 120e3; st.hesap = { ok: true, kip: 'LIVE', wallet: 171.27 };
  st.recent = [rec('b', 1.7, 0.15, T0 + 110e3), rec('a', -0.5, 0.12, T0 + 60e3), rec('t', 9, 0.1, T0 + 50e3, 'TEST')];
  st.open = [{ mode: 'LIVE', sym: 'YUSDT', side: 'SHORT', leverage: 10, sec: 12 }, { mode: 'TEST', sym: 'ZUSDT', side: 'LONG', leverage: 10, sec: 3 }];
  st.skips = { ANLIK_MAX_POSITIONS: 3, ANLIK_GATE_NOT_SELECTED: 9 };
  l.status(); g = l.status().gercek;
  assert.equal(g.islem, 2, 'TEST işlemi gerçek cüzdana girmez; iki okuma çift saymaz'); assert.equal(g.netUsd, 1.2); assert.equal(g.ucretUsd, 0.27); assert.equal(g.kazananPct, 50);
  assert.equal(g.bakiyeUsd, 171.27); assert.equal(g.farkUsd, 1.2); assert.equal(g.getiriPct, 0.7056);
  assert.deepEqual(g.son.map(x => [x.pnlUsd, x.bakiye]), [[1.7, 171.27], [-0.5, 169.57]], 'en yeni üstte; bakiye işlemlerle');
  assert.equal(g.enBuyukDususUsd, 0.5, 'başlangıçtan ilk zarara düşüş'); assert.equal(g.acik.length, 1); assert.equal(g.kullanilanMarjUsd, 15);
  assert.deepEqual(g.atlanan, { ANLIK_MAX_POSITIONS: 3 }); assert.match(g.not, /Gerçek para/);
  st.live = false; g = l.status().gercek; assert.equal(g.canli, false, 'CANLI kapanınca kart kalır, KAPALI yazar'); assert.equal(g.islem, 2);
});

test('R2544.214 kurulumdan önceki gerçek işlemler ANLIK hafızasından gelir; başlangıç bakiyesi onların sonucu çıkarılarak hesaplanır; aynı işlem iki kaynaktan çift sayılmaz', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ger214b-')); fs.mkdirSync(path.join(root, 'anlik'), { recursive: true });
  const les = (id, net, open, mode = 'LIVE') => buildAnlikLesson({ id, mode, sym: 'VANAUSDT', side: 'SHORT', variant: 'V', gate: 'BULGU', entry: 1, exit: 1, leverage: 10, marginQuote: 15, why: 'SURE', netUsd: net, feeUsd: 0.15, sec: 61, slPct: 0.005, openedAt: open, closedAt: open + 61e3 }, top3Lib.buildLesson);
  fs.writeFileSync(path.join(root, 'anlik', 'anlik-dersler.json'), JSON.stringify([les('p1', -0.532, T0 - 300e3), les('p2', 1.6978, T0 - 200e3), les('x', 5, T0 - 100e3, 'TEST')]));
  const st = LIVE(170, { recent: [rec('p3', 0.1, 0.12, T0), rec('p2', 1.6978, 0.15, T0 - 139e3)] }), { l } = lane(st, root);
  const g = l.status().gercek; assert.equal(g.islem, 3); assert.equal(g.netUsd, 1.2658);
  assert.equal(g.baslangicUsd, 168.7342); assert.match(g.baslangicNot, /hesaplandı/); assert.equal(g.baslangicAt, new Date(T0 - 300e3).toISOString());
});

test('R2544.214 diske yazılır; yeniden açılışta başlangıç, işlemler ve bakiye eğrisi korunur (yürütücünün belleği sıfırlansa da)', () => {
  const st = LIVE(170.07), a = lane(st); a.l.status(); st.recent = [rec('a', -0.5, 0.12, T0 + 60e3)]; st.hesap = { ok: true, kip: 'LIVE', wallet: 169.57 };
  a.box.now += 61e3; a.t.gerSample(a.box.now); a.t.walSample(a.box.now);
  const j = JSON.parse(fs.readFileSync(path.join(a.root, 'anlik', 'sanal-cuzdan.json'), 'utf8')); assert.equal(j.gercek.baslangicUsd, 170.07); assert.equal(j.gercek.seri.length, 1);
  const b = lane(LIVE(169.57), a.root), g = b.l.status().gercek;
  assert.equal(g.baslangicUsd, 170.07); assert.equal(g.islem, 1); assert.equal(g.netUsd, -0.5); assert.equal(g.seri.length, 1); assert.equal(g.baslangicAt, new Date(T0).toISOString());
  assert.equal(lane(null, a.root).l.status().gercek.islem, 1, 'yürütücü yokken de son durum görünür');
});

test('R2544.214 Office: gerçek cüzdan kutusu ANLIK kartının en üstünde; sanal cüzdanlar karşılaştırma olarak altında', () => {
  const html = read('office-dashboard/public/office.html');
  assert.match(html, /`<div class="an-grid">`\+gerBox\+svBox\+ligBox\+duBox\+/);
  const src = html.slice(html.indexOf('  const sv=a.sanal,svLine='), html.indexOf('  const du=a.duayen,PLN='));
  const run = new Function('a', 'esc', 'anUsd', 'ofName', 'fmtTime', src + '; return gerBox;');
  const gr = { canli: true, kapi: 'BULGU', bakiyeUsd: 170.76, baslangicUsd: 170.07, baslangicNot: 'CANLI başladığında Binance bakiyesi', baslangicAt: '2026-12-01T13:16:00Z', netUsd: 0.69, ucretUsd: 0.69, getiriPct: 0.41,
    islem: 5, kazananPct: 20, enBuyukDususUsd: 1.01, kullanilanMarjUsd: 15, acik: [{}], atlanan: { ANLIK_MAX_POSITIONS: 2 }, son: [{ t: 1, sym: 'RIVERUSDT', side: 'SHORT', sec: 61, why: 'SURE', pnlUsd: 1.7, bakiye: 170.76 }], seri: [], not: 'Gerçek para.' };
  const h = run({ gercek: gr }, String, v => '$' + v, String, () => '16:18');
  for (const x of ['id="anGercek"', '💵 GERÇEK CÜZDAN — Binance USDⓈ-M • CANLI AÇIK • kapı BULGU', 'Binance bakiye 170.76 $', 'CANLI başlangıç 170.07 $', 'işlem sonucu $0.69 (+0.41%)', '5 işlem • kazanan 20%', 'ücret 0.69 $',
    'RIVER SHORT', 'süre doldu', 'lot sınırı 2', 'sanal cüzdanlar karşılaştırma içindir']) assert.ok(h.includes(x), x);
  assert.ok(run({ gercek: { ...gr, canli: false, son: [] } }, String, String, String, String).includes('CANLI KAPALI'));
  assert.equal(run({ gercek: null }, String, String, String, String), '', 'CANLI hiç açılmadıysa kutu yok');
});

test('R2544.214 başlangıç hesabı: o an açık gerçek lotların Binance’in hemen kestiği giriş komisyonu geri eklenir (01.12: kart 169,78 $ dedi, gerçek 170,07 $)', () => {
  const open = [{ mode: 'LIVE', sym: 'AUSDT', side: 'SHORT', entry: 0.8, qty: 187.5, leverage: 10, sec: 5 }, { mode: 'LIVE', sym: 'BUSDT', side: 'SHORT', entry: 2, qty: 75, leverage: 10, sec: 9 },
    { mode: 'TEST', sym: 'CUSDT', side: 'SHORT', entry: 1, qty: 150, leverage: 10, sec: 2 }];
  const { l } = lane(LIVE(162.539, { open, recent: [rec('a', -7.2424, 3.85, T0)] }));
  assert.equal(l.status().gercek.baslangicUsd, 169.9314, '162,539 + 7,2424 (kapanan işlemler) + 2 × 150 $ × %0,05 (açık iki GERÇEK lotun giriş ücreti; TEST lot sayılmaz)');
});
