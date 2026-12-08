'use strict';
// R2544.211 (kullanıcı 01.12): "önerini yap, sağ taraftaki performans bozulmadan; rehber maskot koy, CANLI'ya nasıl geçeceğimizi tarif etsin;
// CANLI ve TEST geçişlerinde kullanıcıya hata yaptırmasın".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const O = require('../anlik-ordu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('office-dashboard/public/office.html'), lc = read('live-controller.js');
const BULGU = 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN';

test('R2544.211 JEV listesi: 4 işlem başına en iyi + 4 toplamda en çok kazandıran; sık ve istikrarlı çalışan (Bulgu) toplam grubunda görünür', () => {
  const o = O.createOrdu({ market: { get: () => null, signal: () => false } }), st = o._test.st, set = (id, s) => Object.assign(st.get(id), s);
  ['TASFIYE_L|TERS|OYN2|H2|300s|HEMEN', 'TASFIYE_L|TERS|OYN1|H2|300s|HEMEN', 'TASFIYE_S|TERS|OYN2|H2|300s|HEMEN', 'EMILIM_L|TERS|OYN2|H2|300s|HEMEN', 'EMILIM_L|TERS|OYN2|H1|300s|HEMEN']
    .forEach((id, i) => set(id, { n: 300, net: 300 - i * 20, win: 150 })); // işlem başı ~1 $
  set(BULGU, { n: 2400, net: 770, win: 1250 }); set('EMILIM_L|TERS|OYN2|H1|60s|HEMEN', { n: 2300, net: 700, win: 1200 }); // işlem başı ~0,3 $, toplam en yüksek
  const m = o.menu(8), ids = m.map(x => x.id);
  assert.equal(m.filter(x => x.group === 'ISLEM_BASI').length, 4); assert.ok(m.filter(x => x.group === 'TOPLAM').length >= 2);
  assert.equal(m.find(x => x.id === BULGU)?.group, 'TOPLAM', 'Bulgu JEV\'in listesinde'); assert.equal(new Set(ids).size, ids.length, 'aynı çalışan iki kez yok');
  assert.ok(m.filter(x => x.group === 'ISLEM_BASI' && x.method === 'TASFIYE_L').length <= 2, 'her grupta aynı aileden en çok 2');
});

test('R2544.211 sağdaki çalışan korunur: kötü gitse bile işe alım turunda emekli edilmez', () => {
  const o = O.createOrdu({ market: { get: () => null, signal: () => false }, protectedIds: [BULGU] }), st = o._test.st;
  Object.assign(st.get('TASFIYE_L|TERS|OYN2|H2|300s|HEMEN'), { n: 300, net: 200, win: 150 });
  Object.assign(st.get(BULGU), { n: 900, net: -900, win: 100 }); for (const k of O.KURGU.filter(k => k.giris === 'HEMEN').slice(0, 25)) if (k.id !== BULGU) Object.assign(st.get(k.id), { n: 300, net: -10, win: 80 });
  o.hrCycle(1e12); assert.ok(!o._test.retired.has(BULGU)); assert.ok(o._test.retired.size > 0, 'diğer kötüler emekli');
  assert.match(read('anlik-hat.js'), /protectedIds: \[SANAL\.bulguId\]/);
});

test('R2544.211 çekirdek: ANLIK\'ın CANLI anahtarı açıksa ANLIK de bir hat sayılır (yalnız ANLIK ile CANLI\'ya geçilebilir); bakiye ANLIK marjından', () => {
  assert.match(lc, /anlikLive=ac\.enabled===true&&ac\.exec\?\.live===true;anlikMargin=finite\(ac\.exec\?\.marginQuote\);/);
  assert.match(lc, /if\(!normalLive&&!t3Live&&!z5Live&&!sozLive&&!anlikLive&&!sepetLive\)return \{ok:false,reasons:\['LANES_NONE_SELECTED'\]\};/);
  assert.match(lc, /\.\.\.\(anlikLive&&anlikMargin>0\?\[\{marginQuote:anlikMargin\}\]:\[\]\)\];/);
});

