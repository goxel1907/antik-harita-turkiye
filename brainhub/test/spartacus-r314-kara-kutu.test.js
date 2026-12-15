'use strict';
// R2544.314 KARA KUTU. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
// Kural: kapanan SPARTACUS işleminin ve frenden kaçan sinyalin saniyelik işlem bandı (aggTrades) imzasız uçtan okunup gzip dosyaya yazılır.
// Emir yolunu değiştirmez: komutan meşgulken / bekleyen emir varken okumaz; oran sınırında dinlenir; 2 gün sınırı (-4166) kaydı düşürür.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createSpartacus, writeConfig } = require('../spartacus');

function fixture({ hata = null, sayfa = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r314-kk-'));
  const dataDir = path.join(root, 'data');
  const at = Date.parse('2026-12-15T12:00:00+03:00');
  writeConfig(root, { commanderScan: true, test: true, live: false, marginQuote: 20, leverage: 10 });
  let offset = 0; const calls = [];
  const opts = {
    root, dataDir, clock: () => at + offset, autoTimers: false, armed: () => false, testMode: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    transport: {
      async _fetchJson(method, endpoint, { params = {}, signed } = {}) {
        calls.push({ method, endpoint, params: { ...params }, signed, at: offset });
        if (endpoint === '/fapi/v1/aggTrades') {
          if (hata) throw hata;
          if (sayfa) return sayfa(params);
          const from = Number(params.startTime);
          return [{ a: 1, p: '100.0', q: '2', T: from - 5, m: false }, { a: 2, p: '100.1', q: '1', T: from + 10, m: true }, { a: 3, p: '100.2', q: '3', T: from + 20, m: false }];
        }
        return {};
      }
    }
  };
  return { opts, calls, root, dataDir, at, advance: ms => { offset += ms; } };
}
const agg = f => f.calls.filter(c => c.endpoint === '/fapi/v1/aggTrades');
const kayitlar = f => { const d = path.join(f.dataDir, 'spartacus', 'kara-kutu'); const out = [];
  if (!fs.existsSync(d)) return out;
  for (const g of fs.readdirSync(d)) { const gp = path.join(d, g); if (!fs.statSync(gp).isDirectory()) continue;
    for (const x of fs.readdirSync(gp)) if (x.endsWith('.json.gz')) out.push({ ad: x, j: JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(gp, x))).toString()) }); }
  return out; };
const islem = f => ({ tur: 'ISLEM', id: 'spTEST1', mode: 'LIVE', sym: 'SOLUSDT', side: 'LONG', entryAt: f.at - 600e3, exitAt: f.at - 60e3, entry: 100, initialStop: 99, target: 102, why: 'STOP', netUsd: -1.2 });

test('R314 kapanan işlem kuyruğa girer; pencere bitmeden okunmaz, sonra giriş ve çıkış bandı imzasız okunur, gzip dosyaya yazılır', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  assert.equal(sp._test.karaKutuEkle({ ...islem(f), entryAt: f.at - 100e3, exitAt: f.at - 50e3 }), true);
  assert.equal(sp._test.karaKutuEkle({ ...islem(f), entryAt: f.at - 100e3, exitAt: f.at - 50e3 }), false, 'aynı kayıt iki kez girmez');
  await sp._test.karaKutuTick();
  assert.equal(agg(f).length, 0, 'giriş penceresi (+300 sn) bitmeden okunmaz');
  f.advance(300e3);
  await sp._test.karaKutuTick();
  const c = agg(f);
  assert.equal(c.length, 2, 'giriş + çıkış penceresi');
  assert.equal(c.every(x => x.signed === false), true, 'imzasız, herkese açık uç');
  assert.equal(Number(c[0].params.startTime), f.at - 100e3 - 60e3);
  assert.equal(Number(c[0].params.endTime), f.at - 100e3 + 300e3);
  assert.equal(Number(c[1].params.startTime), f.at - 50e3 - 30e3);
  const k = kayitlar(f);
  assert.equal(k.length, 1);
  assert.match(k[0].ad, /^ISLEM-spTEST1\.json\.gz$/);
  assert.equal(k[0].j.surum, 'R2544.314');
  assert.equal(k[0].j.pencereler.giris.n, 2, 'pencere dışındaki işlem (from − 5 ms) yazılmaz');
  assert.deepEqual(k[0].j.pencereler.giris.rows[0], [f.at - 160e3 + 10, 100.1, 1, 1]);
  assert.equal(k[0].j.pencereler.giris.tam, true);
  assert.equal(k[0].j.why, 'STOP');
  const d = sp.status().karaKutu;
  assert.equal(d.kayit, 1); assert.equal(d.bekleyen, 0); assert.equal(d.satir, 4); assert.equal(d.eksik, 0);
});

