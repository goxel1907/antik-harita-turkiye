'use strict';
// ALFA MOTORU — R2544.275 SEPET (Claude, 08.12.2026; kullanıcı onayı: "yap Alpha101 ve GTJA191", "sistemde canlı testi başlat").
// Formül METNİNİ olduğu gibi okuyup hesaplayan küçük hesaplayıcı (kod çevirisi yok → yazım hatası riski az).
// Kaynak metinler: alfa-formulleri.js
//   Alpha101: Kakushadze, "101 Formulaic Alphas", arXiv:1601.00991 (formül metni: yli188/WorldQuant_alpha101_code yorum satırları).
//   GTJA191 : Guotai Junan 2017 "Short-period price-volume factors" raporu (formül metni: JoinQuant jqdatasdk alpha191.py).
// Panel: N coin × T dakika (1 dk mum). RANK = AYNI dakikada coinler arası yüzdelik sıra (0..1].
// Kripto uyarlamaları (raporlanır): adv{d} = ortalama hacim (d dk); IndNeutralize = coinler arası ortalamayı çıkar (tek "sektör");
// BANCHMARKINDEX = BTCUSDT; pencere ondalıklıysa aşağı yuvarlanır (makalenin kuralı); sabit pencerede korelasyon = 0.

// ---------------- metin → ağaç ----------------
function tokenize(s) {
  const out = []; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ') { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j++;
      out.push({ t: 'num', v: parseFloat(s.slice(i, j)) }); i = j; continue;
    }
    if (/[A-Z_]/.test(c)) { let j = i; while (j < s.length && /[A-Z0-9_.]/.test(s[j])) j++; out.push({ t: 'id', v: s.slice(i, j) }); i = j; continue; }
    const two = s.slice(i, i + 2);
    if (['||', '&&', '<=', '>=', '==', '!='].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^<>=&|?:(),'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error('bilinmeyen karakter "' + c + '" @' + i);
  }
  return out;
}
function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p], next = () => tokens[p++];
  const isOp = v => peek() && peek().t === 'op' && peek().v === v;
  const expect = v => { const t = next(); if (!t || t.v !== v) throw new Error('beklenen ' + v + ', bulunan ' + (t ? t.v : 'SON')); };
  const ternary = () => { const c = or(); if (isOp('?')) { next(); const a = ternary(); expect(':'); const b = ternary(); return { k: 'if', c, a, b }; } return c; };
  const or = () => { let l = and(); while (isOp('||') || isOp('|')) { next(); l = { k: 'bin', o: '||', l, r: and() }; } return l; };
  const and = () => { let l = cmp(); while (isOp('&&') || isOp('&')) { next(); l = { k: 'bin', o: '&&', l, r: cmp() }; } return l; };
  const cmp = () => { let l = add(); while (peek() && peek().t === 'op' && ['<', '>', '<=', '>=', '==', '=', '!='].includes(peek().v)) { let o = next().v; if (o === '=') o = '=='; l = { k: 'bin', o, l, r: add() }; } return l; };
  const add = () => { let l = mul(); while (isOp('+') || isOp('-')) { const o = next().v; l = { k: 'bin', o, l, r: mul() }; } return l; };
  const mul = () => { let l = unary(); while (isOp('*') || isOp('/')) { const o = next().v; l = { k: 'bin', o, l, r: unary() }; } return l; };
  const unary = () => { if (isOp('-')) { next(); return { k: 'neg', x: unary() }; } if (isOp('+')) { next(); return unary(); } return pow(); };
  const pow = () => { const b = prim(); if (isOp('^')) { next(); return { k: 'bin', o: '^', l: b, r: unary() }; } return b; };
  const prim = () => {
    const t = next(); if (!t) throw new Error('beklenmeyen son');
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = ternary(); expect(')'); return e; }
    if (t.t === 'id') {
      if (isOp('(')) { next(); const args = []; if (!isOp(')')) { args.push(ternary()); while (isOp(',')) { next(); args.push(ternary()); } } expect(')'); return { k: 'fn', f: t.v, args }; }
      return { k: 'var', v: t.v };
    }
    throw new Error('beklenmeyen "' + t.v + '"');
  };
  const e = ternary(); if (p !== tokens.length) throw new Error('fazla belirteç "' + tokens[p].v + '" @' + p); return e;
}
const P = s => parse(tokenize(s));