// rehberin mantığını Office kodundan çıkarıp çalıştır
const src = html.slice(html.indexOf('const AN_WALLET='), html.indexOf('async function anExec(patch,liveSwitch,autoSwitch){'));
const esc = v => String(v), modeMsgs = []; const make = new Function('esc', 'modeMsg', 'document', src + '; return {anGuide, anGateWallet};');
const G = make(esc, m => modeMsgs.push(m), { getElementById: () => null });
const base = { mode: 'LIVE', armed: false, gate: 'JEV_DUAYEN', marginQuote: 15, maxPositions: 5, enabled: { test: false, live: false }, autoLive: false, hesap: { ok: true, kip: 'LIVE', available: 0 }, digerHatlar: { normal: true, ilk3: false, zirve5: false, kesifSoz: true } };
const say = h => (h.match(/<div class="an-say"><b>Rehber:<\/b> ([^<]*)<\/div>/) || [])[1];

test('R2544.211 rehber: sıradaki adımı söyler — bakiye 0 → önce Futures cüzdanına aktar; başka hatlar seçiliyse uyarır; kapının hangi cüzdan olduğunu yazar', () => {
  let h = G.anGuide({ executor: base }); assert.match(say(h), /USDⓈ-M Futures/); assert.match(h, /Başka seçili hat var: <b>Normal sistem \(JEV\), KEŞİF-SÖZ<\/b>/);
  assert.match(h, /soldaki sanal cüzdanın \(JEV duayen\) aynısını yapar/); assert.match(h, /data-an-goto="btnLaneNormal"/);
  h = G.anGuide({ executor: { ...base, hesap: { ok: true, kip: 'LIVE', available: 150 }, gate: 'BULGU' } });
  assert.match(h, /sağdaki sanal cüzdanın \(Bulgu/); assert.match(say(h), /seçimden çıkar/, 'bakiye tamam: sıradaki adım diğer hatlar');
  h = G.anGuide({ executor: { ...base, hesap: { ok: true, kip: 'LIVE', available: 150 }, gate: 'BULGU', digerHatlar: {} } }); assert.match(say(h), /CANLI \(Binance\)/);
  h = G.anGuide({ executor: { ...base, hesap: { ok: true, kip: 'LIVE', available: 150 }, gate: 'BULGU', digerHatlar: {}, enabled: { live: true } } }); assert.match(say(h), /CANLI’ya geç \(seçili hatlar\)/);
  h = G.anGuide({ executor: { ...base, hesap: { ok: true, kip: 'LIVE', available: 150 }, gate: 'BULGU', digerHatlar: {}, enabled: { live: true }, armed: true } }); assert.match(say(h), /CANLI çalışıyor: emirler GERÇEK/);
  assert.match(h, /TEST’e geçiş<\/b> — 0\/3 hazır/, 'TEST yolu da gösterilir');
});

test('R2544.211 hata önleyiciler: CANLI\'ya geç ANLIK\'ı da hat sayar, bakiye 0 iken baştan durdurur, onayda kapı-cüzdan ve ANLIK durumu; CANLI anahtarı onayında başka hatlar ve bakiye uyarısı', () => {
  assert.match(html, /if\(ln&&!ln\.normal\?\.selected&&!ln\.top3\?\.selected&&!ln\.zirve5\?\.selected&&!ln\.kesif\?\.selected&&!anOn\)/);
  assert.match(html, /if\(anHs\.ok&&anHs\.kip==='LIVE'&&!\(Number\(anHs\.available\)>0\)\)\{ modeMsg\('Binance Futures bakiyesi 0 \$/);
  assert.match(html, /CANLI’YA GEÇ \(\$\{which\}\$\{anTxt\}\)/); assert.match(html, /DİKKAT: başka seçili hat var/); assert.match(html, /DİKKAT: Binance Futures bakiyesi/);
  assert.match(html, /el\.innerHTML=top\+anGuide\(a,s\)\+/); assert.match(html, /const gOpen=\[\.\.\.document\.querySelectorAll\('#anGuide details'\)\]\.map\(d=>d\.open\);/, 'rehber bölümleri yenilemede kapanmaz');
  assert.match(html, /Rehber hiçbir şeyi kendisi açıp kapatmaz/);
});
