# R2544.320 TOP6-MODEL yan servisi: saatlik aday verisi (Node'dan JSON) -> 57 özellik + 48 sa dizi -> GBM + CNN (ORT) -> seçim.
# Özellik formülleri harness/ml/hazirla.py ile SATIR SATIR aynıdır (eğitim = canlı). Ağ çağrısı YOK: veriyi çekirdek
# (hız sınırlı kanal) toplar, bu betik yalnız hesaplar. Kullanım: python -I -X utf8 top6_model.py --kok DIR --girdi IN.json --cikti OUT.json
import sys, os, json, math, time, argparse
import numpy as np

H0 = 1609459200 // 3600          # matris başlangıcı (2021-01-01) — eğitimdeki 'yas' ve 'gun' bu tabana göre
W = 48                            # ham dizi uzunluğu
MALIYET = 0.003                   # ön kayıt: maliyet %0,3 (komisyon + kayma)
ESIK = 0.006                      # ön kayıt: ORT ÇİFT eşik %0,6 (net)
STOP_X4 = 0.08                    # CNN hedefleri R biriminde (eğitimdeki X4 stopu)

def shift(X, k):
    Y = np.full_like(X, np.nan); Y[:, k:] = X[:, :-k]; return Y

def rsum(X, n):  # X[t-n+1..t] toplam (nan -> nan)  (motor.py ile aynı)
    c = np.nancumsum(np.nan_to_num(X, nan=0.0).astype(np.float64), axis=1)
    bad = np.cumsum(~np.isfinite(X), axis=1)
    out = np.full(X.shape, np.nan); out[:, n-1:] = c[:, n-1:] - np.concatenate([np.zeros((X.shape[0], 1)), c[:, :-n]], axis=1)
    b = np.zeros(X.shape); b[:, n-1:] = bad[:, n-1:] - np.concatenate([np.zeros((X.shape[0], 1)), bad[:, :-n]], axis=1)
    out[b > 0] = np.nan
    return out.astype(np.float32)

def roll_max_prev_fast(X, n):  # out[t] = max X[t-n..t-1]; pencerede NaN varsa NaN (motor.py deque sürümüyle aynı anlam)
    S, T = X.shape; out = np.full((S, T), np.nan, np.float32)
    for s in range(S):
        x = X[s]; fin = np.isfinite(x)
        for t in range(n, T):
            if fin[t-n:t].all(): out[s, t] = x[t-n:t].max()
    return out

def rsi(C, n):  # motor.py ile aynı (Wilder, NaN'da sıfırlanır)
    S, T = C.shape; out = np.full((S, T), np.nan, np.float32)
    for s in range(S):
        ag = 0.0; al = 0.0; cntv = 0
        for t in range(1, T):
            a = float(C[s, t]); b = float(C[s, t-1])
            if not (a == a and b == b):
                cntv = 0; ag = 0.0; al = 0.0; continue
            ch = a - b; g = ch if ch > 0 else 0.0; l = -ch if ch < 0 else 0.0
            cntv += 1
            if cntv <= n: ag += g / n; al += l / n
            else: ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n
            if cntv >= n: out[s, t] = 100.0 if al == 0 else 100.0 - 100.0 / (1.0 + ag / al)
    return out