// ---------------- adlar / makrolar ----------------
const FN = {
  RANK: 'CS_RANK', SCALE: 'CS_SCALE', INDNEUTRALIZE: 'CS_DEMEAN',
  DELAY: 'DELAY', DELTA: 'DELTA', CORRELATION: 'CORR', CORR: 'CORR', COVARIANCE: 'COV', COVIANCE: 'COV', COV: 'COV',
  TS_MIN: 'TSMIN', TSMIN: 'TSMIN', TS_MAX: 'TSMAX', TSMAX: 'TSMAX', TS_ARGMAX: 'ARGMAX', TS_ARGMIN: 'ARGMIN', TS_RANK: 'TSRANK', TSRANK: 'TSRANK',
  SUM: 'SUM', PRODUCT: 'PROD', PROD: 'PROD', STDDEV: 'STD', STD: 'STD', MEAN: 'MEAN', DECAY_LINEAR: 'DECAY', DECAYLINEAR: 'DECAY',
  SIGNEDPOWER: 'SPOW', ABS: 'ABS', LOG: 'LOG', SIGN: 'SIGN', MIN: 'MIN', MAX: 'MAX',
  SMA: 'EMA', WMA: 'WMA', COUNT: 'COUNT', SUMIF: 'SUMIF', HIGHDAY: 'HIGHDAY', LOWDAY: 'LOWDAY', REGBETA: 'SLOPE', SEQUENCE: 'SEQUENCE',
};
const MACRO_SRC = {
  DTM: '(OPEN<=DELAY(OPEN,1)?0:MAX((HIGH-OPEN),(OPEN-DELAY(OPEN,1))))',
  DBM: '(OPEN>=DELAY(OPEN,1)?0:MAX((OPEN-LOW),(OPEN-DELAY(OPEN,1))))',
  TR: 'MAX(MAX(HIGH-LOW,ABS(HIGH-DELAY(CLOSE,1))),ABS(LOW-DELAY(CLOSE,1)))',
  HD: 'HIGH-DELAY(HIGH,1)', LD: 'DELAY(LOW,1)-LOW', RET: 'CLOSE/DELAY(CLOSE,1)-1', RETURNS: 'CLOSE/DELAY(CLOSE,1)-1',
};
const LEAF = { OPEN: 'O', HIGH: 'H', LOW: 'L', CLOSE: 'C', VOLUME: 'V', VOL: 'V', AMOUNT: 'Q', VWAP: 'W', BANCHMARKINDEXCLOSE: 'BC', BANCHMARKINDEXOPEN: 'BO' };
const isNum = n => n.k === 'num';
// ağacı hesaplanabilir biçime çevir; desteklenmeyen bir şey varsa hata fırlatır (formül listeden düşer, sebebi yazılır)
function norm(n) {
  if (n.k === 'num') return n;
  if (n.k === 'neg') return { k: 'neg', x: norm(n.x) };
  if (n.k === 'bin') return { k: 'bin', o: n.o, l: norm(n.l), r: norm(n.r) };
  if (n.k === 'if') return { k: 'if', c: norm(n.c), a: norm(n.a), b: norm(n.b) };
  if (n.k === 'var') {
    if (LEAF[n.v]) return { k: 'leaf', v: LEAF[n.v] };
    if (MACRO_SRC[n.v]) return norm(P(MACRO_SRC[n.v]));
    const m = /^ADV(\d+)$/.exec(n.v); if (m) return { k: 'fn', f: 'MEAN', args: [{ k: 'leaf', v: 'V' }], w: +m[1] };
    if (/^INDCLASS\./.test(n.v)) return { k: 'ignore' };
    throw new Error('desteklenmeyen değişken ' + n.v);
  }
  if (n.k === 'fn') {
    const f = FN[n.f]; if (!f) throw new Error('desteklenmeyen işlev ' + n.f);
    const a = n.args;
    const win = x => { if (!isNum(x)) throw new Error(n.f + ' penceresi sayı değil'); return Math.max(1, Math.floor(x.v)); };
    if (f === 'MIN' || f === 'MAX') {
      if (a.length !== 2) throw new Error(n.f + ' tek bağımsız değişken (pencere tanımsız)');
      if (isNum(a[1]) && a[1].v >= 2 && !isNum(a[0])) return { k: 'fn', f: 'TS' + f, args: [norm(a[0])], w: win(a[1]) }; // MAX(X,n) = TSMAX (makale tanımı)
      return { k: 'fn', f: 'E' + f, args: [norm(a[0]), norm(a[1])] };
    }
    if (f === 'DELAY' || f === 'DELTA') return { k: 'fn', f, args: [norm(a[0])], w: a.length > 1 ? win(a[1]) : 1 };
    if (f === 'CS_RANK' || f === 'ABS' || f === 'LOG' || f === 'SIGN') { if (a.length !== 1) throw new Error(n.f + ' bağımsız değişken sayısı'); return { k: 'fn', f, args: [norm(a[0])] }; }
    if (f === 'CS_DEMEAN') return { k: 'fn', f, args: [norm(a[0])] };
    if (f === 'CS_SCALE') return { k: 'fn', f, args: [norm(a[0])], s: a.length > 1 && isNum(a[1]) ? a[1].v : 1 };
    if (f === 'SPOW') return { k: 'fn', f, args: [norm(a[0]), norm(a[1])] };
    if (f === 'CORR' || f === 'COV') { if (a.length !== 3) throw new Error(n.f + ' pencere eksik'); return { k: 'fn', f, args: [norm(a[0]), norm(a[1])], w: win(a[2]) }; }
    if (f === 'EMA') { if (a.length !== 3 || !isNum(a[1]) || !isNum(a[2])) throw new Error('SMA(A,n,m) biçimi değil'); return { k: 'fn', f, args: [norm(a[0])], n: a[1].v, m: a[2].v }; }
    if (f === 'SUMIF') { if (a.length !== 3) throw new Error('SUMIF'); return { k: 'fn', f, args: [norm(a[0]), norm(a[2])], w: win(a[1]) }; }
    if (f === 'SLOPE') { // REGBETA(A, SEQUENCE(n)[, n]) → zamana göre eğim
      const b = a[1]; let w = null;
      if (b && b.k === 'fn' && b.f === 'SEQUENCE' && b.args.length === 1) w = win(b.args[0]);
      else if (b && b.k === 'var' && b.v === 'SEQUENCE' && a[2]) w = win(a[2]);
      if (!w) throw new Error('REGBETA yalnız SEQUENCE ile destekli');
      return { k: 'fn', f, args: [norm(a[0])], w };
    }
    if (f === 'SEQUENCE') throw new Error('SEQUENCE yalnız REGBETA içinde');
    if (a.length !== 2) throw new Error(n.f + ' bağımsız değişken sayısı ' + a.length);
    return { k: 'fn', f, args: [norm(a[0])], w: win(a[1]) }; // zaman serisi işlevleri: (X, pencere)
  }
  if (n.k === 'ignore') return n;
  throw new Error('bilinmeyen düğüm');
}
let KEYN = 0; const KEYS = new Map();
function keyed(n) { // aynı alt ifadeyi bir kez hesaplamak için kimlik
  if (n.key) return n;
  if (n.args) n.args.forEach(keyed); if (n.x) keyed(n.x); if (n.l) { keyed(n.l); keyed(n.r); } if (n.c) { keyed(n.c); keyed(n.a); keyed(n.b); }
  const sig = JSON.stringify([n.k, n.v, n.o, n.f, n.w, n.n, n.m, n.s, n.args && n.args.map(x => x.key), n.x && n.x.key, n.l && n.l.key, n.r && n.r.key, n.c && n.c.key, n.a && n.a.key, n.b && n.b.key]);
  if (!KEYS.has(sig)) KEYS.set(sig, 'k' + (KEYN++)); n.key = KEYS.get(sig); return n;
}

