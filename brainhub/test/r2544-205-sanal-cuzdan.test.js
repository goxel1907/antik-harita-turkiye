'use strict';
// R2544.205 (kullanıcı 01.12): "150 dolar bakiye eklediğimi düşün; bunun ile işlem alacakmış gibi al-sat yapsın; matrixte bu durumu gerçek olmadan ölçelim".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat');
const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');

function lane(exec = {}, extra = {}, root = null) {
  root = root || fs.mkdtempSync(path.join(os.tmpdir(), 'sanal205-')); fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, exec }));
  const box = { now: Date.UTC(2026, 11, 1, 7) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root, ...extra });
  return { l, t: l._test, box, root };
}

test('R2544.205 iki sanal cüzdan 150 $ ile başlar: JEV duayen (yürütücünün kapısı) ve önceden sabitlenen bulgu', () => {
  const { l } = lane(); const c = l.status().sanal.cuzdanlar;
  assert.deepEqual(c.map(x => [x.id, x.bakiyeUsd, x.islem]), [['DUAYEN', 150, 0], ['BULGU', 150, 0], ['LIG', 150, 0]]); /* R2544.213: koltuk ligi cüzdanı */
  assert.match(c[0].ad, /JEV_DUAYEN/); assert.match(c[1].ad, /emilim tersi/); assert.match(l.status().sanal.not, /Gerçek değil/);
});