def ozellikler(O, H, L, C, QV, TB, FC, ci, ib, t, rk, gen, yas, et_rel):
    """O..TB: (S,T) float32, FC: (S,T) float64, ci: aday satırları, ib: BTC satırı, t: son kapanmış saat sütunu.
    rk: aday başına sira/top6_sure/top12_sure/sira_1once/sira_4once; gen: r24_s1/s6/s12, genislik, ortanca_r24, r24_10_sayi;
    yas: aday başına saat; et_rel: son kapanmış saatin H0'a göre indeksi. Sıra ve formüller hazirla.py ile aynı."""
    ci = np.asarray(ci, np.int64); F = {}
    with np.errstate(all='ignore'):
        def put(nm, X): F[nm] = np.asarray(X[ci, t], np.float32)
        qv24 = rsum(QV, 24); r24 = C / shift(C, 24) - 1
        r1 = C / shift(C, 1) - 1
        for k in (1, 4, 12, 24, 72, 168): put(f'r{k}', C / shift(C, k) - 1)
        F['sira'] = np.asarray(rk['sira'], np.float32)
        F['r24_s1'] = np.full(len(ci), gen['r24_s1'], np.float32); F['r24_s6'] = np.full(len(ci), gen['r24_s6'], np.float32)
        F['r24_s12'] = np.full(len(ci), gen['r24_s12'], np.float32)
        F['fark_s1'] = F['r24'] - F['r24_s1']
        for n in (24, 72, 168, 720):
            hi = roll_max_prev_fast(H, n); lo = -roll_max_prev_fast(-L, n)
            put(f'tepe{n}', C / hi - 1); put(f'dip{n}', C / lo - 1)
        m1 = rsum(r1, 24) / 24; put('oyn24', np.sqrt(np.maximum(rsum(r1 * r1, 24) / 24 - m1 * m1, 0)))
        m1 = rsum(r1, 168) / 168; put('oyn168', np.sqrt(np.maximum(rsum(r1 * r1, 168) / 168 - m1 * m1, 0)))
        rng = H - L; eps = 1e-12
        put('ara1', rng / C); put('govde1', (C - O) / (rng + eps)); put('ustfitil1', (H - np.maximum(O, C)) / (rng + eps)); put('altfitil1', (np.minimum(O, C) - L) / (rng + eps))
        O4 = shift(O, 3); H4 = np.fmax(roll_max_prev_fast(H, 3), H); L4 = np.fmin(-roll_max_prev_fast(-L, 3), L); rng4 = H4 - L4
        put('ara4', rng4 / C); put('govde4', (C - O4) / (rng4 + eps)); put('ustfitil4', (H4 - np.maximum(O4, C)) / (rng4 + eps)); put('altfitil4', (np.minimum(O4, C) - L4) / (rng4 + eps))
        qv168 = rsum(QV, 168)
        put('hacim1o', QV / (qv168 / 168)); put('hacim24o', qv24 / (qv168 / 7)); put('loghacim24', np.log(qv24))
        put('taker1', TB / QV - 0.5); put('taker4', rsum(TB, 4) / rsum(QV, 4) - 0.5); put('taker24', rsum(TB, 24) / qv24 - 0.5)
        FRd = np.zeros_like(FC); FRd[:, 1:] = FC[:, 1:] - FC[:, :-1]
        put('fon24', FC - shift(FC, 24)); put('fon168', FC - shift(FC, 168))
        last = np.where(FRd != 0, FRd, np.nan)
        ff = np.full(len(ci), np.nan)
        for j, s in enumerate(ci):  # pandas ffill ile aynı: t'ye kadar son sıfır olmayan fonlama
            v = last[s, :t + 1]; nz = np.where(np.isfinite(v))[0]
            if len(nz): ff[j] = v[nz[-1]]
        F['fon_son'] = ff.astype(np.float32)
        F['yas'] = np.asarray(yas, np.float32)
        for k in ('top6_sure', 'top12_sure', 'sira_1once', 'sira_4once'): F[k] = np.asarray(rk[k], np.float32)
        put('r24_7gun_max', roll_max_prev_fast(np.where(np.isfinite(r24), r24, np.nan).astype(np.float32), 168))
        put('mum1_max24', np.fmax(roll_max_prev_fast(r1, 23), r1)); put('mum1_min24', np.fmin(-roll_max_prev_fast(-r1, 23), r1))
        put('rsi14', rsi(C, 14)); put('rsi56', rsi(C, 56))
        cb = C[ib][None, :]; rb = r1[ib]
        for k in (1, 4, 24): F[f'btc_r{k}'] = np.full(len(ci), (cb[0] / shift(cb, k)[0] - 1)[t], np.float32)
        mb = rsum(rb[None, :], 24)[0] / 24
        F['btc_oyn24'] = np.full(len(ci), np.sqrt(np.maximum(rsum((rb * rb)[None, :], 24)[0] / 24 - mb * mb, 0))[t], np.float32)
        F['genislik'] = np.full(len(ci), gen['genislik'], np.float32); F['ortanca_r24'] = np.full(len(ci), gen['ortanca_r24'], np.float32)
        F['r24_10_sayi'] = np.full(len(ci), gen['r24_10_sayi'], np.float32)
        F['saat'] = np.full(len(ci), (et_rel + 1) % 24, np.float32); F['gun'] = np.full(len(ci), (4 + (et_rel + 1) // 24) % 7, np.float32)
        # ham dizi (hazirla.py ile aynı kanallar)
        idx = np.maximum(t + np.arange(-W + 1, 1), 0)
        SEQ = np.zeros((len(ci), 7, W), np.float32); ct = C[ci, t][:, None]
        for c_, A in enumerate((O, H, L, C)):
            SEQ[:, c_] = np.nan_to_num(np.clip(np.log(A[ci][:, idx] / ct), -1, 1))
        q = QV[ci][:, idx]; qm = np.nanmean(q, axis=1, keepdims=True)
        SEQ[:, 4] = np.nan_to_num(np.clip(np.log(q / qm), -5, 5))
        SEQ[:, 5] = np.nan_to_num(np.clip(TB[ci][:, idx] / q - 0.5, -0.5, 0.5))
        lb = np.log(C[ib] / shift(C[ib][None, :], 1)[0]); SEQ[:, 6] = np.nan_to_num(np.clip(lb[idx] * 10, -1, 1))
    return F, SEQ.astype(np.float16).astype(np.float32)  # eğitimde SEQ float16 saklanmıştı

def matris(girdi):
    """Girdi JSON -> (S,T) diziler. Sütun T-1 = son kapanmış saat (girdi['saat'], mutlak saat indeksi)."""
    T = int(girdi.get('T', 1000)); hS = int(girdi['saat']); h0 = hS - T + 1
    syms = list(girdi['mumlar'].keys()); S = len(syms)
    A = {k: np.full((S, T), np.nan, np.float32) for k in ('O', 'H', 'L', 'C', 'QV', 'TB')}
    FC = np.zeros((S, T), np.float64)
    for i, s in enumerate(syms):
        for row in girdi['mumlar'][s]:
            j = int(row[0]) // 3600000 - h0
            if 0 <= j < T:
                A['O'][i, j], A['H'][i, j], A['L'][i, j], A['C'][i, j], A['QV'][i, j], A['TB'][i, j] = row[1:7]
        f = np.zeros(T)
        for ft, rate in girdi.get('fonlama', {}).get(s, []):
            j = int(ft) // 3600000 - h0
            if 0 <= j < T: f[j] += float(rate)
        FC[i] = np.cumsum(f)
    return syms, A, FC, T

class Modeller:
    def __init__(s, kok):
        import joblib, torch, torch.nn as nn
        s.torch = torch
        nz = np.load(os.path.join(kok, 'norm.npz')); s.mu = nz['mu']; s.sd = nz['sd']; s.names = [str(x) for x in nz['names']]
        s.gbm = {k: joblib.load(os.path.join(kok, f'gbm{k}.joblib')) for k in (8, 9)}
        class Net(nn.Module):
            def __init__(m, nf):
                super().__init__()
                m.cv = nn.Sequential(nn.Conv1d(7, 32, 5, padding=2), nn.GELU(), nn.Conv1d(32, 32, 5, padding=2), nn.GELU())
                m.fm = nn.Sequential(nn.Linear(nf, 64), nn.GELU())
                m.hd = nn.Sequential(nn.Linear(32 * 2 + 64, 64), nn.GELU(), nn.Linear(64, 10))
            def forward(m, q, f):
                h = m.cv(q); h = torch.cat([h.mean(2), h[:, :, -1], m.fm(f)], 1); return m.hd(h)
        s.net = Net(len(s.names)); s.net.load_state_dict(torch.load(os.path.join(kok, 'cnn.pt'), map_location='cpu', weights_only=True)); s.net.eval()
    def tahmin(s, X, SEQ):
        g8 = s.gbm[8].predict(X); g9 = s.gbm[9].predict(X)
        Fn = np.clip(np.nan_to_num((X - s.mu) / s.sd), -5, 5).astype(np.float32)
        with s.torch.no_grad():
            o = s.net(s.torch.tensor(SEQ, dtype=s.torch.float32), s.torch.tensor(Fn)).numpy()
        c8 = o[:, 8] * STOP_X4; c9 = o[:, 9] * STOP_X4
        return {'gbmL': g8, 'gbmS': g9, 'cnnL': c8, 'cnnS': c9, 'L': (g8 + c8) / 2, 'S': (g9 + c9) / 2}

def calis(girdi, mod):
    syms, A, FC, T = matris(girdi); t = T - 1
    if girdi['btc'] not in syms: raise ValueError('BTC_MUM_YOK')
    ib = syms.index(girdi['btc'])
    ad = [a for a in girdi['adaylar'] if a['sym'] in syms]
    if not ad: raise ValueError('ADAY_MUM_YOK')
    ci = [syms.index(a['sym']) for a in ad]
    rk = {k: [float(a[k]) for a in ad] for k in ('sira', 'top6_sure', 'top12_sure', 'sira_1once', 'sira_4once')}
    yas = [float(girdi['saat'] - max(int(a.get('ilkSaat') or H0), H0)) for a in ad]
    F, SEQ = ozellikler(A['O'], A['H'], A['L'], A['C'], A['QV'], A['TB'], FC, ci, ib, t, rk, girdi['genel'], yas, int(girdi['saat']) - H0)
    if list(F.keys()) != mod.names: raise ValueError('OZELLIK_SIRASI_FARKLI')
    X = np.stack([F[k] for k in mod.names], 1).astype(np.float32)
    P = mod.tahmin(X, SEQ)
    out = []
    for j, a in enumerate(ad):
        pl = float(P['L'][j]) - MALIYET; ps = float(P['S'][j]) - MALIYET
        side = 'LONG' if pl >= ps else 'SHORT'; sc = max(pl, ps)
        eks = int(np.isnan(X[j]).sum())
        out.append({'sym': a['sym'], 'sira': a['sira'], 'side': side, 'puan': sc if math.isfinite(sc) else None,
                    'tahminL': float(P['L'][j]), 'tahminS': float(P['S'][j]), 'gbmL': float(P['gbmL'][j]), 'gbmS': float(P['gbmS'][j]),
                    'cnnL': float(P['cnnL'][j]), 'cnnS': float(P['cnnS'][j]), 'eksikOzellik': eks, 'giris': float(A['C'][ci[j], t])})
    gecerli = [x for x in out if x['puan'] is not None]
    gecerli.sort(key=lambda x: -x['puan'])
    en = gecerli[0] if gecerli else None
    secim = en if en and en['puan'] > ESIK else None
    return {'ok': True, 'saat': int(girdi['saat']), 'adaylar': gecerli, 'secim': secim, 'esik': ESIK, 'maliyet': MALIYET,
            'ozellik': {x['sym']: {k: (None if not np.isfinite(F[k][i]) else float(F[k][i])) for k in mod.names} for i, x in enumerate(out)} if girdi.get('ozellikYaz') else None}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--kok', required=True); ap.add_argument('--girdi', required=True); ap.add_argument('--cikti', required=True)
    a = ap.parse_args(); t0 = time.time()
    try:
        girdi = json.load(open(a.girdi, encoding='utf-8'))
        res = calis(girdi, Modeller(a.kok)); res['sureMs'] = int((time.time() - t0) * 1000)
    except Exception as e:
        res = {'ok': False, 'hata': (type(e).__name__ + ': ' + str(e))[:300], 'sureMs': int((time.time() - t0) * 1000)}
    tmp = a.cikti + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f: json.dump(res, f, ensure_ascii=False)
    os.replace(tmp, a.cikti)

if __name__ == '__main__':
    main()