// ---------------- kaynak metin temizliği + düzeltme tablosu (her düzeltmenin gerekçesi yazılı) ----------------
const GT_FIX = {
  1: [['+SON', ')', 'sondaki kapanış parantezi eksik']],
  2: [['/((HIGH-LOW)),1))', '/(HIGH-LOW)),1)', 'parantez yeri: DELTA((...)/(HIGH-LOW)),1)']],
  5: [['YSRANK', 'TSRANK', 'yazım hatası (WQ alpha026 ile aynı)']],
  8: [[',4)*-1', ',4))*-1', 'RANK kapanış parantezi eksik']],
  10: [['^2),5))', '^2,5)))', 'parantez yeri: MAX(X^2,5) (WQ alpha001 karşılığı)']],
  9: [['/*(HIGH-LOW)', '/2)*(HIGH-LOW)', 'rapor metninde "/2)" düşmüş (alpha068 ile aynı kalıp)']],
  22: [['SMEAN(', 'SMA(', 'yazım hatası: 3 bağımsız değişkenli SMA']],
  23: [['STD(CLOSE:20),0)', 'STD(CLOSE,20):0)', 'yazım hatası: ":" ve "," yer değiştirmiş']],
  28: [['MAX(HIGH,9)-TSMAX(LOW,9)', 'TSMAX(HIGH,9)-TSMIN(LOW,9)', 'ilk terimle aynı KDJ paydası']],
  31: [['LOSE-MEAN(CLOSE,12))', '(CLOSE-MEAN(CLOSE,12))', 'baştaki "(C" düşmüş']],
  39: [['+SON', ')', 'sondaki kapanış parantezi eksik']],
  36: [['RANK(SUM(CORR(RANK(VOLUME),RANK(VWAP)),6),2)', 'RANK(SUM(CORR(RANK(VOLUME),RANK(VWAP),6),2))', 'parantez yeri (WQ alpha027 içi)']],
  42: [['(-1*RANK(STD(HIGH,10)))*CORR(HIGH,VOLUME,10))', '((-1*RANK(STD(HIGH,10)))*CORR(HIGH,VOLUME,10))', 'eksik açılış parantezi (WQ alpha040)']],
  52: [['-L),26)', '-LOW),26)', 'yazım hatası']],
  54: [['STD(ABS(CLOSE-OPEN))', 'STD(ABS(CLOSE-OPEN),5)', 'pencere eksik (WQ alpha018: 5)']],
  75: [['*', 'COUNT(CLOSE>OPEN&BANCHMARKINDEXCLOSE<BANCHMARKINDEXOPEN,50)/COUNT(BANCHMARKINDEXCLOSE<BANCHMARKINDEXOPEN,50)', 'baş kısmı düşmüş; rapordaki özgün hali']],
  78: [['-MA(', '-MEAN(', 'MA = MEAN']],
  127: [['^2))^(1/2)', '^2,12))^(1/2)', 'MEAN penceresi eksik (12)']],
  131: [['DELAT(', 'DELTA(', 'yazım hatası']],
  159: [['HGIH', 'HIGH', 'yazım hatası (3 yerde)']],
  180: [['SIGN(DELTA(CLOSE,7)):(-1*VOLUME)))', 'SIGN(DELTA(CLOSE,7))):(-1*VOLUME))', 'parantez yeri: doğru dalı kapanmamış']],
  181: [['^3)', '^3,20)', 'SUM penceresi eksik (20)']],
};
const GT_SKIP = { 30: 'Fama-French faktörü (MKT/SMB/HML) yok', 143: 'SELF (kendi dünkü değeri) özyinelemeli', 146: 'SMA iki bağımsız değişkenli, tanımsız',
  149: 'FILTER + 252 pencere', 165: 'SUMAC penceresi tanımsız', 166: 'rapor metni bozuk (işleç eksik)', 183: 'SUMAC penceresi tanımsız' };
