'use strict';
// R2544.323 TOP6 sıra geçmişi kapısı. 16.12 11:10 R2544.322 kurulumundan sonra: çekirdek yeni açılınca geçmiş doldurma mum
// hatasıyla düştü (sayac.gecmisDolum 0, eksikSon120 120), sonraki deneme 30 dk sonraya kaldı ve model 120 saatlik sıra geçmişi
// boşken VTHO SHORT %1,23 seçti (CANLI kapalıydı, emir yok). Artık: geçmiş eksikse seçim yok (GECMIS_EKSIK), pencere içinde
// 1 dk'da bir yeniden denenir; başarısız doldurma 2 dk sonra yeniden denenir. Sahte borsa, ağ yok, Python sahte süreç.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const T6 = require('../top6-model');
const HOUR = 3600e3;

function sahteSpawn(sayac) {
  return (py, args) => {
    const ch = new EventEmitter(); ch.kill = () => {};
    const cf = args[args.indexOf('--cikti') + 1];
    setImmediate(() => {
      sayac.n++;
      fs.writeFileSync(cf, JSON.stringify({ ok: true, adaylar: [{ sym: 'S2USDT', sira: 3, side: 'SHORT', puan: 0.012, tahminL: -0.01, tahminS: 0.015, eksikOzellik: 0 }],
        secim: { sym: 'S2USDT', sira: 3, side: 'SHORT', puan: 0.012, gbmS: 0.012, cnnS: 0.013, giris: 1 } }));
      ch.emit('exit', 0);
    });
    return ch;
  };
}
function sahteBorsa(h) {
  const syms = Array.from({ length: 25 }, (_, i) => 'S' + i + 'USDT').concat('BTCUSDT');
  const ticker = syms.map((s, i) => ({ symbol: s, priceChangePercent: 30 - i, quoteVolume: 50e6 }));
  const b = { syms, ticker, gecmisBozuk: true, gecmisIstek: 0 };
  b.restGet = async (ep, p) => {
    if (ep === '/fapi/v1/exchangeInfo') return { symbols: syms.map(s => ({ symbol: s, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', onboardDate: 1.6e12 })) };
    if (ep === '/fapi/v1/klines') {
      const n = Number(p.limit);
      if (n === T6.TOP6.gecmisLimit) { b.gecmisIstek++; if (b.gecmisBozuk) throw new Error('yeniden açılış: istek zaman aşımı'); }
      const i = Math.max(0, syms.indexOf(p.symbol)), g = (30 - i) * 1e-4;
      return Array.from({ length: n + 1 }, (_, k) => { const hh = h - n + 1 + k, c = String(1 + g * (hh - h + 500)); return [hh * HOUR, c, c, c, c, '0', 0, '30000000', 0, '0', '15000000']; });
    }
    if (ep === '/fapi/v1/fundingRate') return [];
    throw new Error('beklenmeyen ' + ep);
  };
  return b;
}
function kur(h, now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top6-r323-'));
  const b = sahteBorsa(h), py = { n: 0 }, saat = { now };
  const m = T6.createTop6Model({ kok: dir, dataDir: dir, autoTimers: false, clock: () => saat.now, bekle: async () => {}, python: 'py',
    tickerRows: () => b.ticker.map(x => ({ ...x, updatedAt: saat.now })), spawnFn: sahteSpawn(py) });
  m.bagla({ restGet: b.restGet });
  return { m, b, py, saat };
}

test('R323 yeni açılış: geçmiş doldurulamadıysa model çalıştırılmaz, seçim yok; doldurma 2 dk sonra tutunca aynı pencerede seçim yapılır', async () => {
  const h = 499278, bas = (h + 1) * HOUR;
  const { m, b, py, saat } = kur(h, bas + 5000);
  const k1 = await m.tick(saat.now);
  assert.equal(k1.durum, 'GECMIS_EKSIK');
  assert.equal(k1.eksikSira, 120);
  assert.match(k1.hata, /SIRA GEÇMİŞİ EKSİK \(120 sa\)/);
  assert.equal(py.n, 0, 'Python çağrılmadı');
  assert.equal(m.secimAl(saat.now), null);
  assert.equal(m.durum(saat.now).sayac.gecmisEksik, 1);
  assert.equal(m.durum(saat.now).bekleyen, null);
  const istek1 = b.gecmisIstek;
  assert.equal(istek1, 3, 'üç ardışık mum hatasında doldurma bırakılır');

  b.gecmisBozuk = false;
  saat.now += 61e3; // 1 dk sonra yeniden hesap; doldurma 2 dk dolmadığı için beklemede
  const k2 = await m.tick(saat.now);
  assert.equal(k2.durum, 'GECMIS_EKSIK'); assert.equal(k2.deneme, 2);
  assert.equal(b.gecmisIstek, istek1, '2 dk dolmadan mum istenmez');
  assert.equal(py.n, 0);

  saat.now += 61e3; // ilk doldurmadan 122 sn sonra: yeniden doldurur, geçmiş tamam, model çalışır
  const k3 = await m.tick(saat.now);
  assert.equal(k3.durum, 'HAZIR');
  assert.equal(k3.eksikSira, 0);
  assert.equal(py.n, 1);
  assert.equal(m.durum(saat.now).siraGecmisi.eksikSon120, 0);
  const s = m.secimAl(saat.now);
  assert.equal(s.sym, 'S2USDT'); assert.equal(s.side, 'SHORT');
  assert.ok(m.durum(saat.now).gecmis.some(g => g.saat === h && g.durum === 'GECMIS_EKSIK'));
});

test('R323 geçmiş penceresi kaçarsa o saat seçim yok; pencere dışında başarısız doldurma 2 dk, başarılı doldurmadan sonra yeni istek yok', async () => {
  const h = 499290, bas = (h + 1) * HOUR;
  const { m, b, py, saat } = kur(h, bas + 5000);
  assert.equal((await m.tick(saat.now)).durum, 'GECMIS_EKSIK');
  for (let i = 0; i < 13; i++) { saat.now += 61e3; await m.tick(saat.now); } // doldurma hep bozuk
  assert.equal(py.n, 0, 'pencere boyunca geçmiş eksik: hiç seçim yok');
  assert.ok(m.durum(saat.now).son.deneme >= 10, 'pencere içinde 1 dk aralıkla yeniden denendi');
  saat.now = bas + 15 * 60e3 + 1000; // pencere dışı
  assert.equal(m.secimAl(saat.now), null);
  const once = b.gecmisIstek;
  await m.tick(saat.now);
  const sonra = b.gecmisIstek;
  saat.now += 90e3; await m.tick(saat.now);
  assert.equal(b.gecmisIstek, sonra, '90 sn: yeniden doldurma yok');
  b.gecmisBozuk = false;
  saat.now += 31e3; await m.tick(saat.now);
  assert.ok(b.gecmisIstek > sonra, '2 dk dolunca yeniden doldurma');
  assert.equal(m.durum(saat.now).siraGecmisi.eksikSon120, 0);
  assert.ok(once >= 3);
  const tam = b.gecmisIstek;
  saat.now += 5 * 60e3; await m.tick(saat.now);
  assert.equal(b.gecmisIstek, tam, 'geçmiş tamken mum istenmez');
});

test('R323 kaynak: kapı Python çağrısından önce, yeniden deneme koşulu ve süre ayarı', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'top6-model.js'), 'utf8');
  assert.equal(T6.TOP6.gecmisHataTekrarMs, 120e3);
  assert.equal(T6.TOP6.gecmisTekrarMs, 30 * 60e3);
  assert.ok(src.indexOf("durum: 'GECMIS_EKSIK'") < src.indexOf('const sonuc = await pyCalistir('), 'kapı model çağrısından önce');
  assert.match(src, /son\.durum === 'GECMIS_EKSIK'\) && now - son\.at >= TOP6\.hesapTekrarMs/);
});
