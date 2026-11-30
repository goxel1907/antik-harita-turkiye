'use strict';
// R2544.203 (kullanıcı 30.11): "yeni stratejiyi istenirse tek tık ile CANLI'ya alacak şekilde ayarla; sonuçlar iyi olur ise sen CANLI açacak gibi ayarlamış ol".
// Tek tık = karttaki CANLI düğmesi (yalnız ANLIK). OTO CANLI = kullanıcının tek tıklık ÖN ONAYI + baştan sabit kanıt eşikleri; aynı kural tersinden kapatır.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), { createAnlikExecutor } = require('../anlik-yurutucu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('office-dashboard/public/office.html'), osrv = read('office-dashboard/office-server.js'), srv = read('server.js'), lc = read('live-controller.js');

function lane(exec = {}, executor = null, root = null) {
  root = root || fs.mkdtempSync(path.join(os.tmpdir(), 'oto203-')); fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, exec: { gate: 'KURAL', ...exec } }));
  const box = { now: Date.UTC(2026, 10, 30, 18) }, events = [];
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor, dataDir: root, journal: (k, s, p) => events.push({ k, p }),
    jevPreauth: async () => ({ ok: true, called: true, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } } }) });
  return { l, t: l._test, box, events, root };
}
const fill = (t, g, xs, t0 = 1) => xs.forEach((n, i) => t.polPush(g, n, t0 + i));

test('R2544.203 varsayılan: ön onay YOK, CANLI kapalı, açan yok', () => {
  const e = A.readConfig(fs.mkdtempSync(path.join(os.tmpdir(), 'd203-'))).exec;
  assert.equal(e.autoLive, false); assert.equal(e.live, false); assert.equal(e.liveBy, null); assert.equal(e.autoLiveAt, null);
});

test('R2544.203 kanıt eşikleri (baştan sabit): 60 işlem, toplam artı, en iyi hariç artı, iki yarı ayrı ayrı artı', () => {
  let { t } = lane(); fill(t, 'KURAL', Array(59).fill(0.5)); assert.equal(t.kanit('KURAL').gecti, false, '59 işlem yetmez');
  t.polPush('KURAL', 0.5, 100); assert.equal(t.kanit('KURAL').gecti, true, '60 tutarlı artı: geçti');
  ({ t } = lane()); fill(t, 'KURAL', [...Array(30).fill(-0.5), ...Array(30).fill(1)]); const k = t.kanit('KURAL');
  assert.ok(k.netUsd > 0); assert.equal(k.gecti, false, 'ilk yarı eksi: geçmez');
  ({ t } = lane()); fill(t, 'KURAL', [...Array(59).fill(-0.2), 50]); assert.equal(t.kanit('KURAL').gecti, false, 'tek büyük işlem: en iyi hariç eksi');
  ({ t } = lane()); fill(t, 'KURAL', [...Array(30).fill(1), ...Array(30).fill(-0.4)]); const k2 = t.kanit('KURAL');
  assert.ok(k2.netUsd > 0 && k2.enIyiHaricUsd > 0); assert.equal(k2.gecti, false, 'ikinci yarı eksi: geçmez (bozulan kenar)');
});

test('R2544.203 OTO CANLI: ön onay yoksa ASLA açmaz; varsa kanıt geçince açar ve kaydeder', () => {
  let { l, t, events } = lane({ autoLive: false }); fill(t, 'KURAL', Array(60).fill(0.5));
  assert.equal(t.otoCanli(), null); assert.equal(l.readConfig().exec.live, false, 'ön onay yok: CANLI kapalı kalır');
  ({ l, t, events } = lane({ autoLive: true, autoLiveAt: '2026-11-30T18:00:00Z' })); fill(t, 'KURAL', Array(59).fill(0.5));
  assert.equal(t.otoCanli(), null, 'kanıt eksik'); t.polPush('KURAL', 0.5, 99);
  assert.equal(t.otoCanli(), 'ACILDI'); const e = l.readConfig().exec; assert.equal(e.live, true); assert.equal(e.liveBy, 'OTO');
  assert.ok(events.some(x => x.k === 'ANLIK_OTO_CANLI_ACILDI' && x.p.kanit.n === 60)); assert.equal(e.test, false, 'TEST anahtarına dokunmaz');
});

