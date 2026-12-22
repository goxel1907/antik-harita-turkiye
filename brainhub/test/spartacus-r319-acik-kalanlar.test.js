'use strict';
// R2544.319 AÇIK KALANLAR (hepsi ölçüm/onarım; giriş, kaldıraç, marj ve çıkış kuralı DEĞİŞMEZ):
// 1) ERKEN BAŞABAŞ karnesi: zirve 1R'ye varmadan stop başabaşa çekilip o stopla kapanan işlemde "stop ilk yerinde kalsaydı" sonucu
//    canlı çıkışla yan yana (fark = gerçek − alternatif). Kural kendiliğinden değişmez.
// 2) Defter eşitleme: anlık defter ilk olaya bağlanamadıysa (BRIDGE) 15 sn yerine 1,5 sn sonra yeniden istenir (en çok 2 kez);
//    gerçek sıra boşluğu (pu) ile bağlanamama ayrı sayılır.
// 3) Arena TUR ÖLÇÜMÜ: turun hangi bölümü sürdü (karne / giriş / arena / komutan / roi); 5 sn üstü turlar sayılır.
// Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig } = require('../spartacus');
const { LocalL2Manager } = require('../local-l2');

const kok = path.join(__dirname, '..');
const kaynak = fs.readFileSync(path.join(kok, 'spartacus.js'), 'utf8');

