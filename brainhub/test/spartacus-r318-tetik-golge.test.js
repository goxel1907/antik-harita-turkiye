'use strict';
// R2544.318 TETİK GÖLGESİ. "Tetik değişti" (SPARTACUS_TRIGGER_CHANGED) ile JEV'e sorulmadan düşen arena adayları yalnız kayda alınır:
// aynı arena plan kurucusunun stop/hedefi, düştüğü anın taker fiyatı, 1 dk mumla 4 sa plan sonucu. İşlem açmaz, JEV'e gitmez, kapı değiştirmez.
// Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, tetikGolgeSonuc, TETIK_GOLGE } = require('../spartacus');

const T0 = Date.parse('2026-12-15T21:00:20+03:00');
const dk = n => Math.floor(T0 / 60000) * 60000 + n * 60000;
const mum = (n, o, h, l, c) => [dk(n), String(o), String(h), String(l), String(c)];
const satirL = { side: 'LONG', at: T0, base: 100, stop: 99, tp1R: 101, target: 104 };

test('R318 çözücü LONG: önce 1R, sonra plan hedefi → HEDEF_1R / HEDEF, plan R = hedef R', () => {
  const k = [mum(0, 100, 130, 50, 100), mum(1, 100, 100.5, 99.5, 100.4), mum(2, 100.4, 101.2, 100.2, 101), mum(3, 101, 104.1, 100.8, 104)];
  const v = tetikGolgeSonuc(satirL, k, T0 + 10 * 60000);
  assert.equal(v.durum, 'DOLDU');
  assert.equal(v.ilk1R, 'HEDEF_1R');
  assert.equal(v.plan, 'HEDEF');
  assert.equal(v.planR, 4);
  assert.equal(v.dk1R, 2);
  // sinyal anının (yarım) mumu sayılmaz: 0. mumdaki 130 / 50 hiçbir şeyi tetiklemez
  assert.ok(v.mfeR >= 4 && v.mfeR < 5);
});

test('R318 çözücü: önce stop → STOP, plan R −1; stop mumundaki lehte iğne sayılmaz', () => {
  const k = [mum(1, 100, 100.6, 99.6, 100.2), mum(2, 100.2, 101.5, 98.9, 99)];
  const v = tetikGolgeSonuc(satirL, k, T0 + 10 * 60000);
  assert.equal(v.durum, 'DOLDU');
  assert.equal(v.ilk1R, 'BELIRSIZ', 'aynı mumda 1R ve stop: lehte sayılmaz');
  assert.equal(v.plan, 'STOP');
  assert.equal(v.planR, -1);
  assert.ok(v.mfeR < 1, 'stop mumundaki 101,5 en iyi seviyeye yazılmaz');
  const v2 = tetikGolgeSonuc(satirL, [mum(1, 100, 100.3, 98.8, 99)], T0 + 10 * 60000);
  assert.equal(v2.ilk1R, 'STOP');
});

test('R318 çözücü: 4 saat dolmadıysa SÜRÜYOR; dolunca son kapanışla ACIK', () => {
  const k = [];
  for (let i = 1; i <= 241; i++) k.push(mum(i, 100, 100.5, 99.6, 100.3));
  assert.equal(tetikGolgeSonuc(satirL, k.slice(0, 30), T0 + 31 * 60000).durum, 'SURUYOR');
  const v = tetikGolgeSonuc(satirL, k, T0 + TETIK_GOLGE.ufukMs + 60000);
  assert.equal(v.durum, 'DOLDU');
  assert.equal(v.ilk1R, 'ACIK');
  assert.equal(v.plan, 'ACIK');
  assert.equal(v.planR, 0.3);
});

test('R318 çözücü SHORT ayna', () => {
  const s = { side: 'SHORT', at: T0, base: 100, stop: 101, tp1R: 99, target: 96 };
  const v = tetikGolgeSonuc(s, [mum(1, 100, 100.4, 99.5, 99.6), mum(2, 99.6, 99.8, 98.9, 99)], T0 + 5 * 60000);
  assert.equal(v.durum, 'SURUYOR');
  assert.equal(v.ilk1R, 'HEDEF_1R');
  const v2 = tetikGolgeSonuc(s, [mum(1, 100, 101.2, 99.7, 101)], T0 + 5 * 60000);
  assert.equal(v2.plan, 'STOP');
  assert.equal(tetikGolgeSonuc({ ...s, base: null }, [], T0).durum, 'VERI_YOK');
});

function fixture({ klines = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r318-tetik-golge-'));
  const dataDir = path.join(root, 'data');
  writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 50, leverage: 10, entryMode: 'MARKET' });
  let offset = 0;
  const calls = [];
  const opts = {
    root, dataDir, clock: () => T0 + offset, autoTimers: false, armed: () => true, testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        calls.push({ method, endpoint, params: { ...params } });
        if (endpoint === '/fapi/v1/klines') return typeof klines === 'function' ? klines(params) : (klines || []);
        if (endpoint === '/fapi/v1/order') throw new Error('R318 gölgesi emir göndermemeli');
        return {};
      }
    }
  };
  return { root, dataDir, opts, calls, advance: ms => { offset += ms; } };
}
const plan = { side: 'LONG', px: 100, stopPx: 98.8, targetPx: 104.8, stopBasis: '1M_VURKAC_SWING' };
const orijinal = { sym: 'SOLUSDT', side: 'LONG', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'PULLBACK_LONG', at: T0 - 9000, triggered: true };

