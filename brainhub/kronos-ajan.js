'use strict';
// R2544.287 KRONOS ajanı istemcisi (kullanıcı onayı 09.12: "Kronos'u kur"). Yerel yan servis C:\JEV-Brain\kronos altında çalışır;
// Python kodu aşağıda gömülüdür (manage.ps1 her dosyaya node --check uyguladığı için .py ayrı dağıtılamaz) ve açılışta oraya yazılır.
// Kronos kurulu değilse ajan susar (null). Emir vermez, JEV'i bekletmez: tahmin JEV ile paralel başlar, sonucu gelince
// gölge tahmin satırına (sonuçlanmadıysa) LİDER ajanı "KRONOS" olarak eklenir. Aynı anda tek istek; meşgulse atlanır.
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process');
const SURUM = 'R2544.287-KRONOS';
// R2544.290 (kullanıcı onayı 09.12 "ok"): KRONOS KAPALI. 09.12 gölge karnesinin 49 satırı o anki mumlarla yeniden soruldu:
// Brier 0,38 (yazı-tura 0,25, JEV 0,25); 4 saate uzatmak ya da yalnız sonuçlanan yolları saymak değiştirmedi (yolların %2'si
// seviyeye değmiyor, sorun yön ve fazla özgüven). Ajan susar, işlemciyi meşgul etmez; çalışan eski Python servisi bir kez /kapat ile
// kapatılır. Kurulu dosyalar (C:\JEV-Brain\kronos) silinmez; yeniden açmak için KRONOS_AKTIF = true + ileriye dönük karne.
const KRONOS_AKTIF = false;
const KAPALI_NEDEN = 'R2544.290: 49 gölge satırında bilgi taşımadı (Brier 0,38; yazı-tura 0,25)';
const PY = String.raw`# R2544.287 KRONOS ajanı — yerel yan servis (127.0.0.1). Kullanıcı onayı 09.12: "Kronos: PyTorch ve modeli indir, kur".
# Model: NeoQuasar/Kronos-small (MIT, rev 901c26c1) + Kronos-Tokenizer-base (MIT, rev 0e011738); kod shiyu-coder/Kronos @67b630e6 (MIT).
# Ağa çıkmaz (HF_HUB_OFFLINE=1): ağırlıklar C:\JEV-Brain\kronos\models altından okunur.
# Soru (LİDER ile aynı): "plan girişinden +1R, stoptan önce gelir mi?" — son 5 dk mumlardan N ayrı gelecek yol üretilir,
# her yolda önce stop mu (aynı mumda stop önce sayılır) yoksa +1R mi değdiği sayılır; p = (isabet + 0,5) / (N + 1).
# Sabitler önceden sabit (09.12 ölçümü: 128 mum/32 yol ~12 sn ve iki denemede aynı sonuç; 256/32 ~27 sn; 128/64 ~32 sn ve tutarsız):
# N 32 yol, 24 mum (2 saat), T 1,0, top_p 0,9, bağlam 128 mum (~10,7 saat), torch 6 iş parçacığı (16'dan 10'u çekirdeğe kalır).
import os, sys, json, time, argparse, threading
os.environ.setdefault('HF_HUB_OFFLINE', '1'); os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
from http.server import HTTPServer, BaseHTTPRequestHandler

SABIT = {'yol': 32, 'mum': 24, 'T': 1.0, 'top_p': 0.9, 'baglam': 128, 'thread': 6, 'enAzMum': 100}
ap = argparse.ArgumentParser()
ap.add_argument('--kok', default=r'C:\JEV-Brain\kronos')
ap.add_argument('--port', type=int, default=8796)
args = ap.parse_args()
src = [os.path.join(args.kok, d) for d in os.listdir(args.kok) if d.startswith('src-')]
if not src: sys.exit('KRONOS_KAYNAK_YOK')
sys.path.insert(0, sorted(src)[-1])
import torch, numpy as np, pandas as pd
from model import Kronos, KronosTokenizer, KronosPredictor
torch.set_num_threads(SABIT['thread'])
t0 = time.time()
tok = KronosTokenizer.from_pretrained(os.path.join(args.kok, 'models', 'Kronos-Tokenizer-base'))
mdl = Kronos.from_pretrained(os.path.join(args.kok, 'models', 'Kronos-small'))
tok.eval(); mdl.eval()
pred = KronosPredictor(mdl, tok, device='cpu', max_context=512)
YUKLEME_MS = int((time.time() - t0) * 1000)
kilit = threading.Lock()

def olasilik(paths, plan, long):
    px, stop = float(plan['px']), float(plan['stopPx'])
    tp = 2 * px - stop
    hit = 0
    for p in paths:
        for _, r in p.iterrows():
            if (r['low'] <= stop) if long else (r['high'] >= stop): break
            if (r['high'] >= tp) if long else (r['low'] <= tp): hit += 1; break
    return round((hit + 0.5) / (len(paths) + 1), 4), hit

def tahmin(q):
    bars = q.get('bars') or []
    bars = [b for b in bars if all(k in b for k in ('openTime', 'open', 'high', 'low', 'close'))][-SABIT['baglam']:]
    if len(bars) < SABIT['enAzMum']: return {'ok': False, 'neden': 'AZ_MUM', 'n': len(bars)}
    df = pd.DataFrame({'open': [b['open'] for b in bars], 'high': [b['high'] for b in bars], 'low': [b['low'] for b in bars],
                       'close': [b['close'] for b in bars], 'volume': [b.get('volume') or 0.0 for b in bars],
                       'amount': [b.get('quoteVolume') or 0.0 for b in bars]})
    xt = pd.Series(pd.to_datetime([b['openTime'] for b in bars], unit='ms'))
    step = pd.Timedelta(minutes=5)
    yt = pd.Series([xt.iloc[-1] + step * (i + 1) for i in range(SABIT['mum'])])
    n = SABIT['yol']; t = time.time()
    with kilit, torch.no_grad():
        paths = pred.predict_batch([df] * n, [xt] * n, [yt] * n, pred_len=SABIT['mum'], T=SABIT['T'], top_p=SABIT['top_p'], sample_count=1, verbose=False)
    out = {'ok': True, 'ms': int((time.time() - t) * 1000), 'yol': n, 'mum': SABIT['mum']}
    plans = q.get('plans') or {}
    for side in ('LONG', 'SHORT'):
        pl = plans.get(side)
        if pl and float(pl.get('px') or 0) > 0 and float(pl.get('stopPx') or 0) > 0:
            out[side], out[side + '_isabet'] = olasilik(paths, pl, side == 'LONG')
    return out

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _yaz(self, kod, obj):
        b = json.dumps(obj).encode('utf-8'); self.send_response(kod)
        self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.startswith('/saglik'): return self._yaz(200, {'ok': True, 'surum': 'R2544.287-KRONOS', 'yuklemeMs': YUKLEME_MS, 'sabit': SABIT})
        self._yaz(404, {'ok': False})
    def do_POST(self):
        if self.path.startswith('/kapat'):
            self._yaz(200, {'ok': True}); threading.Thread(target=SRV.shutdown, daemon=True).start(); return
        if not self.path.startswith('/tahmin'): return self._yaz(404, {'ok': False})
        try:
            n = int(self.headers.get('content-length') or 0)
            if n > 2_000_000: return self._yaz(413, {'ok': False, 'neden': 'BUYUK'})
            self._yaz(200, tahmin(json.loads(self.rfile.read(n) or b'{}')))
        except Exception as e:
            self._yaz(200, {'ok': False, 'neden': 'HATA', 'hata': str(e)[:200]})

SRV = HTTPServer(('127.0.0.1', args.port), H)
SRV.serve_forever()
`;
function httpJson(method, port, yol, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ host: '127.0.0.1', port, path: yol, method, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, res => {
      let b = ''; res.setEncoding('utf8'); res.on('data', d => { b += d; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    rq.setTimeout(timeoutMs, () => rq.destroy(new Error('ZAMAN_ASIMI'))); rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
}
// SPARTACUS çerçevesi 80 mum taşır; Kronos bağlamı 128 kapanmış 5 dk mum ister → kendi herkese açık Binance isteği (ağırlık 2).
async function varsayilanMum(sym, now) {
  const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(sym)}&interval=5m&limit=130`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) return [];
  const raw = await r.json();
  return (Array.isArray(raw) ? raw : []).map(k => ({ openTime: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], closeTime: +k[6], quoteVolume: +k[7] }))
    .filter(b => Number.isFinite(b.close) && b.closeTime < now);
}
function createKronosAjan({ kok = 'C:/JEV-Brain/kronos', port = 8796, spawnFn = cp.spawn, clock = () => Date.now(), timeoutMs = 90000,
  getJson = (yol, ms) => httpJson('GET', port, yol, null, ms), postJson = (yol, body, ms) => httpJson('POST', port, yol, body, ms), kuruluFn = null,
  fetchBars = varsayilanMum, aktif = KRONOS_AKTIF } = {}) {
  const py = path.join(kok, 'venv', 'Scripts', 'python.exe'), script = path.join(kok, 'kronos-ajan.py');
  let child = null, kapaliUntil = 0, mesgul = false, son = null, hata = aktif ? null : 'KAPALI', kuruluCache = null, cokus = 0, eskiKapatildi = false;
  const sayac = { istek: 0, ok: 0, hata: 0, atlandi: 0 };
  function kurulu() {
    if (typeof kuruluFn === 'function') return kuruluFn();
    if (kuruluCache && clock() - kuruluCache.at < 60e3) return kuruluCache.v;
    let v = false;
    try { v = fs.existsSync(py) && fs.readdirSync(kok).some(d => d.startsWith('src-')) && fs.existsSync(path.join(kok, 'models', 'Kronos-small', 'model.safetensors')) && fs.existsSync(path.join(kok, 'models', 'Kronos-Tokenizer-base', 'model.safetensors')); } catch {}
    kuruluCache = { at: clock(), v }; return v;
  }
  async function hazirla() {
    if (clock() < kapaliUntil) return false;
    if (!kurulu()) { hata = 'KURULU_DEGIL'; kapaliUntil = clock() + 600e3; return false; }
    const s = await getJson('/saglik', 1500).catch(() => null);
    if (s && s.ok && s.surum === SURUM) { cokus = 0; return true; }
    if (s && s.ok) { await postJson('/kapat', {}, 1500).catch(() => null); hata = 'ESKI_SURUM_KAPATILDI'; kapaliUntil = clock() + 3e3; return false; }
    if (child) return false; // başlıyor
    try { if (!fs.existsSync(script) || fs.readFileSync(script, 'utf8') !== PY) fs.writeFileSync(script, PY, 'utf8'); } catch { hata = 'YAZILAMADI'; kapaliUntil = clock() + 600e3; return false; }
    try {
      child = spawnFn(py, [script, '--kok', kok, '--port', String(port)], { cwd: kok, stdio: 'ignore', windowsHide: true, env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
      child.on('exit', () => { child = null; cokus++; kapaliUntil = clock() + (cokus >= 3 ? 600e3 : 60e3); hata = 'SERVIS_KAPANDI'; }); // 3 çöküşten sonra 10 dk fren
      child.on('error', () => { child = null; hata = 'BASLAMADI'; kapaliUntil = clock() + 600e3; });
      hata = 'BASLIYOR';
    } catch { child = null; hata = 'BASLAMADI'; kapaliUntil = clock() + 600e3; }
    return false;
  }
  async function tahmin({ sym = null, bars = null, plans = {} } = {}) {
    if (!aktif) { // R2544.290: susar; önceki sürümden açık kalan yerel servis bir kez kapatılır
      if (!eskiKapatildi) { eskiKapatildi = true; try { await postJson('/kapat', {}, 1500); } catch {} }
      return null;
    }
    sayac.istek++;
    if (mesgul) { sayac.atlandi++; return null; }
    mesgul = true;
    try {
      if (!(await hazirla())) { sayac.atlandi++; return null; }
      if (!Array.isArray(bars)) bars = sym ? await fetchBars(sym, clock()).catch(() => []) : [];
      const b = (Array.isArray(bars) ? bars : []).slice(-400).map(x => ({ openTime: x.openTime, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume, quoteVolume: x.quoteVolume }));
      const r = await postJson('/tahmin', { bars: b, plans }, timeoutMs);
      if (r && r.ok) { sayac.ok++; hata = null; son = { at: new Date(clock()).toISOString(), ms: r.ms ?? null, LONG: r.LONG ?? null, SHORT: r.SHORT ?? null }; return { LONG: r.LONG ?? null, SHORT: r.SHORT ?? null, ms: r.ms ?? null }; }
      sayac.hata++; hata = (r && r.neden) || 'CEVAP_YOK'; return null;
    } catch { sayac.hata++; hata = 'BAGLANTI'; return null; } finally { mesgul = false; }
  }
  function durum() { return { surum: SURUM, aktif, ...(aktif ? {} : { kapaliNeden: KAPALI_NEDEN }), kok: path.resolve(kok), kurulu: kurulu(), calisiyor: !!child, son, hata, sayac: { ...sayac } }; }
  function kapat() { try { if (child) child.kill(); } catch {} child = null; }
  return { tahmin, durum, kapat };
}
module.exports = { createKronosAjan, KRONOS_SURUM: SURUM, KRONOS_PY: PY, KRONOS_AKTIF, KRONOS_KAPALI_NEDEN: KAPALI_NEDEN };