test('R2544.203 aynı kural tersinden: son 60 gölge eksi -> OTO açtıysa kapatır; kullanıcının açtığına dokunmaz', () => {
  let { l, t, events } = lane({ autoLive: true }); fill(t, 'KURAL', Array(60).fill(0.5)); t.otoCanli(); assert.equal(l.readConfig().exec.live, true);
  fill(t, 'KURAL', Array(60).fill(-0.3), 1000); assert.equal(t.otoCanli(), 'KAPANDI'); assert.equal(l.readConfig().exec.live, false); assert.equal(l.readConfig().exec.liveBy, null);
  assert.equal(events.find(x => x.k === 'ANLIK_OTO_CANLI_KAPANDI').p.neden, 'SON_60_GOLGE_EKSI');
  assert.equal(t.otoCanli(), null, 'kapandıktan sonra eşik yeniden geçmedikçe açmaz');
  ({ l, t } = lane({ autoLive: true, live: true, liveBy: 'USER' })); fill(t, 'KURAL', Array(60).fill(-0.3));
  assert.equal(t.otoCanli(), null); assert.equal(l.readConfig().exec.live, true, 'senin açtığın CANLI açık kalır');
});

test('R2544.203 gerçek CANLI sonuçları da sayılır: son 20 gerçek işlem eksi -> OTO kapatır (gölge iyi olsa da)', () => {
  const recent = Array.from({ length: 20 }, () => ({ mode: 'LIVE', netUsd: -0.4 }));
  const ex = { open: async () => ({ ok: false }), warm: async () => {}, hasOpen: () => false, status: () => ({ recent, enabled: {}, open: [], stats: {}, skips: {} }) };
  const { l, t, events } = lane({ autoLive: true }, ex); fill(t, 'KURAL', Array(80).fill(0.5)); assert.equal(t.otoCanli(), 'ACILDI');
  assert.equal(t.otoCanli(), 'KAPANDI'); assert.equal(events.at(-1).p.neden, 'SON_20_GERCEK_EKSI'); assert.equal(l.readConfig().exec.live, false);
  recent.splice(0, 20, ...Array.from({ length: 19 }, () => ({ mode: 'LIVE', netUsd: -1 }))); // 19 işlem: henüz karar yok
  const { t: t2 } = lane({ autoLive: true }, ex); fill(t2, 'KURAL', Array(80).fill(0.5)); t2.otoCanli(); assert.equal(t2.otoCanli(), null);
});

test('R2544.203 politika gölgesi: yalnız yürütücünün açacağı işlemler sayılır (SÖZ + piyasa emri; JEV_LIDER için taze JEV izni); karne diske yazılır', async () => {
  const { t, box, root } = lane({ gate: 'LIDER' });
  const soz = 'DENGESIZLIK_L|ASIL|SABIT|H1|10s|HEMEN', bekle = 'DENGESIZLIK_L|ASIL|SABIT|H1|10s|BEKLE'; t.ordu._test.st.get(soz).phase = 'SOZ'; t.ordu._test.st.get(bekle).phase = 'SOZ';
  t.setTop(['XUSDT']); for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); }
  t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 11000; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.tick(box.now);
  assert.equal((t.policy.LIDER || []).length, 1, 'yalnız SÖZ + HEMEN çalışanın işlemi (BEKLE sayılmaz)'); assert.equal((t.policy.JEV_LIDER || []).length, 0, 'JEV izni yokken JEV_LIDER sayılmaz');
  assert.ok((t.policy.KURAL || []).length >= 1, 'gölge kapıları da kendi politika karnesine yazılır');
  t.polSave(); const j = JSON.parse(fs.readFileSync(path.join(root, 'anlik', 'politika-karne.json'), 'utf8')); assert.equal(j.policy.LIDER.length, 1);
  const { t: t2 } = lane({ gate: 'LIDER' }, null, root); assert.equal(t2.kanit('LIDER').n, 1, 'kurulumdan sonra karne kaybolmaz');
});