test('R319 erken başabaş: çıkış gölgesine ayrı bölüm olarak yazılır, 1 dk mumla çözülür, fark = gerçek − alternatif', async () => {
  const now = { t: 1797200000000 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r319-eb-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  const startMin = Math.floor((now.t - 3600e3) / 60000) * 60000;
  // LONG 1,00 giriş, ilk stop 0,98, plan hedefi 1,04. Başabaşta 1,002'den çıktı (+0,002 × 100 = +0,2 $).
  // Mumlar: önce 0,975 (ilk stop vurulurdu) → alternatif STOP −2 $ → fark +2,2 $ (erken başabaş kazandırdı).
  const barsA = [[1.003, 0.995, 1.0], [1.0, 0.975, 0.978], [1.05, 0.97, 1.04]].map(([h, l, c], i) => [startMin + i * 60000, 1, h, l, c]);
  // İkinci işlem: başabaştan sonra fiyat hedefe gitti → alternatif HEDEF +4 $ → fark 0,2 − 4 = −3,8 $ (erken başabaş kaçırdı).
  const barsB = [[1.01, 0.995, 1.005], [1.03, 1.0, 1.02], [1.045, 1.01, 1.04]].map(([h, l, c], i) => [startMin + i * 60000, 1, h, l, c]);
  const s = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }), fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
    transport: { async _fetchJson(m, ep, o) { if (ep === '/fapi/v1/klines') { assert.equal(o.signed, false); return o.params.symbol === 'AUSDT' ? barsA : barsB; } return {}; } }
  });
  try {
    const ortak = { tur: 'ERKEN_BASABAS', mode: 'LIVE', side: 'LONG', entry: 1, stop: 0.98, target: 1.04, qty: 100, exitAt: now.t - 3600e3, exitPx: 1.002, grossUsd: 0.2, bestR: 0.68 };
    assert.equal(s._test.cikisGolgeEkle({ ...ortak, id: 'spaaaaaaaaaaaa', sym: 'AUSDT' }), true);
    assert.equal(s._test.cikisGolgeEkle({ ...ortak, id: 'spbbbbbbbbbbbb', sym: 'BUSDT' }), true);
    assert.equal(s._test.cikisGolgeEkle({ ...ortak, id: 'spaaaaaaaaaaaa', sym: 'AUSDT' }), false, 'aynı işlem iki kez yazılmaz');
    const once = s.status().cikisGolge.erkenBasabas;
    assert.equal(once.cikis, 2); assert.equal(once.bekleyen, 2); assert.equal(once.cozulen, 0);
    await s._test.cikisGolgeTick(now.t);
    const eb = s.status().cikisGolge.erkenBasabas;
    assert.equal(eb.cozulen, 2);
    assert.equal(eb.alternatifStop, 1);
    assert.equal(eb.alternatifHedef, 1);
    const a = s._test.cikisGolge.done.find(x => x.sym === 'AUSDT'), b = s._test.cikisGolge.done.find(x => x.sym === 'BUSDT');
    assert.equal(a.sonuc, 'STOP'); assert.equal(b.sonuc, 'HEDEF');
    assert.ok(Math.abs(a.farkUsd - 2.2) < 1e-6, 'stop ilk yerinde kalsaydı −2 $ olurdu; başabaş +0,2 $ → +2,2 $');
    assert.ok(Math.abs(b.farkUsd + 3.8) < 1e-6, 'hedefe giderdi +4 $; başabaş +0,2 $ → −3,8 $');
    assert.equal(eb.netEtkiUsd, -1.6);
    assert.match(eb.kural, /1R'ye varmadan stop başabaşa/);
    assert.match(eb.not, /Yalnız ölçüm: kural kendiliğinden değişmez/);
    // merdiven ve çoğunluk özetleri bu satırları saymaz
    assert.equal(s.status().cikisGolge.merdiven.cikis, 0);
    assert.equal(s.status().cikisGolge.cikisCogunluk.cikis, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('R319 erken başabaş kaydı kapanış yolunda: yalnız BASABAS fazı + zirve < 1R + doğrulanmış dolum; merdiven çıkışı ayrı kalır', () => {
  const i = kaynak.indexOf("tur: 'ERKEN_BASABAS'");
  assert.ok(i > 0);
  const blok = kaynak.slice(kaynak.lastIndexOf('if (!mAttr', i), i);
  assert.match(blok, /\['KAR_STOPU', 'STOP'\]\.includes\(why\)/);
  assert.match(blok, /l\.stopPhase === 'BASABAS'/);
  assert.match(blok, /isNum\(rec\.mfeR\) && rec\.mfeR < 1/);
  assert.match(blok, /fillsVerified && qx > 0/);
  assert.match(blok, /isNum\(rec\.initialStop\)/);
  // alternatif = ilk stop ve plan hedefi (canlı sistemin kendi planı), çıkış = gerçek dolum
  assert.match(kaynak.slice(i, i + 400), /stop: rec\.initialStop, target: rec\.target, qty: qx,\s*exitAt: now, exitPx: rPx\(exit\), grossUsd: r4\(grossAt\(exit\)\)/);
  // canlı stop kuralına dokunulmadı
  assert.match(kaynak, /const stallEarlyBeActive = stallOrReversal && bestR >= \(l\.top3Arena \? 0\.58 : 0\.62\) && \(l\.curPct \|\| 0\) >= beBuf \+ TRAIL\.curRoomPct \* 1\.6;/);
});

test('R319 defter: anlık defter ilk olaya bağlanamazsa 1,5 sn sonra yeniden istenir (en çok 2 kez), sonra 15 sn kuralı', async () => {
  let now = 1000, calls = 0;
  const l2 = new LocalL2Manager({ now: () => now, minReseedMs: 15000, snapshotLoader: async () => { calls++; return { lastUpdateId: 100, bids: [['100', '2']], asks: [['101', '2']] }; } });
  const s = l2._new('BTCUSDT'); l2.states.set('BTCUSDT', s);
  await l2._seed('BTCUSDT');
  assert.equal(calls, 1);
  // anlık defterden SONRA başlayan ilk olay (U 105 > 100): köprü yok → yeniden eşitleme
  now = 1100; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 1100, U: 105, u: 110, pu: 104, b: [], a: [] });
  assert.equal(l2.bridgeFailCount, 1); assert.equal(l2.puMismatchCount, 0); assert.equal(l2.puGapCount, 1);
  assert.equal(s.status, 'RESYNCING');
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 1, '1,5 sn dolmadan istenmez');
  now = 2700; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 2700, U: 111, u: 112, pu: 110, b: [], a: [] });
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 2, '1,6 sn sonra yeniden istendi (eskiden 15 sn beklerdi)');
  assert.equal(l2.fastReseedCount, 1);
  // ikinci başarısızlık → ikinci hızlı deneme
  now = 2800; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 2800, U: 150, u: 151, pu: 149, b: [], a: [] });
  now = 4400; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 4400, U: 152, u: 153, pu: 151, b: [], a: [] });
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 3); assert.equal(l2.fastReseedCount, 2);
  // üçüncü başarısızlık → hızlı hak bitti, 15 sn kuralı
  now = 4500; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 4500, U: 200, u: 201, pu: 199, b: [], a: [] });
  now = 6100; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 6100, U: 202, u: 203, pu: 201, b: [], a: [] });
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 3, 'hızlı hak bitti: 15 sn beklenir (borsa ağırlığı korunur)');
  assert.equal(l2.bridgeFailCount, 3);
  const h = l2.health();
  assert.equal(h.bridgeFailCount, 3); assert.equal(h.puMismatchCount, 0); assert.equal(h.fastReseedCount, 2);
});