test('R318 kayıt: düştüğü anın taker fiyatı + aynı plan stopu; 15 dk içinde aynı aday tekrar sayılır; plan kurulamazsa PLAN_YOK', () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  const r = sp._test.tetikGolgeEkle({ sym: 'SOLUSDT', original: orijinal, neden: 'TETIK_YOK', at: T0, book: { bid: 100.0, ask: 100.2 }, plansFn: () => [plan] });
  assert.equal(r.durum, 'BEKLIYOR');
  assert.equal(r.base, 100.2, 'LONG taker = ask');
  assert.equal(r.stop, 98.8);
  assert.ok(Math.abs(r.tp1R - 101.6) < 1e-9);
  assert.equal(r.gecikmeSn, 9);
  let n = 0;
  const r2 = sp._test.tetikGolgeEkle({ sym: 'SOLUSDT', original: orijinal, neden: 'ISLEM_BAYAT', at: T0 + 60000, book: { bid: 100, ask: 100.2 }, plansFn: () => { n++; return [plan]; } });
  assert.equal(r2, r, 'aynı aday');
  assert.equal(n, 0, 'tekrar adayda plan kurulmaz (işlemci yükü yok)');
  assert.equal(r.tekrar, 1);
  assert.deepEqual(r.nedenler, { TETIK_YOK: 1, ISLEM_BAYAT: 1 });
  const r3 = sp._test.tetikGolgeEkle({ sym: 'ETHUSDT', original: { ...orijinal, sym: 'ETHUSDT' }, neden: 'TETIK_YOK', at: T0, book: { bid: 100, ask: 100.2 }, plansFn: () => { throw new Error('plan yok'); } });
  assert.equal(r3.durum, 'PLAN_YOK');
  assert.equal(r3.plan, false);
  const st = sp._test.tetikGolgeStatus();
  assert.equal(st.toplam.n, 1);
  assert.equal(st.planYok, 1);
  assert.equal(st.toplam.tekrar, 1);
  assert.equal(f.calls.filter(c => c.endpoint === '/fapi/v1/order').length, 0, 'emir yok');
  const kayit = JSON.parse(fs.readFileSync(path.join(f.dataDir, 'spartacus', 'tetik-golge-karne.json'), 'utf8'));
  assert.equal(kayit.rows.length, 2, 'diske yazıldı (yeniden başlatmada kaybolmaz)');
});

test('R318 tik: 6 dk dolmadan sorgu yok; sonra 1 dk mumla çözülür; özet isabet ve plan R verir', async () => {
  const k = [mum(1, 100.2, 100.6, 99.9, 100.5), mum(2, 100.5, 101.8, 100.4, 101.7), mum(3, 101.7, 105.2, 101.5, 105)];
  const f = fixture({ klines: () => k });
  const sp = createSpartacus(f.opts);
  sp._test.tetikGolgeEkle({ sym: 'SOLUSDT', original: orijinal, neden: 'TETIK_YOK', at: T0, book: { bid: 100.0, ask: 100.2 }, plansFn: () => [plan] });
  f.advance(3 * 60000);
  await sp._test.tetikGolgeTick();
  assert.equal(f.calls.filter(c => c.endpoint === '/fapi/v1/klines').length, 0);
  f.advance(4 * 60000);
  await sp._test.tetikGolgeTick();
  const q = f.calls.filter(c => c.endpoint === '/fapi/v1/klines');
  assert.equal(q.length, 1);
  assert.equal(q[0].params.interval, '1m');
  const row = sp._test.tetikGolgeRows()[0];
  assert.equal(row.durum, 'COZULDU');
  assert.equal(row.ilk1R, 'HEDEF_1R');
  assert.equal(row.planSonuc, 'HEDEF');
  const st = sp._test.tetikGolgeStatus();
  assert.equal(st.toplam.cozulen, 1);
  assert.equal(st.toplam.isabetPct, 100);
  assert.equal(st.byNeden.TETIK_YOK.n, 1);
  assert.ok(/canlı çıkış değil/.test(st.not));
});

test('R318 kaynak bağlantıları: düşen tetik kaydı, beklemesiz tik, durum alanı, Office satırı', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  const dal = src.slice(src.indexOf("uRow.skipReason='SPARTACUS_TRIGGER_CHANGED';"), src.indexOf("uRow.skipReason='SPARTACUS_TRIGGER_CHANGED';") + 1400);
  assert.match(dal, /tetikGolgeEkle\(\{ sym, original: \{ \.\.\.originalTrigger, sym \}, neden, at: verifiedAt, book: liveBook/);
  assert.match(dal, /plansFn: \(\) => buildTop3ArenaPlans\(\{ sym, frames, .*blocked: \{\}, .*arenaSignal: originalTrigger \}\) \}\);/, 'aynı plan kurucusu, düşen tetiğin yönüyle; ayrı blocked nesnesi');
  assert.ok(dal.indexOf('tetikGolgeEkle') < dal.indexOf('return false;'), 'kayıt dönüşten önce');
  assert.match(src, /tetikGolgeTick\(now\)\.catch\(\(\) => \{\}\)\.finally/, 'arena turu mum sorgusunu beklemez');
  assert.doesNotMatch(src, /await tetikGolgeTick/);
  assert.match(src, /tetikGolge: tetikGolgeStatus\(\), \/\/ R2544\.318/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /TETİK GÖLGESİ/);
  assert.match(html, /\$\{tgl\?'<br>'\+tgl:''\}/);
});