test('R2544.203 yürütücü: ön onay tek başına emir göndermez; durumda hesap, diğer hatlar, anahtar', async () => {
  const box = { exec: { test: false, live: false, autoLive: true, gate: 'JEV_LIDER', marginQuote: 15, maxPositions: 5, leverage: 10 } };
  const ex = createAnlikExecutor({ transport: { _fetchJson: async () => { throw new Error('çağrılmamalı'); } }, credentials: () => ({ apiKey: 'uydurma', apiSecret: 'uydurma' }), armed: () => true, testMode: () => false,
    readExec: () => box.exec, autoTimers: false, balance: () => ({ ok: true, kip: 'LIVE', available: 54.7 }), lanes: () => ({ normal: true, ilk3: false, zirve5: false, kesifSoz: true }) });
  assert.equal((await ex.open({ sym: 'XUSDT', side: 'LONG', variant: 'v', gate: 'JEV_LIDER', tpPct: 0.004, slPct: 0.004, maxMs: 60000, px: 1 })).reason, 'ANLIK_EXEC_LIVE_OFF');
  const s = ex.status(); assert.equal(s.autoLive, true); assert.equal(s.hesap.available, 54.7); assert.deepEqual(s.digerHatlar, { normal: true, ilk3: false, zirve5: false, kesifSoz: true }); assert.equal(s.credentials, true);
  assert.match(lc, /balance:\(\)=>\{const v=accountSummaryCache\.value;/, 'bakiye yalnız önbellekten (ağ çağrısı yok)');
  assert.match(lc, /lanes:\(\)=>\{const l=readLanes\(\);/);
});

test('R2544.203 sunucu: CANLI\'yı kim açtı kaydedilir; ön onay zamanı; ön onay geri alınınca OTO\'nun açtığı CANLI da kapanır; Office yalnız izinli alanı geçirir', () => {
  assert.match(srv, /if\(ex&&'live' in ex\)ex\.liveBy=ex\.live\?'USER':null;/);
  assert.match(srv, /if\(ex&&'autoLive' in ex\)\{ex\.autoLiveAt=ex\.autoLive\?new Date\(\)\.toISOString\(\):null;if\(ex\.autoLive===false&&anlik\.readConfig\(\)\.exec\.liveBy==='OTO'\)\{ex\.live=false;ex\.liveBy=null;\}\}/);
  const m = osrv.match(/'\/api\/control\/anlik': (b => \{[\s\S]*?\}; \}),\n/); const f = eval(m[1]);
  assert.deepEqual(f({ exec: { autoLive: true, liveBy: 'OTO', autoLiveAt: 'x' } }), { exec: { autoLive: true } }, 'liveBy / autoLiveAt Office\'ten yazılamaz');
});

test('R2544.203 Office: tek tık CANLI, OTO ön onay düğmesi, CANLI\'ya hazırlık listesi (eksik ne, hangi hatlar da başlar), onay penceresinde kurallar', () => {
  for (const x of ['id="anExAuto"', "OTO CANLI ön onayı: ${ex.autoLive?'VAR — geri al':'YOK — ver'}", "KAPALI — tek tık", '🚦 CANLI\'ya hazırlık', 'O düğme şu hatları da başlatır',
    'Kanıt (politika gölgesi', 'OTO CANLI ÖN ONAYI vermek üzeresin', 'Kenar kanıtlı DEĞİL', 'OTO arm etmez']) assert.ok(html.includes(x), x);
  assert.match(html, /ANLIK_OTO_CANLI_ACILDI:\['g','OTO CANLI: kanıt geçti, ANLIK CANLI açıldı'\]/); assert.match(osrv, /case 'ANLIK_OTO_CANLI_ACILDI': case 'ANLIK_OTO_CANLI_KAPANDI':/);
  assert.match(html, /anExec\(\{autoLive:!\(a\.executor\?\.autoLive\)\},false,true\)/);
});
