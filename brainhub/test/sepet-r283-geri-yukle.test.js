'use strict';
// R2544.283 (kullanıcı 09.12: "pc kapanmış, gece 3'e kadar girilen işlemleri ofiste göremiyorum"):
// Windows Update 04:14'te bilgisayarı yeniden başlattı; yürütücünün kapanan işlem listesi ve sayacı bellekteydi, sıfırlandı.
// Açılışta son 48 saatin kapanışları kendi gercek-*.jsonl dosyalarından geri yüklenir; Office kartı saati Türkiye saatiyle gösterir.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { createAnlikExecutor } = require('../anlik-yurutucu');

const NOW = Date.parse('2026-12-09T06:30:00.000Z');
const rec = (id, exitAt, mode, netUsd, extra = {}) => ({ id, mode, sym: id.toUpperCase() + 'USDT', side: 'LONG', variant: 'JEV', gate: 'SEPET', entryAt: exitAt, exitAt, sec: 900,
  entry: 1, exit: 1, qty: 1, leverage: 10, marginQuote: 20, why: 'SEPET_YENILEME', grossUsd: netUsd + 0.2, feeUsd: 0.2, netUsd, facts: null, ...extra });

function withFiles(files) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepet283-')), dir = path.join(dataDir, 'anlik'); fs.mkdirSync(dir, { recursive: true });
  for (const [name, lines] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), lines.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') + '\n');
  return createAnlikExecutor({ transport: { _fetchJson: async () => { throw new Error('ag yok'); } }, dataDir, autoTimers: false, clock: () => NOW, readExec: () => ({ test: true, live: true }) });
}

test('R2544.283 yeniden başlayınca son 48 saatin kapanışları listeye ve sayaca geri gelir; eski, bozuk ve tekrar eden satır alınmaz', () => {
  const ex = withFiles({
    'gercek-2026-12-07.jsonl': [rec('eski', '2026-12-07T05:00:00.000Z', 'LIVE', -9)],
    'gercek-2026-12-08.jsonl': [rec('a', '2026-12-08T17:16:00.000Z', 'LIVE', 1.5), rec('b', '2026-12-08T20:00:00.000Z', 'LIVE', -2), '{bozuk satir', rec('t', '2026-12-08T21:00:00.000Z', 'TEST', -0.5)],
    'gercek-2026-12-09.jsonl': [rec('c', '2026-12-09T00:30:00.000Z', 'LIVE', -4.11), rec('c', '2026-12-09T00:30:00.000Z', 'LIVE', -4.11)],
    'baska-dosya.jsonl': [rec('x', '2026-12-09T01:00:00.000Z', 'LIVE', 100)]
  });
  const s = ex.status();
  assert.deepEqual(s.recent.map(r => r.id), ['c', 't', 'b', 'a'], 'en yeni üstte; 48 saatten eski, bozuk, tekrar eden ve başka dosya yok');
  assert.equal(s.stats.LIVE.n, 3); assert.equal(s.stats.LIVE.netUsd, -4.61); assert.equal(s.stats.LIVE.kazananPct, 33);
  assert.equal(s.stats.TEST.n, 1); assert.equal(s.stats.TEST.netUsd, -0.5);
  assert.equal(s.open.length, 0, 'kapanan işlem açık lot sayılmaz');
});

test('R2544.283 kayıt klasörü yoksa ya da boşsa yürütücü sorunsuz açılır', () => {
  const ex = createAnlikExecutor({ transport: { _fetchJson: async () => { throw new Error('ag yok'); } }, dataDir: null, autoTimers: false, clock: () => NOW });
  assert.equal(ex.status().recent.length, 0);
  const ex2 = withFiles({}); assert.equal(ex2.status().recent.length, 0); assert.equal(ex2.status().stats.LIVE.n, 0);
});

test('R2544.283 Office SEPET kartı saatleri Türkiye saatiyle gösterir; ilk 8 bacaktan sonrası "daha eski" altında', () => {
  const h = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(h, /const seHm=s=>/); assert.match(h, /esc\(seHm\(r\.exitAt\)\)/); assert.match(h, /Göreli güç sırası \$\{esc\(seHm\(aj\.at\|\|sc\.at\)\)\}/); // R2544.284: SEPET zarar sınırı satırı SPARTACUS kartına taşındı (fmtTime)
  assert.doesNotMatch(h, /String\(r\.exitAt\|\|''\)\.slice\(11,16\)/, 'UTC kesimi kalmadı');
  assert.match(h, /daha eski \$\{recAll\.length-8\} bacak/);
  // seHm: bugün → yalnız saat; başka gün → gün.ay saat (yerel saat dilimi)
  const src = /const seHm=(s=>\{[^\n]*\});/.exec(h)[1], seHm = eval(src);
  const now = new Date(), p = x => String(x).padStart(2, '0'), today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 3, 30);
  assert.equal(seHm(today.toISOString()), '03:30');
  const y = new Date(today.getTime() - 86400000); assert.equal(seHm(y.toISOString()), p(y.getDate()) + '.' + p(y.getMonth() + 1) + ' 03:30');
  assert.equal(seHm(''), '');
});