test('R314 1000 satırlık sayfada sonraki sayfa fromId ile okunur (zaman araması yalnız ilk sayfada); tikte en çok 6 sayfa', async () => {
  let id = 0;
  const f = fixture({ sayfa: p => { const base = p.startTime ? Number(p.startTime) : 0; return Array.from({ length: 1000 }, () => ({ a: ++id, p: '1', q: '1', T: (base || 0) + 1000, m: false })); } });
  const sp = createSpartacus(f.opts);
  sp._test.karaKutuEkle({ ...islem(f) });
  f.advance(1);
  await sp._test.karaKutuTick();
  const c = agg(f);
  assert.equal(c.length, 6, 'tik başına sayfa sınırı');
  assert.ok(c[0].params.startTime && !c[0].params.fromId);
  assert.equal(c[1].params.fromId, '1001');
  assert.equal(c[1].params.startTime, undefined);
  assert.equal(sp.status().karaKutu.bekleyen, 1, 'pencere bitmedi, kayıt bekliyor');
});

test('R314 komutan meşgulken kara kutu okumaz (emir yolu önce)', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  sp._test.karaKutuEkle(islem(f));
  sp._test.setCommanderBusy(true);
  f.advance(1);
  await sp._test.karaKutuTick();
  assert.equal(agg(f).length, 0);
  sp._test.setCommanderBusy(false);
  await sp._test.karaKutuTick();
  assert.equal(agg(f).length, 2);
});

test('R314 oran sınırı (429) gelince 10 dk dinlenir; -4166 (2 gün sınırı) kaydı düşürür', async () => {
  const e429 = Object.assign(new Error('BINANCE_HTTP_429'), { status: 429 });
  const f = fixture({ hata: e429 });
  const sp = createSpartacus(f.opts);
  sp._test.karaKutuEkle(islem(f));
  f.advance(1);
  await sp._test.karaKutuTick();
  assert.equal(agg(f).length, 1);
  assert.equal(sp.status().karaKutu.dinleniyor, true);
  f.advance(120e3);
  await sp._test.karaKutuTick();
  assert.equal(agg(f).length, 1, 'dinlenirken istek yok');
  const f2 = fixture({ hata: Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, body: { code: -4166 } }) });
  const sp2 = createSpartacus(f2.opts);
  sp2._test.karaKutuEkle(islem(f2));
  f2.advance(1);
  await sp2._test.karaKutuTick();
  const d = sp2.status().karaKutu;
  assert.equal(d.bekleyen, 0); assert.equal(d.veriYok, 1); assert.equal(d.kayit, 0);
});

test('R314 2 günden eski bekleyen kayıt okunmadan düşer; bekleyenler yeniden başlatmada kalır (pencere baştan okunur)', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  sp._test.karaKutuEkle({ ...islem(f), id: 'eski', entryAt: f.at - 45 * 3600e3, exitAt: f.at - 45 * 3600e3 + 60e3 });
  sp._test.karaKutuEkle({ ...islem(f), id: 'yeni', entryAt: f.at - 10e3, exitAt: f.at });
  const sp2 = createSpartacus(f.opts);
  assert.equal(sp2.status().karaKutu.bekleyen, 2, 'kalıcı kuyruk');
  f.advance(1);
  await sp2._test.karaKutuTick();
  const d = sp2.status().karaKutu;
  assert.equal(d.veriYok, 1);
  assert.equal(d.bekleyen, 1);
  assert.equal(agg(f).length, 0, 'yeni kaydın penceresi daha bitmedi');
});

test('R314 kancalar: kapanışta ders kaydından hemen sonra ISLEM, frenden kaçan sinyalde KACAN kuyruğa; arena tikinde okunur; durumda görünür', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /const lesson = brain\.record\(rec\);\n    karaKutuEkle\(\{ tur: 'ISLEM', id: l\.id/);
  assert.match(src, /frenDosyaYaz\(\);\n      karaKutuEkle\(\{ tur: 'KACAN', id: p\.id/);
  assert.match(src, /await frenKarneTick\(now\); \} catch \{\} \/\/ R2544\.313\n      try \{ await karaKutuTick\(now\); \} catch \{\} \/\/ R2544\.314/);
  assert.match(src, /kovalamaFreni: frenStatus\(\), karaKutu: karaKutuStatus\(\)/);
  assert.match(src, /if \(commanderBusy \|\| hasCommanderPending\(\)\) return false; \/\/ emir yolu önce/);
  // kara kutu hiçbir emir uç noktasına dokunmaz
  const kk = src.slice(src.indexOf('function karaKutuEkle('), src.indexOf('// R2544.272 erken iptal karnesi: kesilen'));
  assert.doesNotMatch(kk, /\/fapi\/v1\/order|algoOrder|POST|DELETE/);
  assert.match(kk, /call\('GET', '\/fapi\/v1\/aggTrades', params, false\)/);
});