test('R2544.205 kurallar: lot = marj × kaldıraç; kâr/zarar gölge sonucundan 150/400 ölçekli; en çok lot, coin başına 1, bakiye yetmezse girmez', () => {
  let { t } = lane({ marginQuote: 15, leverage: 10, maxPositions: 2 });
  const info = (key, sym) => ({ key, sym, side: 'LONG', kid: 'X', at: 1, policies: ['JEV_DUAYEN'] });
  assert.deepEqual(t.walOpen(info('a', 'AUSDT')), ['DUAYEN']); assert.equal(t.wallets.DUAYEN.open.a.notional, 150);
  assert.deepEqual(t.walOpen(info('b', 'AUSDT')), [], 'aynı coine ikinci lot yok'); assert.equal(t.wallets.DUAYEN.skip.COIN_DOLU, 1);
  t.walOpen(info('c', 'BUSDT')); assert.deepEqual(t.walOpen(info('d', 'CUSDT')), [], 'en çok 2 lot'); assert.equal(t.wallets.DUAYEN.skip.LOT_SINIRI, 1);
  t.walClose(['DUAYEN'], 'a', 4, 2); assert.equal(t.wallets.DUAYEN.realized, 1.5, '400 $ işlemde +4 $ = 150 $ lotta +1,5 $');
  t.walClose(['DUAYEN'], 'c', -8, 3); assert.equal(t.wallets.DUAYEN.realized, -1.5); assert.equal(t.wallets.DUAYEN.maxDD, 3, 'zirveden en büyük düşüş');
  ({ t } = lane({ marginQuote: 100, leverage: 10, maxPositions: 5 }));
  t.walOpen(info('e', 'AUSDT')); assert.deepEqual(t.walOpen(info('f', 'BUSDT')), [], '150 $ bakiyede 100 $ marjla ikinci lot yok'); assert.equal(t.wallets.DUAYEN.skip.BAKIYE_YETMEZ, 1);
  ({ t } = lane({ marginQuote: 15, leverage: 10, maxPositions: 5 }));
  assert.deepEqual(t.walOpen({ key: 'g', sym: 'ZUSDT', side: 'SHORT', kid: 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN', at: 1, policies: [] }), ['BULGU'], 'bulgu cüzdanı yalnız sabitlenen çalışanı izler');
  assert.deepEqual(t.walOpen({ key: 'h', sym: 'YUSDT', side: 'SHORT', kid: 'EMILIM_L|TERS|OYN2|H2|60s|HEMEN', at: 1, policies: [] }), [], 'aynı aileden başka çalışan izlenmez');
  assert.equal(Object.keys(t.wallets.BULGU.skip).length, 0, 'bakiye/lot yüzünden değil, seçim yüzünden girmedi');
});

test('R2544.205 uçtan uca: JEV "şimdi gir" planı sanal cüzdanda açılır, süre dolunca ölçekli kâr/zararla kapanır; bulgu çalışanı tetiklenince bulgu cüzdanı girer', async () => {
  const { l, t, box } = lane({}, { jevDuayen: async () => ({ ok: true, plans: { XUSDT: { choice: 'LONG_NOW_60S', kind: 'SIMDI', side: 'LONG', id: 'JEV_SIMDI_L|60s' } }, perms: { XUSDT: { long: true, short: false } } }) });
  t.setTop(['XUSDT']); for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  await t.jevRound(); assert.equal(Object.keys(t.wallets.DUAYEN.open).length, 1, 'JEV planı sanal cüzdanda açıldı');
  // emilim: 10 sn'de 20 000 $ satış, 5 000 $ alış, fiyat düşmedi -> EMILIM_L ve tersi tetiklenir
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); } box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  assert.equal(Object.keys(t.wallets.BULGU.open).length, 1, 'bulgu cüzdanı sabitlenen çalışanla girdi'); assert.equal(Object.values(t.wallets.BULGU.open)[0].side, 'SHORT');
  box.now += 61000; t.onBook({ s: 'XUSDT', b: '100.3', a: '100.31', B: '50', A: '50' }, box.now); t.tick(box.now);
  const jk = l.status().duayen.jevKendisi.find(r => r.id === 'JEV_SIMDI_L|60s'), w = t.wallets.DUAYEN;
  assert.equal(w.n, 1); assert.ok(Math.abs(w.realized - jk.netUsd * 150 / 400) < 1e-3, 'ölçekli kâr/zarar'); assert.equal(Object.keys(w.open).length, 0);
  assert.equal(t.wallets.BULGU.n, 1, 'bulgu lotu da süreden kapandı');
});

test('R2544.205 diske yazılır; yeniden açılışta bakiye korunur, yarım kalan sanal lotlar serbest bırakılır ve sayılır', () => {
  const a = lane({ marginQuote: 15 }); a.t.walOpen({ key: 'a', sym: 'AUSDT', side: 'LONG', kid: 'X', at: 1, policies: ['JEV_DUAYEN'] }); a.t.walOpen({ key: 'b', sym: 'BUSDT', side: 'LONG', kid: 'X', at: 1, policies: ['JEV_DUAYEN'] });
  a.t.walClose(['DUAYEN'], 'a', 8, 5); a.t.walSample();
  const b = lane({ marginQuote: 15 }, {}, a.root); const w = b.t.wallets.DUAYEN;
  assert.equal(w.realized, 3); assert.equal(w.n, 1); assert.equal(Object.keys(w.open).length, 0); assert.equal(w.yenidenAcilis, 1);
});

test('R2544.205 Office: sanal cüzdan kutusu en üstte; bakiye, getiri, eğri, son işlemler, atlananlar; "gerçek değil" açık yazılı', () => {
  for (const x of ['💰 SANAL CÜZDAN —', 'gerçek değil: para yok, emir yok', 'en büyük düşüş', "aria-label=\"sanal bakiye eğrisi\"", "BAKIYE_YETMEZ:'bakiye yetmedi'"]) assert.ok(html.includes(x), x);
  assert.match(html, /el\.innerHTML=top\+anGuide\(a,s\)\+\(keepBar\?'<div id="anExBarSlot"><\/div>':exBar\)\+`<div class="an-grid">`\+gerBox\+svBox\+ligBox\+duBox\+/); /* R2544.209: yürütücü satırı korunabilir; R2544.213: lig kutusu cüzdanların altında */
});

test('R2544.205 mod çubuğu: sistem durdurulmuşken seçili hat "AÇIK" değil "SEÇİLİ — durduruldu, işlem yok" yazar', () => {
  assert.match(html, /b\.textContent=`\$\{label\}: \$\{on\?\(armed\?'AÇIK':'SEÇİLİ — durduruldu, işlem yok'\):'KAPALI'\}\$\{extra\|\|''\}`;/);
  assert.match(html, /“CANLI’ya geç \(seçili hatlar\)” basılırsa bu hat da başlar/);
});