test('R319 defter: gerçek sıra boşluğu (pu) ayrı sayılır ve hızlı deneme hakkı tanımaz; sağlıklı olunca hak yenilenir', async () => {
  let now = 1000, calls = 0;
  const l2 = new LocalL2Manager({ now: () => now, minReseedMs: 15000, snapshotLoader: async () => { calls++; return { lastUpdateId: 100, bids: [['100', '2']], asks: [['101', '2']] }; } });
  const s = l2._new('BTCUSDT'); l2.states.set('BTCUSDT', s);
  await l2._seed('BTCUSDT');
  now = 1100; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 1100, U: 99, u: 101, pu: 98, b: [['100', '3']], a: [] });
  assert.equal(s.status, 'HEALTHY');
  now = 1200; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 1200, U: 110, u: 112, pu: 108, b: [], a: [] }); // pu 108 ≠ 101
  assert.equal(l2.puMismatchCount, 1); assert.equal(l2.bridgeFailCount, 0);
  now = 2800; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 2800, U: 113, u: 114, pu: 112, b: [], a: [] });
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 1, 'pu boşluğunda 15 sn kuralı aynen');
  assert.equal(l2.fastReseedCount, 0);
  // sağlıklı olunca hızlı deneme sayacı sıfırlanır
  s.fastReseedTries = 2; s.status = 'WARMING'; s.seeded = true; s.lastU = 114; s.snapshotLastUpdateId = 100;
  now = 2900; l2.ingest({ e: 'depthUpdate', s: 'BTCUSDT', E: 2900, U: 115, u: 116, pu: 114, b: [], a: [] });
  assert.equal(s.status, 'HEALTHY'); assert.equal(s.fastReseedTries, 0);
});

test('R319 akış sağlığı: yeni defter sayaçları SPARTACUS durumuna taşınır (yoksa null, 0 diye uydurulmaz)', () => {
  assert.match(kaynak, /puMismatchCount: sh\.localL2\?\.puMismatchCount \?\? null, bridgeFailCount: sh\.localL2\?\.bridgeFailCount \?\? null, fastReseedCount: sh\.localL2\?\.fastReseedCount \?\? null, resyncWaitMaxMs: sh\.localL2\?\.resyncWaitMaxMs \?\? null/);
});

test('R319 tur ölçümü: her arena turunda bölüm süreleri yazılır; 5 sn üstü tur sayılır ve son uzun turun dökümü tutulur', async () => {
  const now = { t: 1797200000000 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r319-tur-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  let yavas = false;
  const s = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }), fetchFrames: async () => ({}), fetchBook: async () => null,
    fetchUniverse: async () => { if (yavas) now.t += 6000; return []; },
    transport: { async _fetchJson() { return {}; } }
  });
  try {
    await s.top3ArenaTick();
    let A = s.status().telemetry.arenaTur;
    assert.ok(A, 'tur ölçümü yazıldı');
    assert.equal(A.n, 1); assert.equal(A.uzun5sn, 0); assert.equal(A.surum, 'R2544.319');
    for (const k of ['karne', 'giris', 'arena', 'komutan']) assert.ok(k in A.parcaEnCok, k + ' bölümü ölçüldü');
    yavas = true; now.t += 2500;
    await s.top3ArenaTick();
    A = s.status().telemetry.arenaTur;
    assert.equal(A.n, 2);
    assert.equal(A.uzun5sn, 1);
    assert.ok(A.enCokMs >= 6000);
    assert.ok(A.sonUzun && A.sonUzun.toplamMs >= 6000);
    const toplam = Object.values(A.sonUzun.parca).reduce((a, v) => a + v, 0) - A.sonUzun.parca.komutan;
    assert.equal(toplam, A.sonUzun.toplamMs, 'bölümler (komutan hariç, o arena içinde) turun tamamını kapsar');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('R319 tur ölçümü kaynakta: fren girişi ölçümden önce beklenir (sıra değişmedi), finally içinde yazılır', () => {
  const bas = kaynak.indexOf('async function top3ArenaTick()');
  const govde = kaynak.slice(bas, kaynak.indexOf('\n  }\n', kaynak.indexOf('R2544.319 TUR ÖLÇÜMÜ\n', bas)));
  assert.match(govde, /try \{ await frenTick\(now\); \} catch \(e\) \{[^\n]*\n\s*turNokta\('giris'\);/);
  // R2544.353: Hilal'in otomatik döngüsünde karne arka planda (tek uçuş); diğer bütün yollarda eskisi gibi beklenir
  assert.match(govde, /const karneArkada = background && cfg\.hilalSaldiri;/);
  assert.match(govde, /if \(!karneArkada\) await karneIsi\(\);\n\s*else if \(!karneCalisiyor353\)[^\n]*\n\s*turNokta\('karne'\);/);
  assert.match(govde, /finally \{\n\s*arenaTicking = false;\n\s*try \{ \/\/ R2544\.319 TUR ÖLÇÜMÜ/);
});