const WQ_SKIP = { 56: 'piyasa değeri (cap) verisi yok' };
function cleanGT(id, s) {
  let x = s.toUpperCase().replace(/\s+/g, '').replace(/，/g, ',').replace(/？/g, '?').replace(/：/g, ':').replace(/–/g, '-').replace(/;+$/, '')
    .replace(/\.\//g, '/').replace(/\.\*/g, '*').replace(/\)OR\(/g, ')||(');
  for (const [a, b] of GT_FIX[id] || []) { if (a === '*') x = b; else if (a === '+SON') x = x + b; else { if (!x.includes(a)) throw new Error('düzeltme bulunamadı: ' + a); x = x.split(a).join(b); } }
  return x;
}
function cleanWQ(s) { return s.toUpperCase().replace(/\s+/g, ''); }

function loadFormulas(src = null) {
  const F = src && typeof src === 'object' ? src : require('./alfa-formulleri');
  const wq = F.WQ, gt = F.GT;
  const list = [], dropped = [];
  for (const [k, s] of Object.entries(wq)) { const id = +k, name = 'WQ' + String(id).padStart(3, '0');
    if (WQ_SKIP[id]) { dropped.push({ name, why: WQ_SKIP[id] }); continue; }
    try { list.push({ name, src: cleanWQ(s), ast: keyed(norm(P(cleanWQ(s)))) }); } catch (e) { dropped.push({ name, why: e.message }); } }
  for (const [k, s] of Object.entries(gt)) { const id = +k, name = 'GT' + String(id).padStart(3, '0');
    if (GT_SKIP[id]) { dropped.push({ name, why: GT_SKIP[id] }); continue; }
    try { const c = cleanGT(id, s); list.push({ name, src: c, ast: keyed(norm(P(c))) }); } catch (e) { dropped.push({ name, why: e.message }); } }
  return { list, dropped };
}

// ---------------- hesap ----------------
// panel = N adet Float64Array (uzunluk L; son eleman = şimdiki dakika). Sayı = her yerde aynı.
function evaluate(formulas, data, opts = {}) {
  const { N, T } = data, cache = new Map();
  const mk = L => { const a = new Array(N); for (let i = 0; i < N; i++) a[i] = new Float64Array(L).fill(NaN); return a; };
  const leafCache = {};
  function leaf(v, L) { const src = data[v]; const out = new Array(N); for (let i = 0; i < N; i++) out[i] = src[i].subarray(T - L, T); return out; }
  function ev(n, need) {
    need = Math.min(need, T);
    if (n.k === 'num') return n.v;
    const ck = n.key + '|' + need; if (cache.has(ck)) return cache.get(ck);
    const r = ev0(n, need); cache.set(ck, r); return r;
  }
  function map1(x, L, fn) { if (typeof x === 'number') return fn(x); const o = mk(L); for (let i = 0; i < N; i++) { const a = x[i], b = o[i]; for (let t = 0; t < L; t++) { const v = fn(a[t]); b[t] = Number.isFinite(v) ? v : NaN; } } return o; }
  function map2(x, y, L, fn) {
    if (typeof x === 'number' && typeof y === 'number') return fn(x, y);
    const o = mk(L); for (let i = 0; i < N; i++) { const a = typeof x === 'number' ? null : x[i], b = typeof y === 'number' ? null : y[i], c = o[i];
      for (let t = 0; t < L; t++) { const v = fn(a ? a[t] : x, b ? b[t] : y); c[t] = Number.isFinite(v) ? v : NaN; } } return o;
  }
  const B = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b,
    '^': (a, b) => { const v = Math.pow(a, b); return Number.isNaN(v) && a < 0 ? -Math.pow(-a, b) : v; },
    '<': (a, b) => (a !== a || b !== b ? NaN : +(a < b)), '>': (a, b) => (a !== a || b !== b ? NaN : +(a > b)), '<=': (a, b) => (a !== a || b !== b ? NaN : +(a <= b)),
    '>=': (a, b) => (a !== a || b !== b ? NaN : +(a >= b)), '==': (a, b) => (a !== a || b !== b ? NaN : +(a === b)), '!=': (a, b) => (a !== a || b !== b ? NaN : +(a !== b)),
    '&&': (a, b) => (a !== a || b !== b ? NaN : +(a !== 0 && b !== 0)), '||': (a, b) => (a !== a || b !== b ? NaN : +(a !== 0 || b !== 0)) };
  // zaman serisi penceresi: çocuk (need + w - 1) satır; pencerede NaN varsa sonuç NaN (pandas min_periods = pencere)
  function roll(x, need, w, fn) {
    const L = need, o = mk(L); if (typeof x === 'number') { for (let i = 0; i < N; i++) o[i].fill(fn(new Float64Array(w).fill(x))); return o; }
    const CL = x[0].length, off = CL - L;
    for (let i = 0; i < N; i++) { const a = x[i], b = o[i];
      for (let t = 0; t < L; t++) { const e = t + off, s = e - w + 1; if (s < 0) continue; let ok = true; for (let k = s; k <= e; k++) if (a[k] !== a[k]) { ok = false; break; } if (!ok) continue; const v = fn(a.subarray(s, e + 1)); b[t] = Number.isFinite(v) ? v : NaN; } }
    return o;
  }
  function roll2(x, y, need, w, fn) {
    const L = need, o = mk(L), X = typeof x === 'number' ? null : x, Y = typeof y === 'number' ? null : y; if (!X || !Y) return o; // sabitle korelasyon tanımsız
    const offx = X[0].length - L, offy = Y[0].length - L;
    for (let i = 0; i < N; i++) { const a = X[i], c = Y[i], b = o[i];
      for (let t = 0; t < L; t++) { const ex = t + offx, ey = t + offy; if (ex - w + 1 < 0 || ey - w + 1 < 0) continue;
        const sa = a.subarray(ex - w + 1, ex + 1), sc = c.subarray(ey - w + 1, ey + 1); let ok = true; for (let k = 0; k < w; k++) if (sa[k] !== sa[k] || sc[k] !== sc[k]) { ok = false; break; } if (!ok) continue;
        const v = fn(sa, sc); b[t] = Number.isFinite(v) ? v : NaN; } }
    return o;
  }
  const sum = a => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k]; return s; };
  const mean = a => sum(a) / a.length;
  const sd = a => { const m = mean(a); let s = 0; for (let k = 0; k < a.length; k++) s += (a[k] - m) ** 2; return a.length > 1 ? Math.sqrt(s / (a.length - 1)) : NaN; };
  const cov = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0; for (let k = 0; k < a.length; k++) s += (a[k] - ma) * (b[k] - mb); return a.length > 1 ? s / (a.length - 1) : NaN; };
  const corr = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0; for (let k = 0; k < a.length; k++) { const x = a[k] - ma, y = b[k] - mb; s += x * y; sa += x * x; sb += y * y; } return sa > 0 && sb > 0 ? s / Math.sqrt(sa * sb) : 0; }; // pencerede bir taraf sabitse ilişki yok = 0 (yaygın uygulama: NaN/inf → 0)
  function ev0(n, need) {
    if (n.k === 'leaf') { if (n.v === 'BC' || n.v === 'BO') { const src = data[n.v]; const out = new Array(N); const s = src.subarray(T - need, T); for (let i = 0; i < N; i++) out[i] = s; return out; } return leaf(n.v, need); }
    if (n.k === 'neg') return map1(ev(n.x, need), need, v => -v);
    if (n.k === 'bin') return map2(ev(n.l, need), ev(n.r, need), need, B[n.o]);
    if (n.k === 'if') { const c = ev(n.c, need), a = ev(n.a, need), b = ev(n.b, need);
      if (typeof c === 'number') return c !== c ? NaN : (c ? a : b);
      const o = mk(need); for (let i = 0; i < N; i++) for (let t = 0; t < need; t++) { const cv = c[i][t]; if (cv !== cv) continue; const v = cv ? (typeof a === 'number' ? a : a[i][t]) : (typeof b === 'number' ? b : b[i][t]); o[i][t] = Number.isFinite(v) ? v : NaN; } return o; }
    if (n.k === 'ignore') return 0;
    const f = n.f, w = n.w;
    switch (f) {
      case 'ABS': return map1(ev(n.args[0], need), need, Math.abs);
      case 'LOG': return map1(ev(n.args[0], need), need, v => (v > 0 ? Math.log(v) : NaN));
      case 'SIGN': return map1(ev(n.args[0], need), need, v => (v !== v ? NaN : Math.sign(v)));
      case 'SPOW': return map2(ev(n.args[0], need), ev(n.args[1], need), need, (a, b) => Math.sign(a) * Math.pow(Math.abs(a), b));
      case 'EMAX': return map2(ev(n.args[0], need), ev(n.args[1], need), need, (a, b) => (a !== a || b !== b ? NaN : Math.max(a, b)));
      case 'EMIN': return map2(ev(n.args[0], need), ev(n.args[1], need), need, (a, b) => (a !== a || b !== b ? NaN : Math.min(a, b)));
      case 'CS_RANK': case 'CS_SCALE': case 'CS_DEMEAN': {
        const x = ev(n.args[0], need); if (typeof x === 'number') return f === 'CS_RANK' ? 1 : f === 'CS_DEMEAN' ? 0 : NaN;
        const o = mk(need);
        for (let t = 0; t < need; t++) {
          const idx = []; for (let i = 0; i < N; i++) if (x[i][t] === x[i][t]) idx.push(i); const m = idx.length; if (!m) continue;
          if (f === 'CS_RANK') { idx.sort((p, q) => x[p][t] - x[q][t]); let k = 0; while (k < m) { let j = k; while (j + 1 < m && x[idx[j + 1]][t] === x[idx[k]][t]) j++; const r = (k + j) / 2 + 1; for (let z = k; z <= j; z++) o[idx[z]][t] = r / m; k = j + 1; } }
          else if (f === 'CS_DEMEAN') { let s = 0; for (const i of idx) s += x[i][t]; s /= m; for (const i of idx) o[i][t] = x[i][t] - s; }
          else { let s = 0; for (const i of idx) s += Math.abs(x[i][t]); if (s > 0) for (const i of idx) o[i][t] = x[i][t] * n.s / s; }
        }
        return o; }
      case 'DELAY': case 'DELTA': {
        const x = ev(n.args[0], need + w); if (typeof x === 'number') return f === 'DELAY' ? x : 0;
        const o = mk(need), off = x[0].length - need;
        for (let i = 0; i < N; i++) for (let t = 0; t < need; t++) { const e = t + off, s = e - w; if (s < 0) continue; const v = f === 'DELAY' ? x[i][s] : x[i][e] - x[i][s]; o[i][t] = Number.isFinite(v) ? v : NaN; }
        return o; }
      case 'CORR': return roll2(ev(n.args[0], need + w - 1), ev(n.args[1], need + w - 1), need, w, corr);
      case 'COV': return roll2(ev(n.args[0], need + w - 1), ev(n.args[1], need + w - 1), need, w, cov);
      case 'SUMIF': return roll2(ev(n.args[0], need + w - 1), ev(n.args[1], need + w - 1), need, w, (a, c) => { let s = 0; for (let k = 0; k < a.length; k++) if (c[k]) s += a[k]; return s; });
      case 'EMA': { // GTJA SMA(A,n,m): Y = (m*A + (n-m)*Y') / n — özyinelemeli, bütün geçmiş kullanılır
        const x = ev(n.args[0], T); const nn = n.n, mm = n.m; if (typeof x === 'number') return x;
        const o = mk(need), off = x[0].length - need;
        for (let i = 0; i < N; i++) { let y = NaN; const a = x[i]; for (let k = 0; k < a.length; k++) { const v = a[k]; if (v === v) y = y !== y ? v : (mm * v + (nn - mm) * y) / nn; if (k >= off) o[i][k - off] = y; } }
        return o; }
    }
    const x = ev(n.args[0], need + w - 1);
    switch (f) {
      case 'SUM': return roll(x, need, w, sum);
      case 'MEAN': return roll(x, need, w, mean);
      case 'STD': return roll(x, need, w, sd);
      case 'PROD': return roll(x, need, w, a => { let p = 1; for (let k = 0; k < a.length; k++) p *= a[k]; return p; });
      case 'TSMIN': return roll(x, need, w, a => { let m = Infinity; for (let k = 0; k < a.length; k++) if (a[k] < m) m = a[k]; return m; });
      case 'TSMAX': return roll(x, need, w, a => { let m = -Infinity; for (let k = 0; k < a.length; k++) if (a[k] > m) m = a[k]; return m; });
      case 'ARGMAX': return roll(x, need, w, a => { let j = 0; for (let k = 1; k < a.length; k++) if (a[k] > a[j]) j = k; return j + 1; });
      case 'ARGMIN': return roll(x, need, w, a => { let j = 0; for (let k = 1; k < a.length; k++) if (a[k] < a[j]) j = k; return j + 1; });
      case 'HIGHDAY': return roll(x, need, w, a => { let j = 0; for (let k = 1; k < a.length; k++) if (a[k] >= a[j]) j = k; return a.length - 1 - j; });
      case 'LOWDAY': return roll(x, need, w, a => { let j = 0; for (let k = 1; k < a.length; k++) if (a[k] <= a[j]) j = k; return a.length - 1 - j; });
      case 'TSRANK': return roll(x, need, w, a => { const v = a[a.length - 1]; let lt = 0, eq = 0; for (let k = 0; k < a.length; k++) { if (a[k] < v) lt++; else if (a[k] === v) eq++; } return (lt + (eq + 1) / 2) / a.length; });
      case 'DECAY': return roll(x, need, w, a => { let s = 0; const d = a.length; for (let k = 0; k < d; k++) s += a[k] * (k + 1); return s / (d * (d + 1) / 2); });
      case 'WMA': return roll(x, need, w, a => { let s = 0, ws = 0; const d = a.length; for (let k = 0; k < d; k++) { const q = Math.pow(0.9, d - 1 - k); s += a[k] * q; ws += q; } return s / ws; });
      case 'COUNT': return roll(x, need, w, a => { let s = 0; for (let k = 0; k < a.length; k++) if (a[k]) s++; return s; });
      case 'SLOPE': return roll(x, need, w, a => { const d = a.length, xm = (d + 1) / 2, ym = mean(a); let sxy = 0, sxx = 0; for (let k = 0; k < d; k++) { sxy += (k + 1 - xm) * (a[k] - ym); sxx += (k + 1 - xm) ** 2; } return sxy / sxx; });
    }
    throw new Error('hesaplanamayan işlev ' + f);
  }
  const res = {};
  for (const F of formulas) {
    let v = null; try { const x = ev(F.ast, opts.full ? T : 1); v = new Float64Array(N); for (let i = 0; i < N; i++) v[i] = typeof x === 'number' ? NaN : x[i][x[i].length - 1]; } catch (e) { v = null; if (opts.throwErr) throw e; }
    res[F.name] = v;
  }
  return res;
}
// mumlar → panel. bars: Map(sym → [{t,o,h,l,c,v,q}]), m = son kapanmış dakikanın açılış zamanı
function buildPanel(syms, bars, m, T, bench) {
  const N = syms.length, t0 = m - (T - 1) * 60000;
  const arr = () => { const a = new Array(N); for (let i = 0; i < N; i++) a[i] = new Float64Array(T).fill(NaN); return a; };
  const O = arr(), H = arr(), L = arr(), C = arr(), V = arr(), Q = arr(), W = arr();
  syms.forEach((s, i) => { for (const b of bars.get(s) || []) { const k = (b.t - t0) / 60000; if (k < 0 || k >= T || k !== Math.floor(k)) continue; O[i][k] = b.o; H[i][k] = b.h; L[i][k] = b.l; C[i][k] = b.c; V[i][k] = b.v; Q[i][k] = b.q; W[i][k] = b.v > 0 ? b.q / b.v : b.c; } });
  const BC = new Float64Array(T).fill(NaN), BO = new Float64Array(T).fill(NaN);
  for (const b of bars.get(bench) || []) { const k = (b.t - t0) / 60000; if (k < 0 || k >= T || k !== Math.floor(k)) continue; BC[k] = b.c; BO[k] = b.o; }
  return { N, T, O, H, L, C, V, Q, W, BC, BO };
}
module.exports = { tokenize, parse, norm, keyed, loadFormulas, evaluate, buildPanel, cleanGT, cleanWQ, GT_FIX, GT_SKIP, WQ_SKIP };
