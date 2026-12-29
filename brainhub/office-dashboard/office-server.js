'use strict';
// BrainHub Trade Office - salt-okunur (read-only) izleme sunucusu.
// Brain Hub'a yalnız GET istekleri atar, hiçbir ayarı/emri değiştirmez.
// Token tarayıcıya gönderilmez; yalnız bu süreçte bellekte tutulur.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const OFFICE_VERSION = '2.5.328-R2544.388-JEV-Brain';
const HERE = __dirname;
const BRAIN_ROOT = process.env.BRAINHUB_ROOT || 'C:\\JEV-Brain\\runtime'; // CLAUDE_R2544_12_JEV_BRAIN
const BACKUP_ROOT = process.env.BRAINHUB_BACKUP_ROOT || 'C:\\JEV-Brain\\BrainHubBackups';
const BRAIN_URL = (process.env.BRAINHUB_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
let lastSystemStart = 0; // R2544.58: last 'Sistemi aç' (no second start within 2 min)
const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const ROUTER_URL = (process.env.ROUTER_URL || 'http://127.0.0.1:20128').replace(/\/+$/, '');
const HEADROOM_URL = (process.env.HEADROOM_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '');
const HOST = process.env.OFFICE_HOST || '127.0.0.1';
const PORT = Number(process.env.OFFICE_PORT || 8790);
const TOKEN = String(process.env.BRAINHUB_CLIENT_TOKEN || '').trim();
const OFFICE_KEY = String(process.env.OFFICE_KEY || '').trim();
const DEMO = process.env.OFFICE_DEMO === '1';
const ACCOUNT_ENABLED = process.env.OFFICE_ACCOUNT !== '0';
const LOOPBACK = ['127.0.0.1', '::1', 'localhost'].includes(HOST);

if (!LOOPBACK && OFFICE_KEY.length < 24) {
  console.error('OFFICE_HOST loopback değilse en az 24 karakterlik OFFICE_KEY zorunludur.');
  process.exit(2);
}

// Brain Hub tarafında yalnız bu GET yollarına izin var.
const ALLOWED_BRAIN_PATHS = new Set([
  '/health', '/live/status', '/live/burst', '/vision/progress', '/jev/budget', '/models/healthy', '/live/account', '/live/real-wallet', '/journal', '/live/positions', '/context/jev-live-mirror', '/chart/png',
  '/scanner/last', '/jev/knowledge', '/learning/case-memory', // R2544.19 read-only provenance/case memory
  '/live/top3', // R2544.56 İlk 3 Avcısı status
  '/live/zirve5', // R2544.64 ZİRVE-5 SHORT status
  '/live/movers', // R2544.65 kaçan hareket denetimi
  '/live/kesif', // R2544.148 KEŞİF: modellerin kendi tahmini + karne
  '/live/anlik', // R2544.200 ANLIK HAT (gölge): kapılar, JEV/kurul izinleri, Goxel, grafik
  '/live/spartacus', // R2544.217 SPARTACUS: tek ana strateji + birleşik beyin + çift yön yürütme
  '/live/alfa', '/live/alfa-grafik', // R2544.387 Alfa stratejisi
  '/live/fibo-hacim', '/live/fibo-hacim-grafik', // R2544.372 FİBO + HACİM kartı ve canlı grafiği
  '/live/sepet', // R2544.275 SEPET: göreli güç çifti (1 AL + 1 SAT), öğrenme + karne
  '/live/spartacus-chart', // R2544.265: Office callout grafik verisi (Android + read-only)
  '/setup/status', '/setup/system-check', '/setup/update-status' // R2544.260 kurulum + lisans + PC denetimi + guncelleme
]);

function loadLocalLicenseGuard() {
  try {
    const p1 = path.join(BRAIN_ROOT, 'server', 'license-guard.js');
    const p2 = path.join(HERE, '..', 'license-guard.js');
    const modPath = fs.existsSync(p1) ? p1 : p2;
    if (!fs.existsSync(modPath)) return null;
    const { createLicenseGuard } = require(modPath);
    return createLicenseGuard({ root: BRAIN_ROOT, dataDir: path.join(BRAIN_ROOT, 'data') });
  } catch {
    return null;
  }
}

const cache = new Map();
// R2544.190 (17.11 kopmalar): bu iş her snapshot isteğinde 150 bin günlük satırını baştan okuyordu (~1,1 sn eşzamanlı) ->
// Office sekme başına yarım çekirdek yiyor, çekirdek istekleri UND_ERR_SOCKET/ECONNRESET ile düşüyordu. Artık satırlar bir kez
// okunur, sonra yalnız yeni zamanlı satırlar eklenir (10 dk örtüşme, kimlikle tekrar ayıklanır); sonuç aynı pozisyon verisi için saklanır.
const CANON_SQL="SELECT id,ts,kind,symbol,payload FROM journal WHERE ts>=? AND kind IN ('POSITION_CLOSED','R2542_OFFICE_EVENT','LIVE_EXECUTION','JEV_POSITION_EXECUTION','CLOSE_EXIT_EVIDENCE') ORDER BY ts ASC";
const CANON_OVERLAP_MS=10*60000, CANON_TTL_MS=15000;
const canonRec={ids:new Set(),records:[],maxTs:0};
const canonOut={src:null,at:0,val:null};
function canonRecords(db){
  const rows=db.prepare(CANON_SQL).all(canonRec.maxTs?canonRec.maxTs-CANON_OVERLAP_MS:0);
  let unsorted=false;
  for(const x of rows){
    if(canonRec.ids.has(x.id))continue;
    const rec={...x,payload:JSON.parse(x.payload)};
    const last=canonRec.records[canonRec.records.length-1];if(last&&rec.ts<last.ts)unsorted=true;
    canonRec.ids.add(x.id);canonRec.records.push(rec);if(x.ts>canonRec.maxTs)canonRec.maxTs=x.ts;
  }
  if(unsorted)canonRec.records.sort((a,b)=>a.ts-b.ts);
  return canonRec.records;
}
function canonicalPositions(data){
 if(!data)return data;
 if(canonOut.src===data&&Date.now()-canonOut.at<CANON_TTL_MS)return canonOut.val;
 let db;
 try{
   const {DatabaseSync}=require('node:sqlite');
   const perfPath=fs.existsSync(path.join(BRAIN_ROOT,'server','office-performance.js'))?path.join(BRAIN_ROOT,'server','office-performance.js'):path.join(HERE,'..','office-performance.js');
   const {enrichCloses,performanceReport}=require(perfPath);
   db=new DatabaseSync(path.join(BRAIN_ROOT,'data','brainhub.sqlite'),{readOnly:true});
   const records=canonRecords(db);
   const val={...data,closed:enrichCloses(data.closed||[],records),performance:performanceReport(records,data.open||[]),reportingOverlay:'READ_ONLY_SQLITE_CANONICAL'};
   Object.assign(canonOut,{src:data,at:Date.now(),val});
   return val;
 }catch(e){return {...data,reportingOverlayError:String(e.message).slice(0,160)};}
 finally{if(db)db.close();}
}

const SECRETISH = /(api[-_]?key|secret|token|password|authorization|signature|privatekey|listenkey)/i;

function nowIso() { return new Date().toISOString(); }
function finite(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function clip(v, n = 240) { return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n); }

function scrub(value, depth = 0) {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.slice(0, 400).map(x => scrub(x, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRETISH.test(k)) continue;
      out[k] = scrub(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // Olası anahtar biçimlerini maskele (sk-or-v1-..., uzun hex/base64 dizileri)
    return value.replace(/sk-or-v1-[A-Za-z0-9]+/g, 'sk-or-v1-***').replace(/\b[A-Za-z0-9_-]{48,}\b/g, '***');
  }
  return value;
}

async function getJson(url, { timeoutMs = 8000, headers = {} } = {}) {
  const started = Date.now();
  try {
    const r = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: clip(text, 300) }; }
    return { ok: r.ok, status: r.status, data, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, status: 0, error: clip(e?.cause?.code || e?.message || e, 160), ms: Date.now() - started };
  }
}

const CONTROL_ROUTES = {
  '/api/control/close': '/live/position/close', '/api/control/sizing': '/live/sizing', '/api/control/system': '/system/shutdown',
  '/api/control/mode': '/live/mode', '/api/control/arm': '/live/arm', '/api/control/disarm': '/live/disarm', '/api/control/oto': '/live/leader-auto',
  '/api/control/run': '/live/run', '/api/control/top3': '/live/top3', '/api/control/lanes': '/live/lanes', '/api/control/zirve5': '/live/zirve5',
  '/api/control/kesif': '/live/kesif', '/api/control/anlik': '/live/anlik', '/api/control/spartacus': '/live/spartacus', '/api/control/sepet': '/live/sepet', '/api/control/fibo-hacim': '/live/fibo-hacim', '/api/control/alfa': '/live/alfa',
  '/api/control/setup/legal-consent': '/setup/legal-consent',
  '/api/control/setup/license': '/setup/license',
  '/api/control/setup/binance': '/setup/binance',
  '/api/control/setup/openrouter': '/setup/openrouter',
  '/api/control/setup/router-key': '/setup/router-key',
  '/api/control/setup/disable-sleep': '/setup/disable-sleep',
  '/api/control/setup/update-channel': '/setup/update-channel',
  '/api/control/setup/update-check': '/setup/update-check',
  '/api/control/setup/update-apply': '/setup/update-apply',
  '/api/control/setup/update-upload': '/setup/update-upload'
};
// Only these fields ever reach the core; anything else in the Office request is dropped (OTO sizing, burst switch etc.
// stay with the user's existing config).
const CONTROL_BODY = {
  // R2544.217 SPARTACUS: tek ana strateji — yalnız izinli aç/kapa, yön, JEV/kurul, marj, kaldıraç, lot ve giriş tipi alanları
  '/api/control/spartacus': b => {
    const out = {};
    for (const k of ['enabled', 'test', 'live', 'longEnabled', 'shortEnabled', 'jevEnabled', 'commanderScan', 'committeeEnabled', 'makerGiris', 'gelecekCanli', 'kovalamaFreni', 'roiAvci', 'top6Model', 'ilk20Kural', 'atesleme', 'erkenKismi']) if (typeof b[k] === 'boolean') out[k] = b[k]; // R2544.345 erkenKismi // R2544.325 atesleme // R2544.321 ilk20Kural // R2544.320 top6Model // R2544.313 kovalamaFreni // R2544.311 maker giriş + GELECEK canlı anahtarları
    for (const k of ['marginQuote', 'leverage', 'maxPositions', 'maxSpreadBps', 'liveLossLimitUsd', 'top6ModelMarj']) if (b[k] != null && Number.isFinite(Number(b[k]))) out[k] = Number(b[k]); // R2544.284 tek CANLI zarar sınırı
    if (b.entryMode === 'SMART_LIMIT' || b.entryMode === 'MARKET') out.entryMode = b.entryMode;
    return out;
  },
  // R2544.275 SEPET: yalnız TEST/CANLI anahtarı, marj, kaldıraç ve gölge aç/kapa (bacak sayısı sabit 2)
  '/api/control/fibo-hacim': b => { const o = {}; for (const k of ['test', 'live', 'tek', 'long', 'hoca', 'fitil']) if (typeof b[k] === 'boolean') o[k] = b[k]; for (const k of ['topSayi', 'marginQuote', 'leverage', 'maxPositions', 'zararSiniriUsd']) if (b[k] != null && Number.isFinite(Number(b[k]))) o[k] = Number(b[k]); if (b.confirm === 'LIVE') o.confirm = 'LIVE'; if (/^[a-f0-9]{12}$/.test(String(b.kapat || ''))) o.kapat = b.kapat; return o; }, // R2544.372
  '/api/control/alfa': b => { const o = {}; for (const k of ['test', 'live', 'long', 'kurA', 'kurB', 'kurC', 'hoca']) if (typeof b[k] === 'boolean') o[k] = b[k]; for (const k of ['topSayi', 'marginQuote', 'leverage', 'maxPositions', 'zararSiniriUsd']) if (b[k] != null && Number.isFinite(Number(b[k]))) o[k] = Number(b[k]); if (b.confirm === 'LIVE') o.confirm = 'LIVE'; if (/^[a-zA-Z]{3,8}$/.test(String(b.duzen || ''))) o.duzen = String(b.duzen); if (/^[a-f0-9]{12}$/.test(String(b.kapat || ''))) o.kapat = b.kapat; return o; }, // R2544.387
  '/api/control/sepet': b => { const e = b.exec && typeof b.exec === 'object' ? b.exec : null, ex = e ? Object.fromEntries(Object.entries(e).filter(([k, v]) => (['test', 'live', 'jev'].includes(k) && typeof v === 'boolean') || (['marginQuote', 'leverage', 'liveLossLimitUsd'].includes(k) && Number.isFinite(Number(v))))) : null;
    return { ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), ...(ex && Object.keys(ex).length ? { exec: ex } : {}) }; },
  // R2544.200 ANLIK HAT (gölge): aç / kapa; R2544.202 yürütücü: yalnız bu alanlar (TEST/CANLI anahtarı, kapı, marj, en çok lot, kaldıraç)
  '/api/control/anlik': b => { const e = b.exec && typeof b.exec === 'object' ? b.exec : null, ex = e ? Object.fromEntries(Object.entries(e).filter(([k, v]) => (['test', 'live', 'autoLive'].includes(k) && typeof v === 'boolean') ||
    (k === 'gate' && typeof v === 'string' && /^[A-Z_]{3,12}$/.test(v)) || (['marginQuote', 'maxPositions', 'leverage', 'maxLeverage'].includes(k) && Number.isFinite(Number(v))))) : null;
    return { ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), ...(ex && Object.keys(ex).length ? { exec: ex } : {}) }; },
  // R2544.148 KEŞİF (gölge): only the on / off switch, the cadence and the provider set
  '/api/control/kesif': b => ({ ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), ...(Number.isFinite(Number(b.cadenceMin)) && b.cadenceMin != null ? { cadenceMin: Number(b.cadenceMin) } : {}), ...(b.providers === 'ALL' || b.providers === 'WIDE' ? { providers: b.providers } : {}), ...(b.soz && typeof b.soz === 'object' ? { soz: { ...(typeof b.soz.enabled === 'boolean' ? { enabled: b.soz.enabled } : {}), ...(typeof b.soz.goxelExit === 'boolean' ? { goxelExit: b.soz.goxelExit } : {}) } } : {}), source: 'OFFICE' }),
  '/api/control/mode': b => {
    const out = { mode: String(b.mode || '').toUpperCase(), confirm: String(b.confirm || '').toUpperCase() };
    const bal = Number(b.testBalance);
    if (b.testBalance != null && Number.isFinite(bal) && bal > 0) out.testBalance = bal;
    if (b.restart === true) out.restart = true;
    return out;
  },
  '/api/control/arm': b => ({ confirm: String(b.confirm || '') }),
  '/api/control/disarm': () => ({ reason: 'OFFICE_USER' }),
  '/api/control/oto': b => ({ enabled: b.enabled === true }),
  // R2544.142 (kullanıcı 10.11: bakiye / marj / kaldıraç kartı): the normal system's margin / leverage and the vur-kaç margin / leverage
  // cap have their OWN route; it never carries the OTO switch (a switch request still never changes sizing)
  '/api/control/sizing': b => { const out = {
    lane: ['normal','burst','top3','zirve5','kesif'].includes(b.lane)?b.lane:'INVALID',
    marginQuote:b.marginQuote,
    ...(Object.prototype.hasOwnProperty.call(b,'leverage')?{leverage:b.leverage}:{}),
    expectedRevision:typeof b.expectedRevision==='string'?b.expectedRevision:null
  }; out.source = 'OFFICE'; return out; },
  '/api/control/close': b => ({ id: /^[A-Za-z0-9:_-]{4,80}$/.test(String(b.id || '')) ? String(b.id) : '', ...(typeof b.confirm === 'string' ? { confirm: b.confirm.toUpperCase() } : {}) }),
  '/api/control/system': b => ({ confirm: String(b.confirm || '').toUpperCase(), source: 'OFFICE' }),
  '/api/control/run': b => {
    const action = String(b.action || '').toUpperCase();
    const out = { action: ['STOP', 'START_TEST', 'RESET_TEST', 'GO_LIVE', 'GO_TEST'].includes(action) ? action : 'INVALID' };
    if (typeof b.confirm === 'string') out.confirm = b.confirm.toUpperCase();
    const bal = Number(b.testBalance);
    if (b.testBalance != null && Number.isFinite(bal) && bal > 0) out.testBalance = bal;
    return out;
  },
  // R2544.56 İlk 3 Avcısı: only the three switches (the core still demands confirm 'LIVE' for liveEnabled:true).
  // R2544.57 lanes: only the two lane switches and the confirmation
  '/api/control/lanes': b => {
    const out = { source: 'OFFICE' };
    for (const k of ['normal', 'top3', 'zirve5', 'kesif', 'scalp5m', 'trade15m', 'burst']) if (typeof b[k] === 'boolean') out[k] = b[k]; // R2544.60 sub-lanes, R2544.64 ZİRVE-5
    if (typeof b.confirm === 'string') out.confirm = b.confirm.toUpperCase();
    return out;
  },
  // R2544.64 ZİRVE-5 SHORT: its two switches (TEST on/off, LIVE permission) and the confirmation; the core demands 'LIVE'
  '/api/control/zirve5': b => {
    const out = { source: 'OFFICE' };
    for (const k of ['enabled', 'liveEnabled', 'jevMode', 'longEnabled', 'shortEnabled', 'partialEnabled', 'requireSweep', 'committeeMode']) if (typeof b[k] === 'boolean') out[k] = b[k];
    // R2544.67.5: ZİRVE-5's own margin (USDT) and leverage; null = back to risk-based sizing / İlk 3 leverage. The core validates.
    if (b.marginQuote === null || (typeof b.marginQuote === 'number' && Number.isFinite(b.marginQuote))) out.marginQuote = b.marginQuote;
    if (b.leverage === null || Number.isInteger(b.leverage)) out.leverage = b.leverage;
    for (const k of ['partAtR', 'partShare']) if (b[k] === null || (typeof b[k] === 'number' && Number.isFinite(b[k]))) out[k] = b[k]; // R2544.73 kâr koruma level/share
    if (typeof b.confirm === 'string') out.confirm = b.confirm.toUpperCase();
    return out;
  },
  '/api/control/top3': b => {
    const out = {};
    for (const k of ['enabled', 'jevMode', 'liveEnabled', 'earlyEnabled', 'topEnabled', 'partialEnabled', 'topSweep', 'committeeMode']) if (typeof b[k] === 'boolean') out[k] = b[k];
    for (const k of ['earlyJev', 'topJev']) if (typeof b[k] === 'boolean' || b[k] === null) out[k] = b[k]; // R2544.67 sub-strategy JEV choice (null = lane)
    if (b.restartWindow === true) out.restartWindow = true; // new 24 h TEST window
    // R2544.57: İlk 3 margin (USDT, null = automatic) and leverage; the core validates ranges and needs 'LIVE' in LIVE
    if (b.marginQuote === null || (typeof b.marginQuote === 'number' && Number.isFinite(b.marginQuote))) out.marginQuote = b.marginQuote;
    if (Number.isInteger(b.leverage)) out.leverage = b.leverage;
    for (const k of ['partAtR', 'partShare']) if (b[k] === null || (typeof b[k] === 'number' && Number.isFinite(b[k]))) out[k] = b[k]; // R2544.73
    if (typeof b.confirm === 'string') out.confirm = b.confirm.toUpperCase();
    return out;
  },
  '/api/control/setup/legal-consent': b => ({
    confirmText: String(b.confirmText || ''),
    checks: {
      notInvestmentAdvice: b?.checks?.notInvestmentAdvice === true || b?.notInvestmentAdvice === true,
      highLeverageLossRisk: b?.checks?.highLeverageLossRisk === true || b?.highLeverageLossRisk === true,
      apiWithdrawalsDisabled: b?.checks?.apiWithdrawalsDisabled === true || b?.apiWithdrawalsDisabled === true,
      fullUserResponsibility: b?.checks?.fullUserResponsibility === true || b?.fullUserResponsibility === true
    }
  }),
  '/api/control/setup/license': b => ({
    licenseKey: String(b.licenseKey || '').trim(),
    ...(typeof b.remoteControlUrl === 'string' && b.remoteControlUrl.trim() ? { remoteControlUrl: b.remoteControlUrl.trim() } : {})
  }),
  '/api/control/setup/binance': b => ({
    apiKey: String(b.apiKey || '').trim(),
    apiSecret: String(b.apiSecret || '').trim(),
    futuresEnabled: b.futuresEnabled === true,
    withdrawalsEnabled: b.withdrawalsEnabled === true,
    ipRestricted: b.ipRestricted === true
  }),
  '/api/control/setup/openrouter': b => ({ apiKey: String(b.apiKey || '').trim() }),
  '/api/control/setup/router-key': b => ({ routerKey: String(b.routerKey || '').trim() }),
  '/api/control/setup/disable-sleep': () => ({ confirm: true }),
  '/api/control/setup/update-channel': b => ({
    ...(typeof b.manifestUrl === 'string' ? { manifestUrl: b.manifestUrl.trim() } : {}),
    ...(typeof b.driveFolderUrl === 'string' ? { driveFolderUrl: b.driveFolderUrl.trim() } : {}),
    ...(typeof b.autoCheckEnabled === 'boolean' ? { autoCheckEnabled: b.autoCheckEnabled } : {})
  }),
  '/api/control/setup/update-check': b => (b?.manifest && typeof b.manifest === 'object' ? { manifest: b.manifest } : {}),
  '/api/control/setup/update-apply': () => ({ confirm: true }),
  '/api/control/setup/update-upload': b => ({
    manifest: b?.manifest && typeof b.manifest === 'object' ? b.manifest : null,
    zipBase64: typeof b?.zipBase64 === 'string' ? b.zipBase64.trim() : ''
  })
};
function readSmallBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function brainPost(p, body) {
  if (!Object.values(CONTROL_ROUTES).includes(p)) return { ok: false, status: 400, error: 'BRAIN_PATH_NOT_ALLOWED' };
  const headers = { 'content-type': 'application/json', ...(TOKEN ? { authorization: 'Bearer ' + TOKEN } : {}) };
  // R2544.143 (10.11 16:58: Office "Kapat" -> "PHAROS kapatılmadı: ECONNRESET"; the core was up, the request never reached it): a pooled
  // keep-alive connection the core had just closed was reused. Requests that are safe to send twice (close: a second call answers
  // "already" / "not found"; lanes / sizing / strategy settings: absolute values) are retried ONCE on such a socket error. Mode, run,
  // arm and system requests are never retried.
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(BRAIN_URL + p, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) });
      let data = null; try { data = await r.json(); } catch { data = null; }
      return { ok: r.ok, status: r.status, data, ...(attempt > 1 ? { retried: true } : {}) };
    } catch (e) {
      const code = String(e?.cause?.code || e?.code || '');
      if (attempt === 1 && RETRY_SAFE_POSTS.has(p) && SOCKET_RESET_CODES.has(code)) { await new Promise(r => setTimeout(r, 250)); continue; }
      return { ok: false, status: 502, error: clip(code || e?.message || e, 160) };
    }
  }
}
const RETRY_SAFE_POSTS = new Set(['/live/position/close', '/live/lanes', '/live/leader-auto', '/live/top3', '/live/zirve5']);
const SOCKET_RESET_CODES = new Set(['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE', 'UND_ERR_CLOSED']);
function brainGet(p, query = '') {
  if (!ALLOWED_BRAIN_PATHS.has(p)) throw new Error('BRAIN_PATH_NOT_ALLOWED');
  const headers = TOKEN ? { authorization: 'Bearer ' + TOKEN } : {};
  return getJson(BRAIN_URL + p + (query ? '?' + query : ''), { headers, timeoutMs: p === '/live/account' ? 15000 : 9000 });
}
async function brainBinary(p, query = '') {
  if (!ALLOWED_BRAIN_PATHS.has(p)) throw new Error('BRAIN_PATH_NOT_ALLOWED');
  const headers = TOKEN ? { authorization: 'Bearer ' + TOKEN } : {};
  const started = Date.now();
  try {
    const r = await fetch(BRAIN_URL + p + (query ? '?' + query : ''), { method:'GET', headers, signal:AbortSignal.timeout(20000) });
    const buf = Buffer.from(await r.arrayBuffer());
    return { ok:r.ok, status:r.status, data:buf, type:String(r.headers.get('content-type')||'application/octet-stream'), generatedAt:String(r.headers.get('x-chart-generated-at')||''), ms:Date.now()-started };
  } catch (e) {
    return { ok:false, status:0, data:Buffer.alloc(0), type:'application/octet-stream', error:clip(e?.cause?.code || e?.message || e,160), ms:Date.now()-started };
  }
}
// R2544.220: kısa süreli (15 sn) grafik PNG önbelleği + aynı istek tekilleştirme (coin/TF değişiminde takılma ve çakışmayı önler)
const chartPngCache = new Map();
const chartPngInFlight = new Map();

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  const t = Date.now();
  if (hit && t - hit.at < ttlMs) return hit.value;
  if (hit && hit.pending) return hit.value;
  const entry = hit || { at: 0, value: null };
  entry.pending = true;
  cache.set(key, entry);
  try {
    const value = await fn();
    cache.set(key, { at: Date.now(), value, pending: false });
    return value;
  } catch (e) {
    entry.pending = false;
    return entry.value;
  }
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

function tailFile(file, maxBytes = 96 * 1024) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return { ok: true, size: st.size, mtime: st.mtime.toISOString(), lines: buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-260) };
  } catch (e) {
    return { ok: false, error: clip(e?.code || e?.message, 80), lines: [] };
  }
}

// CLAUDE_R2544_4_PACKET_HEALTH: JEV istek boyutu günlüğü (yalnız metadata; piyasa verisi/anahtar yok).
function readPacketHealth() {
  const t = tailFile(path.join(BRAIN_ROOT, 'logs', 'jev-request-size.log'), 256 * 1024);
  if (!t.ok) return { ok: false, error: t.error };
  const rows = [];
  for (const l of t.lines) { try { rows.push(JSON.parse(l)); } catch {} }
  const last = rows[rows.length - 1] || null;
  const since = Date.now() - 3600000;
  const recent = rows.filter(r => Date.parse(r.at) >= since);
  const byPass = {};
  for (const r of recent) { const k = String(r.pass); byPass[k] = byPass[k] || { calls: 0, blocked: 0, targetExceeded:0, maxBytes: 0, targetBytes:r.targetBytes??null }; byPass[k].calls++; if (r.blocked) byPass[k].blocked++; if(r.targetExceeded)byPass[k].targetExceeded++; byPass[k].maxBytes = Math.max(byPass[k].maxBytes, Number(r.bytes) || 0); if(r.targetBytes!=null)byPass[k].targetBytes=r.targetBytes; }
  return { ok: true, at: last?.at || null, pass: last?.pass ?? null, bytes: last?.bytes ?? null, beforeBytes: last?.beforeBytes ?? null, maxBytes: last?.maxBytes ?? 48000, targetBytes:last?.targetBytes??null, targetExceeded:last?.targetExceeded===true, coreTruthProtected:last?.coreTruthProtected!==false,
    blocked: last?.blocked === true, trimSteps: (last?.trimStepsApplied || []).slice(-8), fitOmitted: Array.isArray(last?.fitOmitted) ? last.fitOmitted.slice(0,8) : [], contextBudget:last?.contextBudget||null, sections:last?.sections||null, marketSectionsBefore:last?.marketSectionsBefore||null,marketSectionsAfter:last?.marketSectionsAfter||null,wireEncoding:last?.wireEncoding||null, last60: { calls: recent.length, blocked: recent.filter(r => r.blocked).length, byPass } };
}

function listBackups() {
  try {
    const rows = fs.readdirSync(BACKUP_ROOT, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => {
        const full = path.join(BACKUP_ROOT, d.name);
        let mtime = null;
        try { mtime = fs.statSync(full).mtime.toISOString(); } catch {}
        // R2544.188: kurulum yedeği (yyyymmdd-hhmmss) hangi sürümü içeriyor; ada göre sıralama eski klasörleri en üste çıkarıyordu
        let release = null;
        if (/^\d{8}-\d{6}$/.test(d.name)) { try { const m = fs.readFileSync(path.join(full, 'server', 'server.js'), 'utf8').match(/RUNTIME_RELEASE='([^']+)'/); release = m ? m[1] : null; } catch {} }
        return { name: d.name, mtime, release, deploy: /^\d{8}-\d{6}$/.test(d.name) };
      })
      .sort((a, b) => (Number(b.deploy) - Number(a.deploy)) || String(b.mtime || '').localeCompare(String(a.mtime || '')));
    return { ok: true, root: BACKUP_ROOT, count: rows.length, latest: rows.slice(0, 8) };
  } catch (e) {
    return { ok: false, root: BACKUP_ROOT, error: clip(e?.code || e?.message, 80), count: 0, latest: [] };
  }
}

// Log satırlarını olaylara çevir (brainpub.log). Hassas veri içermez; yine de kısaltılır.
const LOG_RULES = [
  [/COMMITTEE LOCAL_DIRECT OK/, 'vision', 'Yerel görsel analiz tamamlandı'],
  [/VISION FREE QUOTA FAILOVER OK/, 'vision', 'Kiro free-quota görsel kurtarma başarılı'],
  [/VISION FREE QUOTA FAILOVER FAIL/, 'vision', 'Kiro free-quota görsel kurtarma başarısız'],
  [/PLAN WORKER ERROR/, 'workers', 'Plan worker hatası'],
  [/PLAN WORKER symbol=/, 'workers', 'Plan worker kararı'],
  [/LEADER AUTO ORDER/, 'exec', 'CANLI EMİR GÖNDERİLDİ'],
  [/LEADER AUTO BLOCK/, 'exec', 'OTO yürütme engellendi'],
  [/POSITION REVIEW/, 'positions', 'Açık pozisyon değerlendirmesi'],
  [/COMMITTEE OK/, 'workers', 'Ücretsiz komite yanıt verdi'],
  [/ASK FAIL|no healthy model|HTTP 4\d\d|HTTP 5\d\d/, 'workers', 'Model/rota hatası'],
  [/listening on/, 'brain', 'Brain Hub başlatıldı']
];
function parseLog(lines) {
  const out = [];
  for (const line of lines) {
    const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+(.*)$/.exec(line);
    if (!m) continue;
    const text = m[2];
    const rule = LOG_RULES.find(([re]) => re.test(text));
    if (!rule) continue;
    out.push({ ts: Date.parse(m[1]), source: 'log', desk: rule[1], title: rule[2], detail: clip(scrub(text), 220) });
  }
  return out.slice(-80);
}

function waitIsFake(wait) {
  // brainhub/wait-condition.js ile aynı kural (v9.5.109).
  const z = String(wait || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleUpperCase('tr-TR');
  if (!z) return true;
  if (/^(?:NONE|YOK|N\/A|-|—)(?:\b|\s|[—\-–(:;,.]|$)/u.test(z)) return true;
  return /SOMUT BEKLEME KOŞULU ÜRETMEDİ|SONRAKİ TAZE VERİDE YENİDEN DEĞERLENDİR|YENİDEN İNCELEME GEREKLİ/u.test(z);
}

// Journal kayıtlarını kısa olaylara dönüştür (ağır payload tarayıcıya gitmez).
// R2544.193 (kullanıcı 17.11: olay akışı "Gölge tahmin sonuçlandı" satırlarıyla dolu, ne olduğu yazmıyor; RUN_CONTROL ham kod):
// tanımsız olay türlerinin ayrıntısı kayıttaki gerçek alanlardan Türkçe yazılır; KEŞİF sonucu ekranda toplanabilsin diye yapılandırılmış da gelir.
const fmtR193 = v => { const n = Number(v); return Number.isFinite(n) ? (n >= 0 ? '+' : '') + n.toFixed(2) + 'R' : ''; };
const model193 = m => clip(String(m || '').replace(/^(ROUTER|FREE|OR|OVH|KILO|CF):/i, '').split('/').pop(), 40);
const sym193 = v => String(v || '').replace(/USDT$/, '');
const OUT193 = { TARGET:'hedef', STOP:'stop', TIME:'süre doldu', EXPIRED:'süre doldu', NONE:'yön yok', FLAT:'yatay' };
function eventDetail(kind, p) {
  try {
    switch (kind) {
      case 'KESIF_OUTCOME': return `${model193(p.model)} ${p.side || ''} → ${OUT193[p.outcome] || p.outcome || '?'} ${fmtR193(p.R)}`.trim();
      case 'RUN_CONTROL': return ({ GO_LIVE:'CANLI’ya geç komutu', STOP:'Durdur komutu', GO_TEST:'TEST’e dön komutu', START_TEST:'TEST başlat komutu', RESET_TEST:'TEST sıfırla komutu' }[p.action] || clip(p.action, 40))
        + (finite(p.available) !== null ? ` • kullanılabilir ${finite(p.available).toFixed(2)} $` : '');
      case 'LIVE_LANES': return 'Seçim: ' + [['normal','Normal'],['top3','İlk 3'],['zirve5','ZİRVE-5'],['kesif','KEŞİF']].filter(([k]) => typeof p[k] === 'boolean').map(([k, n]) => n + (p[k] ? ' açık' : ' kapalı')).join(', ') + ('kesif' in p ? '' : ' (KEŞİF ayrı anahtarla)');
      case 'IZ_FIRE': return (Array.isArray(p.fired) ? p.fired : []).slice(0, 4).map(f => `${f.d} ${sym193(f.s)} ${f.side}`).join(' • ');
      case 'GOXEL_EXIT': case 'GOXEL_PRO_EXIT': return `${model193(p.model)} ${p.side || ''} şimdi ${fmtR193(p.curR)} (tepe ${fmtR193(p.peakR)}) • ${clip(p.why, 110)}`;
      case 'KESIF_MATRIX': return `etiket ${({ UP:'yukarı', DOWN:'aşağı', FLAT:'yatay' }[p.label] || p.label || '?')} • ${p.formations ?? '?'} oluşum`;
      case 'ZIRVE5_SCAN': { const t = Array.isArray(p.top) ? p.top : []; return `${t.length} coin, ${t.reduce((a, x) => a + (Number(x.zones) || 0), 0)} bölge, ${t.reduce((a, x) => a + ((x.signals || []).length), 0)} sinyal`; }
      case 'KESIF_ZAYIF_GOLGE': return `${model193(p.model)} ${p.side || ''} • kayıt n${p.record?.n ?? '?'} ort ${fmtR193(p.record?.avgR)}`;
      case 'KESIF_FORECAST': return `${p.answered ?? '?'}/${p.asked ?? '?'} model cevap verdi • ${clip(p.why, 50)}`;
      case 'MOVER_AUDIT': return `${(p.rows || []).length} büyük hareket denetlendi`;
      case 'TOP3_JEV_REVIEW': case 'ZIRVE5_JEV_REVIEW': return p.ok === true ? `JEV ${({ APPROVE_ENTRY:'GİR', REJECT_ENTRY:'GİRME' }[p.decision] || p.decision)}${p.reason ? ' • ' + p.reason : ''}` : `JEV cevapsız (${clip(p.reason, 60)})`;
      case 'TOP3_SIGNAL': return `${p.side || ''} ${p.rule || ''}`.trim();
      case 'TOP3_BLOCKED': case 'ZIRVE5_BLOCKED': return `${p.side || ''} açılmadı: ${p.reason || p.result?.reason || '?'}${p.result?.reasonDetail ? ' (' + p.result.reasonDetail + ')' : ''}`.trim();
      case 'ANLIK_DERS': return (Array.isArray(p.bulgular) ? p.bulgular : []).slice(0, 3).map(b => `${b.tur}: ${b.kosul} ${b.ayirma === 'evet/hayır' ? (b.farkUsd > 0 ? 'evetken' : 'hayırken') : (b.farkUsd > 0 ? 'yüksekken' : 'düşükken')} daha iyi (fark ${Math.abs(Number(b.farkUsd) || 0).toFixed(2)} $/işlem, n${b.dusukN}+${b.yuksekN})`).join(' • ');
      case 'ORDU_LIG': { const o = p.olaylar || [], d = o.filter(x => x.type === 'DUSTU'), g = o.filter(x => x.type === 'GIRDI'); return o.some(x => x.type === 'BASLADI') ? `koltuk ligi başladı • ${(p.koltuklar || []).length} koltuk` : `${d.length} koltuğunu kaybetti • ${g.length} koltuğa oturdu${g[0] ? ' • örn. ' + clip(g[0].id, 60) : ''}`; }
      case 'ORDU_ISE_ALIM': return `işe alınan ${(p.alinan || []).length} • emekli ${(p.emekli || []).length}${(p.alinan || [])[0] ? ' • örn. ' + clip(p.alinan[0].id, 50) : ''}`;
      case 'ORDU_TERFI': case 'ORDU_SOZ': case 'ORDU_DUSTU': return `${clip(p.id, 60)} • ${p.n ?? p.oosN ?? '?'} işlem ${Number(p.netUsd ?? p.oosNetUsd ?? 0).toFixed(2)} $`;
      case 'ANLIK_GERCEK_ACILDI': return `${p.mode || ''} ${p.side || ''} ${clip(p.variant, 60)} • ${p.marginQuote ?? '?'} $ × ${p.leverage ?? '?'}x • ${p.latencyMs ?? '?'} ms`;
      case 'ANLIK_GOLGE_DERS': return `${p.yeni ?? 0} yeni ders • ` + Object.entries(p.kapilar || {}).map(([g, b]) => `${g}: ${b.n} işlem, kazanan %${b.kazananPct}, ${Number(b.netUsd) > 0 ? '+' : ''}${b.netUsd} $`).join(' • ');
      case 'ANLIK_LESSON': return `${p.mode || ''} ${p.side || ''} ${clip(p.variant, 50)} • ${p.why || ''} • ${Number(p.netPnl ?? 0) > 0 ? '+' : ''}${Number(p.netPnl ?? 0).toFixed(2)} $ • ${p.verdict || ''}`;
      case 'ANLIK_GERCEK_KAPANDI': return `${p.mode || ''} ${p.side || ''} ${p.why || ''} • ${p.sec ?? '?'} sn • net ${Number(p.netUsd || 0).toFixed(2)} $`;
      case 'ANLIK_STOP_TASINDI': return `${p.mode || ''} ${p.side || ''} ${p.from ?? '?'} → ${p.to ?? '?'} (${p.phase || ''}, ${p.reason || ''})`;
      case 'ANLIK_JEV_CIKIS': return `${p.mode || ''} ${p.side || ''} JEV ${p.action || ''}${p.pnlUsd != null ? ' • net ' + Number(p.pnlUsd).toFixed(2) + ' $' : ''}`;
      case 'ANLIK_DUAYEN_PLAN': return `${(Array.isArray(p.plans) ? p.plans : []).slice(0, 6).join(' • ') || 'hepsi girme'}${p.none ? ' • girme ' + p.none : ''}${p.ask ? ' • kurula sordu: ' + String(p.ask).replace(/USDT$/, '') : ''}`;
      case 'ANLIK_OTO_CANLI_ACILDI': case 'ANLIK_OTO_CANLI_KAPANDI': return `${p.neden ? p.neden + ' • ' : ''}kapı ${p.gate || '?'} • ${p.kanit?.n ?? '?'} işlem • toplam ${Number(p.kanit?.netUsd || 0).toFixed(2)} $ • son 60 ${Number(p.kanit?.son60Usd || 0).toFixed(2)} $`;
      case 'ANLIK_YURUTUCU_AYAR': return `OTO ön onay ${p.after?.autoLive ? 'VAR' : 'YOK'} • TEST ${p.after?.test ? 'AÇIK' : 'KAPALI'} • CANLI ${p.after?.live ? 'AÇIK' : 'KAPALI'} • kapı ${p.after?.gate || '?'} • ${p.after?.marginQuote ?? '?'} $ × ${p.after?.leverage ?? '?'}x • en çok ${p.after?.maxPositions ?? '?'}`;
      case 'ANLIK_JEV_IZIN': return `${p.by || 'JEV'}: ${(Array.isArray(p.allowed) ? p.allowed : []).join(' • ') || 'hepsi YOK'}`;
      case 'SPARTACUS_ACILDI': return `${p.mode || ''} ${p.side || ''} ${p.setup || ''} • ${p.marginQuote ?? '?'} $ × ${p.leverage ?? '?'}x • ${p.fillType || ''} • kayma ${p.slippageBps ?? '?'} bps`;
      case 'SPARTACUS_KAPANDI': return `${p.mode || ''} ${p.side || ''} ${p.setup || ''} • ${p.why || ''} • ${p.sec ?? '?'} sn • net ${Number(p.netUsd || 0).toFixed(2)} $ (${fmtR193(p.rMultiple)})`;
      case 'SPARTACUS_STOP_TASINDI': return `${p.mode || ''} ${p.side || ''} ${p.from ?? '?'} → ${p.to ?? '?'} (${p.phase || ''}, ${p.reason || ''})`;
      case 'SPARTACUS_KISMI_KAR': return `${p.mode || ''} ${p.side || ''} kısmi %${Math.round((Number(p.fraction) || 0) * 100)} • +${Number(p.realizedNet || 0).toFixed(2)} $`;
      case 'SPARTACUS_STOP_IPTAL': return `${p.mode || ''} ${p.side || ''} ${p.reason || 'koruyucu stop emri kurulamadı'}`;
      case 'SPARTACUS_AYAR': return `TEST ${p.after?.test ? 'AÇIK' : 'KAPALI'} • CANLI ${p.after?.live ? 'AÇIK' : 'KAPALI'} • LONG ${p.after?.longEnabled ? 'AÇIK' : 'KAPALI'} • SHORT ${p.after?.shortEnabled ? 'AÇIK' : 'KAPALI'} • ${p.after?.marginQuote ?? '?'} $ × ${p.after?.leverage ?? '?'}x`;
      case 'TOP3_LESSONS_REPAIRED': return `${p.repaired ?? '?'} ders onarıldı (${clip(p.reason, 40)})`;
      default: return '';
    }
  } catch { return ''; }
}
function summarizeJournal(items) {
  const events = [];
  const plans = [];
  let lastJev = null;
  let lastRisk = null;
  for (const it of Array.isArray(items) ? items : []) {
    const p = it.payload || {};
    const base = { ts: Number(it.ts) || null, kind: it.kind, symbol: it.symbol || null, source: 'journal' };
    if ((it.kind === 'PLAN' || it.kind === 'PLAN_FAST')) {
      const plan = p.plan || {};
      const jd = p.jevFinal || plan.jevDecision || null;
      const row = {
        ...base,
        desk: 'brain',
        status: String(plan.status || ''),
        previousStatus: plan.previousStatus || null,
        side: plan.side || null,
        originTF: plan.originTF || null,
        ownerTF: plan.ownerTF || null,
        lane:(plan.tradeLane&&typeof plan.tradeLane==='object'?plan.tradeLane.name:plan.tradeLane)||plan.lane||null,
        setupFamily:plan.setupFamily||jd?.setupFamily||null,
        entryTiming:plan.entryTiming||jd?.entryTiming||null,
        waitReason:plan.waitReason||jd?.waitReason||null,
        releaseContract:p.releaseContract||plan.releaseContract||null,
        confidence: finite(plan.confidence),
        waitFor: clip(plan.waitFor, 200),
        fakeWait: String(plan.status || '').toUpperCase() === 'WATCH' && waitIsFake(plan.waitFor),
        reason: plan.reason || null,
        supportTFs: plan.supportTFs || [],
        vetoTFs: plan.vetoTFs || [],
        visionAttached: finite(p.vision?.attached),
        trigger: plan.triggerSpec ? { valid: plan.triggerSpec.valid === true, tf: plan.triggerSpec.tf || null, id: plan.triggerSpec.triggerLevelId || null, price: finite(plan.triggerSpec.triggerPrice), autoSelected: plan.triggerSpec.autoSelected === true } : null,
        claudeDt: plan.claudeDeterministicTrigger ? { wouldQualify: plan.claudeDeterministicTrigger.wouldQualify === true, applied: plan.claudeDeterministicTrigger.applied === true, tf: plan.claudeDeterministicTrigger.tf || null, lane: plan.claudeDeterministicTrigger.laneName || null } : null,
        claudeRevalidated: plan.claudeTriggerRevalidation ? plan.claudeTriggerRevalidation.ok === true : null,
        riskReasons: (p.riskGate?.reasons || []).slice(0, 8),
        jev: jd ? { called: jd.called === true, action:jd.action||null, entryTiming:jd.entryTiming||null, waitReason:jd.waitReason||null, veto: jd.veto === true, reasons: (jd.vetoReasons || []).slice(0, 8), reason: jd.reason || null, probabilities: jd.probabilities || null, timeframeConflicts: jd.timeframeConflicts || null, costUsd: finite(jd.costUsd), roleWeightedVeto: jd.claudeRoleWeighted ? jd.claudeRoleWeighted.veto === true : null } : null
      };
      plans.push(row);
      if (row.jev && row.jev.called && !lastJev) lastJev = { ...row.jev, symbol: row.symbol, ts: row.ts, side: row.side };
      // PLAN riskGate is pre-JEV/advisory context. Hard Safety masasını yalnız JEV_FINAL_AUTHORITY / live execution doldurur.
      events.push({ ...base, desk: 'brain', title: `${row.symbol || '?'} ${row.side || ''} → ${row.status || '?'}`, detail: row.fakeWait ? 'Bekleme koşulu sahte (NONE...)' : clip(row.waitFor || row.reason || '', 160) });
    } else if (it.kind === 'JEV_SHADOW') {
      const dsn = p.decision || {};
      if (dsn.called && !lastJev) lastJev = { called: true, veto: dsn.veto === true, reasons: (dsn.vetoReasons || []).slice(0, 8), probabilities: dsn.probabilities || null, timeframeConflicts: dsn.timeframeConflicts || null, symbol: it.symbol, ts: base.ts, side: p.side || null, shadow: true, roleWeightedVeto: dsn.claudeRoleWeighted ? dsn.claudeRoleWeighted.veto === true : null };
      events.push({ ...base, desk: 'jev', title: `Jev gölge (WATCH) ${it.symbol || ''}: ${dsn.veto ? 'veto ederdi' : 'geçirirdi'}${dsn.claudeRoleWeighted ? ' • RW ' + (dsn.claudeRoleWeighted.veto ? 'veto' : 'geçer') : ''}`, detail: clip((dsn.vetoReasons || []).join(', '), 160) });
    } else if (it.kind === 'SHADOW_TRIGGER') {
      events.push({ ...base, desk: 'workers', title: `Gölge tetik ${it.symbol || ''} ${p.side || ''} • ${p.triggerTF || ''} ${p.triggerLevelId || ''}`, detail: `giriş ${finite(p.entryPrice) ?? '?'} • seviye ${finite(p.triggerPrice) ?? '?'}` });
    } else if (it.kind === 'SHADOW_OUTCOME_15M' || it.kind === 'SHADOW_OUTCOME_60M') {
      events.push({ ...base, desk: 'learning', title: `Gölge sonuç ${it.kind.endsWith('15M') ? '15 dk' : '60 dk'} ${it.symbol || ''}: ${finite(p.outcomePct) ?? '?'}%`, detail: `${p.side || ''} ${p.triggerTF || ''} ${p.triggerLevelId || ''}` });
    } else if (it.kind === 'CLAUDE_V109_DT') {
      events.push({ ...base, desk: 'brain', title: `Kod-tetik ${it.symbol || ''} ${p.side || ''}: ${p.applied ? 'QUALIFIED yaptı' : 'QUALIFIED olurdu (gölge)'}`, detail: `${p.tf || ''} kapanış kırılımı • seviye ${finite(p.level) ?? '?'}` });
    } else if (it.kind === 'CLAUDE_V111_REVALIDATION') {
      // CLAUDE_V111: worker sayısal tetiği → saklanan 9TF planı Vision'sız yeniden doğrulandı mı?
      events.push({ ...base, desk: p.ok ? 'jev' : 'workers', title: `Tetik yeniden doğrulama ${it.symbol || ''} ${p.side || ''}: ${p.ok ? (p.applied ? 'QUALIFIED → Jev' : 'geçerdi (gölge)') : 'geçmedi'}`, detail: clip(p.ok ? `${p.triggerTF || ''} tetik ${finite(p.triggerPrice) ?? '?'} • ${p.info?.laneName || ''}` : (p.reasons || []).join(', '), 160) });
    } else if (it.kind === 'JEV_FINAL_AUTHORITY') {
      const ok=String(p.stage||'')==='HARD_SAFETY_READY'||String(p.stage||'')==='ORDER_PLACED';
      const detail=(p.reasons||[]).length ? (p.reasons||[]).join(', ') : ((p.softWarnings||[]).length ? 'soft uyarı: '+(p.softWarnings||[]).join(', ') : 'JEV onayı sonrası yalnız zorunlu güvenlik');
      events.push({ ...base, desk: ok?'exec':'risk', title:`JEV son karar ${it.symbol||''}: ${p.stage||'?'}`, detail:clip(detail,180) });
      if(!ok && (p.reasons||[]).length && !lastRisk) lastRisk={symbol:it.symbol,ts:base.ts,reasons:(p.reasons||[]).slice(0,8)};
    } else if (it.kind === 'CLAUDE_V112_FAST_LANE_SIGNAL') {
      events.push({ ...base, desk: 'workers', title: `Hızlı scalp ${it.symbol || ''} ${p.side || ''}: ${p.tf || ''} kırılım ${p.applied ? '→ JEV' : '(gölge kayıt)'}`, detail: clip(`seviye ${finite(p.level) ?? '?'} • canlı ${finite(p.livePrice) ?? '?'} • ${(p.momentum || []).join(',')}`, 160) });
    } else if (it.kind === 'VISION_BENCHMARK') {
      const sm = p.summary || {};
      events.push({ ...base, desk: 'vision', title: `Vision doğruluk testi: %${finite(sm.accuracyPct) ?? '?'} (${sm.matched ?? '?'}/${sm.cases ?? '?'})`, detail: clip(Object.entries(sm.byLabel || {}).map(([k, v]) => `${k} %${v.accuracyPct}`).join(' • '), 160) });
    } else if (it.kind === 'POSITION_CLOSED') {
      const net = finite(p.netPnl), r = finite(p.rMultiple);
      events.push({ ...base, desk: 'learning', title: `İşlem kapandı ${it.symbol || ''} ${p.side || ''}: ${net === null ? '?' : (net >= 0 ? '+' : '') + net.toFixed(2)} USDT${r === null ? '' : ' • ' + r.toFixed(2) + 'R'}`, detail: clip(`${p.exitType || ''} • ${p.holdMinutes ?? '?'} dk • ${p.entryContext?.why || ''}`, 180) });
    } else if (it.kind === 'CLAUDE_V112_POSITION_REST') {
      events.push({ ...base, desk: 'positions', title: p.stage === 'START' ? `Pozisyonlar dolu (${p.openPositions}/${p.maxOpenPositions}) — ajanlar dinleniyor` : `Yer açıldı (${p.openPositions}/${p.maxOpenPositions}) — ajanlar devam`, detail: '' });
    } else if (it.kind === 'CLAUDE_V111_RUNNER') {
      events.push({ ...base, desk: 'positions', title: `İz süren pozisyon ${it.symbol || ''}: ${p.kind || ''}${p.to != null ? ' → stop ' + p.to : (p.target != null ? ' → ' + p.target : '')}`, detail: clip(`${p.mode || ''} • faz ${p.phase || ''}${p.trailTf ? ' • iz TF ' + p.trailTf : ''}${p.reason ? ' • ' + p.reason : ''}`, 160) });
    } else if (it.kind === 'PLAN_WORKER_REVIEW') {
      events.push({ ...base, desk: 'workers', title: `Worker ${p.symbol || it.symbol || ''}: ${p.state || '?'}`, detail: clip(p.reason || '', 160), state: p.state || null, workerSource: p.source || null });
    } else if (it.kind === 'PLAN_COMMITTEE_FALLBACK') {
      events.push({ ...base, desk: 'vision', title: `${it.symbol || ''} görsel komite yanıt vermedi`, detail: clip(p.detail || p.reason || '', 160) });
    } else if (it.kind === 'PLAN_REJECT') {
      events.push({ ...base, desk: 'brain', title: `${it.symbol || ''} plan reddedildi`, detail: clip(p.reason || '', 160) });
    } else if (it.kind === 'LEADER_LIFECYCLE') {
      events.push({ ...base, desk: 'brain', title: `${it.symbol || ''} takip: ${p.previousState || '—'} → ${p.state || '?'}`, detail: clip(p.detail || '', 140) });
    } else if (it.kind === 'LEADER_AUTO_ATTEMPT' || it.kind === 'LIVE_EXECUTION') {
      const r = p.result || {};
      events.push({ ...base, desk: 'exec', title: `${it.symbol || ''} yürütme: ${r.orderPlaced ? 'EMİR GÖNDERİLDİ' : (r.execution || 'emir yok')}`, detail: clip((r.reasons || []).join(', '), 160), orderPlaced: r.orderPlaced === true });
    } else if (it.kind === 'POSITION_REVIEW') {
      events.push({ ...base, desk: 'positions', title: `${it.symbol || ''} pozisyon: ${p.actionTr || p.action || ''}`, detail: clip(p.reasonTr || '', 160) });
    } else if (it.kind === 'POSITION_CLOSED') {
      events.push({ ...base, desk: 'positions', title: `${it.symbol || ''} pozisyon kapandı`, detail: `PnL ${finite(p.realizedPnl) ?? '?'} USDT` });
    } else if (it.kind === 'R2542_OFFICE_EVENT') {
      // CLAUDE_R2544_4_EVENT_FEED: 30 sn'lik TICK_RESULT telemetrisi akışı boğuyordu (2 saatte 289 satır, içeriksiz).
      // Emir yoksa akışa yazılmaz; diğer ofis olayları türü + nedeniyle okunur hale gelir.
      if (p.kind === 'TICK_RESULT' && p.orderPlaced !== true) continue;
      const rs = (p.reasons || p.blockedReasons || []).slice(0, 4).join(', ');
      events.push({ ...base, desk: 'brain', title: `Ofis olayı ${it.symbol || p.symbol || ''}: ${p.kind || p.stage || p.event || '?'}`, detail: clip(rs || p.execution || p.stage || '', 160) });
    } else if (it.kind === 'JEV_POSITION_EXECUTION') {
      const r = p.result || {};
      events.push({ ...base, desk: 'positions', title: `JEV pozisyon emri ${it.symbol || ''}: ${p.action || '?'}${p.fraction && p.fraction < 1 ? ' %' + Math.round(p.fraction * 100) : ''}`, detail: clip(`${r.orderPlaced ? 'gönderildi' : 'gönderilmedi'} • kalan ${r.remainingQty ?? '?'}`, 160) });
    } else if (it.kind === 'JEV_PARTIAL_DEFERRED') {
      const c = p.contract || {};
      events.push({ ...base, desk: 'positions', title: `JEV kısmi kâr ertelendi ${it.symbol || ''}`, detail: clip(`${c.reason || ''} • ilerleme ${c.progressR ?? '?'}R • alınan ${c.reviewPartialsTaken ?? 0}/${c.maxReviewPartials ?? '?'}`, 160) });
    } else if (it.kind === 'CLAUDE_R2544_PREMOVE_ATTENTION') {
      events.push({ ...base, desk: 'workers', title: `Ön-hareket radarı ${it.symbol || ''}: ${p.state || '?'} ${p.direction || ''}`, detail: clip(`${p.frame || ''} • ${(p.reasons || []).join(', ')}`, 160) });
    } else if (it.kind === 'JEV_LESSON') {
      events.push({ ...base, desk: 'learning', title: `JEV gölge dersi ${it.symbol || ''}: ${p.lessonFocus || ''}`, detail: clip(`${p.setupFamily || ''} • ${finite(p.rMultiple) === null ? '' : Number(p.rMultiple).toFixed(2) + 'R'} • ${p.lessonAction || ''}`, 160) });
    } else {
      events.push({ ...base, desk: 'brain', title: `${it.kind} ${it.symbol || ''}`, detail: eventDetail(it.kind, p),
        ...(it.kind === 'KESIF_OUTCOME' ? { outcome: p.outcome || null, R: finite(p.R) } : {}) }); // R2544.193
    }
  }
  return { events, plans, lastJev, lastRisk };
}

function derive(snap) {
  const st = snap.status?.data || {};
  const la = st.leaderAuto || {};
  const entryLanes = st.tradingMode?.run?.lanes || {};
  const normalEntryActive = la.enabled===true && st.armed===true && (!entryLanes.normal || (entryLanes.normal.selected===true && entryLanes.normal.active===true));
  const h = la.health || {};
  const pf = snap.positions?.data?.performance?.funnel;
  const execution = pf?.execution || { chains: [], reasonCounts: pf?.blockedReasons || {}, lastBlock: null };
  const rows = la.analysisLifecycle?.rows || [];
  const deep = Number(h.deepAnalyses || 0);
  const unique = Number(h.uniqueAnalyzedSymbols || 0);
  const wr = Number(h.workerReviews || 0);
  const wref = Number(h.workerRefreshes || 0);
  const vu = Number(h.visionUnavailable || 0);
  const approved = Number(h.claudeV111?.finalAuthorityApproved ?? h.qualified ?? 0);
  const intentBuilt = Number(h.claudeV111?.finalAuthorityIntentBuilt ?? h.intentBuilt ?? 0);
  const hardSafetyReady = Number(h.claudeV111?.finalAuthorityHardSafetyReady ?? h.safetyReady ?? h.intentReady ?? 0);
  const sovereign = st.jevSovereign?.enabled === true || snap.health?.data?.jevSovereign?.enabled === true;
  const pass1 = Number(h.sovereignPass1Calls || 0);
  const finalCalls = Number(h.sovereignFinalCalls || 0);
  const evidenceRequests = Number(h.sovereignEvidenceRequests || 0);
  // Operational budget truth wins over historical failure counters (including after UTC rollover).
  const budget = snap.jevBudget?.ok === true ? snap.jevBudget.data : st.jev?.budget;
  const budgetBlocked = budget?.budgetCallBlocked === true || budget?.canReserveNextCall === false;
  const backupWired = st.jev?.decisionFailover?.wired === true || snap.jevBudget?.data?.decisionFailover?.wired === true;
  const providerError = st.jev?.provider?.lastError || null;
  const providerAccessBlocked = [401,403].includes(Number(providerError?.httpStatus));
  const blockers = [];
  const add = (level, code, title, detail) => blockers.push({ level, code, title, detail });
  const activeBlocker = execution.lastBlock || la.activeBlocker;
  if (activeBlocker) {
    const rawReasons = activeBlocker.reasons ?? activeBlocker.reason;
    const reasons = (Array.isArray(rawReasons) ? rawReasons : [rawReasons]).filter(Boolean).map(String);
    add('serious', 'EXECUTION_HARD_BLOCK', 'Son yürütme güvenlik engeli',
      [activeBlocker.symbol, ...reasons, activeBlocker.at || activeBlocker.ts || null].filter(Boolean).join(' • ') || 'Neden bildirilmedi');
  }

  if (!snap.status?.ok) add('critical', 'BRAIN_UNREACHABLE', 'Brain Hub yanıt vermiyor', snap.status?.error || ('HTTP ' + (snap.status?.status || 0)));
  if (snap.setup?.edition === 'CLIENT' && snap.setup?.canOpenNewTrades !== true) {
    add('critical', 'CLIENT_LICENSE_BLOCK', 'Üyelik / Yasal Onay Gerekli (/kurulum)', `${snap.setup.blockReason || 'Lisans bekleniyor'} • Cihaz: ${snap.setup.hwid || '?'}`);
  }
  if (st && snap.status?.ok) {
    if (la.enabled !== true) add('info', 'AUTO_DISABLED', 'Normal sistem / OTO kapalı', 'Normal giriş hattı kapalıdır; İlk 3, ZİRVE-5 ve KEŞİF-SÖZ kendi seçim ve kapılarıyla ayrı çalışır.');
    if (st.armed !== true) add('critical', 'LIVE_DISARMED', 'LIVE kapalı (analiz modu)', 'Plan QUALIFIED olsa bile emir gönderilmez. PC yeniden başlarsa LIVE otomatik kapanır.');
    if (budgetBlocked) add(backupWired?'warning':'serious', 'JEV_DAILY_BUDGET_EXHAUSTED', backupWired?'JEV bütçe sınırında • kurul yedeği bağlı':'JEV günlük çağrı bütçesi tükendi - UTC reset bekleniyor',
      `Kalan ${Number(budget.remainingUsd).toFixed(6)} USD • çağrı rezervi ${Number(budget.reservePerCallUsd).toFixed(6)} USD • günlük sınır ${budget.dailyCapUsd} USD • sıfırlanma ${budget.nextResetAt || 'bilinmiyor'}. Tarama devam eder; yeni JEV ağ çağrısı yapılmaz.${backupWired?' Normal/Vur-kaç kararında kurul çoğunluğu gerekir; yedek bağlı olması tek başına giriş yetkisi değildir.':''}`);
    if (providerAccessBlocked) add(normalEntryActive?'critical':'warning','JEV_PROVIDER_ACCESS',`Son kayıt: JEV sağlayıcı erişimi reddedildi (HTTP ${providerError.httpStatus})`,
      `${normalEntryActive?'Normal giriş hattı açık.':'Normal giriş hattı kapalı; bu son hata kaydı diğer hatlara otomatik atanmaz.'} ${providerError.category || 'AUTH'}${providerError.code?' • '+providerError.code:''}${providerError.message?' • '+providerError.message:''}. Bu stratejik BEKLE veya yürütme engeli değildir; JEV PASS-1/PASS-2 ağ hattı yetkilendirilemediği için yeni karar oluşmaz.`);
    // R42: live 05.10 13:38-14:05 every JEV call failed with HTTP 402 (OpenRouter credits) but Office only showed JEV_HTTP_ERROR.
    if (Number(providerError?.httpStatus) === 402) add(backupWired?'warning':'critical', 'JEV_PROVIDER_CREDITS', backupWired?'JEV kredisi yok • kurul yedeği bağlı':'OpenRouter kredisi yetersiz (HTTP 402)',
      `${providerError.message || 'Insufficient credits'}${providerError.at ? ' • ' + providerError.at : ''}. ${backupWired?'Normal/Vur-kaç için kurul yedeği karar verebilir; geçerli çoğunluk yoksa yeni giriş açılmaz.':'Kredi eklenene kadar JEV PASS-1/PASS-2/pozisyon kararları oluşmaz; bu stratejik BEKLE değildir.'}`);
    const fv = String(snap.health?.data?.featureVersion || st.featureVersion || '');
    const v109 = /9\.5\.(109-CLAUDE|11\d)/.test(fv); // CLAUDE_V112: 9.5.110+ (9.5.112-CLAUDE dahil)
    const cv = h.claudeV109 || {};
    if (!v109) add('warning', 'VERSION_OLD', `PC sürümü ${fv || '?'}`, "v9.5.109-CLAUDE yüklenmemiş: sahte WAIT, worker döngüsü ve boş tetik adayı düzeltmeleri PC'de yok.");
    if (!sovereign && deep >= 3 && Number(h.preJevQualified || 0) === 0) add('serious', 'NO_QUALIFIED', 'Görsel analiz hiç işlem adayı üretmedi', v109
      ? `${deep} derin analizde 0 QUALIFIED. Kod-tetik ${cv.dtWouldQualify ?? 0} planda "QUALIFIED olurdu" dedi (gölge).`
      : `${deep} derin analizde 0 QUALIFIED. Prompt her TF için WAIT/FORMING yazdırdığı için model WATCH'ta kalıyor.`);
    if (v109) {
      const hrs = finite(h.shadowEvidenceHours) ?? 0;
      add(h.shadowReady24h ? 'ok' : 'info', 'SHADOW', h.shadowReady24h ? 'Gölge kanıt 24 saati doldu' : `Gölge ölçüm sürüyor (${hrs.toFixed(1)}/24 sa)`,
        `Sayısal tetikli plan ${h.shadowPlans ?? 0} • gölge tetik ${h.shadowTriggers ?? 0} • 15 dk ort ${finite(h.shadowAvg15mPct) ?? '—'}% • 60 dk ort ${finite(h.shadowAvg60mPct) ?? '—'}%`);
      if (Number(cv.chaseBlocked || 0) > 0) add('info', 'CHASE', 'Kovalama ölçümü (JEV sonrası veto değil)', `${cv.chaseBlocked} eski/ölçüm olayı var. v111 JEV_FINAL_AUTHORITY modunda JEV onayından sonra stratejik veto olarak uygulanmaz.`);
    }
    if (!sovereign && wr >= 10 && wref / Math.max(1, wr) >= 0.8) add('serious', 'WORKER_LOOP', 'Plan worker döngüsü', `${wr} incelemenin ${wref}'i "9TF yenile" (%${Math.round(100 * wref / wr)}). Aynı coinler tekrar tekrar analiz ediliyor.`);
    const coverage=h.coverage;
    // R42: while all position slots are full, new-entry analysis rests by design; a stale attention queue is expected then.
    const restActive=h.claudeV112?.positionRest?.active===true;
    if(deep>=6&&coverage&&coverage.staleCount>=2&&coverage.oldestStaleMs>=10*60000)
      add(restActive?'info':'warning','COVERAGE',restActive?'İnceleme sırası bekliyor (pozisyonlar dolu)':'İnceleme sırası gecikiyor',`${coverage.targetCount} dikkat adayının ${coverage.staleCount} tanesi yeniden inceleme bekliyor; en eski ${Math.floor(coverage.oldestStaleMs/60000)} dk. Borsa evreni ile dikkat listesi farklıdır.`);
    else if(deep>=6&&unique/Math.max(1,deep)<0.5)
      add('info','REANALYSIS','Yeniden inceleme',`${deep} analiz / ${unique} farklı coin. Tekrar analiz tek başına kapsam daralması veya işlem engeli değildir.`);
    if (deep >= 3 && vu / Math.max(1, deep) >= 0.25) add('serious', 'VISION_DOWN', 'Görsel analiz sık düşüyor', `${vu}/${deep} analizde görsel komite yanıt vermedi.`);
    const fake = rows.filter(r => (String(r.state || '').toUpperCase() === 'WATCH' || String(r.planStatus || '').toUpperCase() === 'WATCH') && r.waitFor !== undefined && waitIsFake(r.waitFor));
    if (fake.length) add('warning', 'FAKE_WAIT', 'Sahte bekleme koşulu', `${fake.length} takipte bekleme metni "NONE ..." ile başlıyor; somut tetik yok.`);
    // CLAUDE_V113: Binance pozisyon defteri okunamıyorsa (anahtar/ağ) Office pozisyon ve sonuç göremez.
    const pos = snap.positions?.data || null;
    if (snap.positions && snap.positions.ok !== true && !snap.positions.disabled) add('warning', 'LEDGER_DOWN', 'Pozisyon defteri okunamıyor', 'Brain Hub /live/positions yanıt vermedi; açık pozisyon ve işlem sonuçları görünmez.');
    else if (pos && pos.ledgerOk === false) add('warning', 'LEDGER_DOWN', 'Binance pozisyonları okunamıyor', String(pos.ledgerError || 'bilinmiyor'));
    // CLAUDE_V112_POSITION_SLOTS_REST: pozisyonlar doluysa ajanlar bilinçli olarak dinlenir.
    const pr = h.claudeV112?.positionRest || null;
    if (pr?.active) add('ok', 'POSITION_REST', `Pozisyonlar dolu (${pr.openPositions}/${pr.maxOpenPositions}) — ajanlar dinleniyor`, `Yeni giriş analizi (Vision, hızlı hat/Jev, plan worker) ${pr.since ? new Date(pr.since).toLocaleTimeString('tr-TR') + "'den beri " : ''}durdu; Binance'e yeni emir gitmez. Açık pozisyonlar runner ve pozisyon yöneticisiyle yönetiliyor; yer açılınca kendiliğinden devam eder.`);
    // R42: live 05.10 every review of the open position ended without a JEV call while Office only said
    // "agents resting". An open position whose recent reviews never reached JEV is a visible blocker.
    const pm = st.positionManager || {};
    const openCount = Number(pm.ledger?.openCount ?? pos?.openCount ?? 0);
    const reviews = (Array.isArray(pm.history) ? pm.history : []).filter(r => r && r.jev && typeof r.jev === 'object');
    if (openCount > 0 && reviews.length >= 3 && reviews.every(r => r.jev.called !== true)) {
      const why = [...new Set(reviews.map(r => r.jev.reason).filter(Boolean))].join(', ') || 'neden kaydedilmedi';
      add('serious', 'JEV_POSITION_JUDGE_UNREACHED', `JEV pozisyon hakemine ulaşılamıyor (son ${reviews.length} inceleme)`,
        `${[reviews[0].symbol, reviews[0].side].filter(Boolean).join(' ')} • neden: ${why}. Pozisyon yalnız borsadaki stop/TP ve guard ile korunuyor; TUT • VERİYİ YENİDEN KONTROL ET bir JEV kararı değildir.`);
    }
    // CLAUDE_V112: LIVE kapalıyken Jev onayı hard safety'ye hiç gitmez; bu uyarı yalnız LIVE açıkken anlamlı.
    if (normalEntryActive && !pr?.active && approved > 0 && intentBuilt === 0) add('warning', 'NO_INTENT', 'JEV onayı var, emir niyeti oluşmadı', 'JEV final kararından sonra intent üretimi hard-block nedenleriyle kesiliyor olabilir. leaderAuto.activeBlocker ve JEV_FINAL_AUTHORITY HARD_BLOCK nedenleri gösterilmelidir.');
    if (intentBuilt > 0 && hardSafetyReady === 0) add('warning', 'NO_SAFETY', 'Emir niyeti var, zorunlu güvenlik geçmedi', 'Stop/likidasyon geometrisi, bakiye/pozisyon limitleri, Binance filtreleri, taze fiyat, kill-switch, lease/lineage veya execution claim engeli olabilir.');
    if (hardSafetyReady > 0 && Number(h.ordersPlaced || 0) === 0) add('warning', 'NO_ORDER', 'Zorunlu güvenlik geçti, emir yok', 'Yürütme katmanı (LIVE yürütme yetkisi, Binance kural doğrulaması veya ağ) engelliyor olabilir.');
    if (normalEntryActive && sovereign && !budgetBlocked && deep >= 1 && pass1 === 0) add('serious','JEV_PASS1_MISSING','Radar/analiz JEV PASS-1’e ulaşmıyor',`${deep} değerlendirme var ama PASS-1 çağrısı yok. Scanner yalnız ATTENTION_ONLY olmalı ve stratejik kapı JEV’den önce çalışmamalı.`);
    if (normalEntryActive && sovereign && !budgetBlocked && !providerAccessBlocked && pass1 >= 2 && finalCalls === 0) add('warning','JEV_FINAL_MISSING','JEV kanıt istedi ama final karar oluşmadı',`PASS-1 ${pass1} • kanıt isteği ${evidenceRequests} • PASS-2/son karar 0. Kanıt ajanı veya JEV son karar çağrısı kontrol edilmeli.`);

    if (!sovereign && Number(h.jevCalled || 0) >= 3 && Number(h.jevVetoed || 0) / Math.max(1, Number(h.jevCalled)) >= 0.7) add('warning', 'JEV_VETO', 'Jev çoğu planı veto ediyor', `${h.jevVetoed}/${h.jevCalled} veto.`);
    if (!sovereign && Number(h.jevShadowCalled || 0) > 0 && Number(h.jevCalled || 0) === 0) add('info','JEV_SHADOW_ONLY','Jev WATCH planlarını gölgede inceliyor',`${h.jevShadowCalled} gölge inceleme var; bağlayıcı Jev yalnız QUALIFIED plan geldikten sonra devreye girer.`);
    if (!sovereign && Number(h.laneScalpPlans || 0) > 0) add(Number(h.laneScalpReady||0)>0?'ok':'info','SCALP_LANE',`Scalp momentum hattı ${Number(h.laneScalpReady||0)>0?'hazır aday taşıyor':'izliyor'}`,`${h.laneScalpPlans||0} scalp planı • hazır ${h.laneScalpReady||0}. Tek 1m/3m/5m final karar vermez; en az iki alt TF + 15m karşı-veto kontrolü gerekir.`);
    if (!sovereign && Number(h.laneMain15Plans || 0) > 0) add('info','MAIN_15M_LANE','15m ana işlem hattı aktif',`${h.laneMain15Plans||0} plan • 15m hazır ${h.laneMain15Ready||0}. 30m+ yapı/likidite/formasyon bağlamıdır.`);
    if (finite(h.avgAnalysisMs) !== null && h.avgAnalysisMs > 240000) add('warning', 'SLOW', 'Derin analiz yavaş', `Ortalama ${(h.avgAnalysisMs / 1000).toFixed(0)} sn; 1m/3m/5m kurulumları için geç.`);
    if (Number(h.skippedBusy || 0) > 60) add('info', 'BUSY', 'Turların çoğu atlanıyor', `${h.skippedBusy} tur analiz/pipeline yoğunluğu nedeniyle atlandı. GPU ana karar hattında zorunlu değildir; skippedPipelineBusy/skippedExecutorBusy ayrı izlenmelidir.`);
  }
  const funnel = sovereign ? [
    { key: 'universe', label: 'Binance evreni', value: finite(h.latestLightweightUniverseCount) ?? finite(h.latestUniverseCount) },
    { key: 'target', label: 'Radar hedef evreni', value: finite(la.diagnostics?.universeCount) },
    { key: 'shortlist', label: 'Radar dikkat listesi', value: finite(h.latestShortlistCount) },
    { key: 'deep', label: 'JEV değerlendirme', value: deep },
    { key: 'pass1', label: 'JEV PASS-1 • kanıt seçimi', value: pass1 },
    { key: 'evidence', label: 'JEV kanıt istekleri', value: evidenceRequests },
    { key: 'final', label: 'JEV PASS-2 • SON KARAR', value: finalCalls },
    { key: 'action', label: 'ALIŞ + SATIŞ son karar', value: Number(h.sovereignLong||0)+Number(h.sovereignShort||0) },
    { key: 'wait', label: 'JEV BEKLE', value: Number(h.sovereignWait||0) },
    { key: 'approved', label: 'JEV MARKET_NOW onayı', value: approved },
    { key: 'intentBuilt', label: 'Emir niyeti oluştu', value: intentBuilt },
    { key: 'hardBlocked', label: 'Yürütme güvenlik engeli', value: finite(pf?.hardBlocked) ?? 0 },
    { key: 'safety', label: 'Zorunlu güvenlik geçti', value: hardSafetyReady },
    { key: 'orders', label: 'Açılan emir', value: finite(h.ordersPlaced) ?? 0 }
  ] : [
    { key: 'universe', label: 'Binance evreni', value: finite(h.latestLightweightUniverseCount) ?? finite(h.latestUniverseCount) },
    { key: 'target', label: 'Hedef evren', value: finite(la.diagnostics?.universeCount) },
    { key: 'shortlist', label: 'Derin kısa liste', value: finite(h.latestShortlistCount) },
    { key: 'eligible', label: 'Ön filtre uygun', value: finite(h.latestEligibleCount) },
    { key: 'deep', label: 'Derin 9TF analiz', value: deep },
    { key: 'preJev', label: 'İŞLEM ADAYI (JEV öncesi)', value: finite(h.preJevQualified) ?? 0 },
    { key: 'jev', label: 'Jev çağrısı', value: finite(h.jevCalled) ?? 0 },
    { key: 'qualified', label: 'JEV ONAYI • son stratejik karar', value: finite(h.qualified) ?? 0 },
    { key: 'intent', label: 'Zorunlu güvenlik geçti', value: hardSafetyReady },
    { key: 'orders', label: 'Açılan emir', value: finite(h.ordersPlaced) ?? 0 }
  ];
  // Keep /live/status intact. Durable decision events reconcile the funnel only;
  // they must never replace scanner health or fabricate historical runtime calls.
  if (sovereign && pf) {
    const counts = { deep: pf.analyses, pass1: pf.pass1, final: pf.pass2,
      action: Number(pf.long || 0) + Number(pf.short || 0), wait: pf.wait,
      approved:pf.approved, intentBuilt:pf.intentBuilt, hardBlocked:pf.hardBlocked, safety:pf.safetyPassed, orders: pf.orders };
    for (const item of funnel) if (counts[item.key] != null) item.value = counts[item.key];
  }
  // One durable source for decision displays; raw scanner health stays intact.
  const decisionHealth = sovereign && pf ? {
    sovereignPass1Calls:Number(pf.pass1||0),sovereignFinalCalls:Number(pf.pass2||0),
    sovereignLong:Number(pf.long||0),sovereignShort:Number(pf.short||0),sovereignWait:Number(pf.wait||0),
    ordersPlaced:Number(pf.orders||0),qualified:Number(pf.approved||0),intentBuilt:Number(pf.intentBuilt||0),safetyReady:Number(pf.safetyPassed||0),intentReady:Number(pf.safetyPassed||0),
    claudeV111:{...h.claudeV111,finalAuthorityApproved:Number(pf.approved||0),finalAuthorityIntentBuilt:Number(pf.intentBuilt||0),finalAuthorityHardSafetyReady:Number(pf.safetyPassed||0)},
    decisionAnalyses:Number(pf.analyses||0),decisionUniqueCoins:Number(pf.uniqueCoverage||0)
  } : {};
  const vp = snap.visionProgress?.data || st.visionProgress || {};
  const stage = String(vp.stage || 'IDLE');
  const desks = {
    scanner: { busy: Number(h.scanRuns || 0) > 0, text: `Tarama ${h.scanRuns ?? 0} • tur sonucu ${h.tickResults ?? 0} • analiz ${deep} / ${unique} coin` },
    vision: { busy: !/^(IDLE|DETAIL_RUN_COMPLETE|PIXEL_RUN_COMPLETE|DETAIL_RUN_ERROR|PIXEL_RUN_ERROR)$/.test(stage), stage, text: stage },
    workers: { busy: la.planWorkers?.busy === true, text: sovereign ? `JEV talep ettiği kanıt • istek ${evidenceRequests}` : `inceleme ${wr} • bekle ${h.workerWaits ?? 0} • tetik ${h.workerTriggers ?? 0} • yenile ${wref}` },
    jev: { busy: false, text: sovereign ? `PASS-1 ${pass1} • SON KARAR ${finalCalls} • ALIŞ ${h.sovereignLong??0} / SATIŞ ${h.sovereignShort??0} / BEKLE ${h.sovereignWait??0}` : `bağlayıcı ${h.jevCalled ?? 0} • gölge ${h.jevShadowCalled ?? 0} • bugün ${Number(st.jev?.budget?.spentUsd || 0).toFixed(4)}` },
    exec: { busy: la.busy === true, text: String(la.lastExecution || '—') },
    positions: { busy: st.positionManager?.busy === true, text: String(st.positionManager?.lastReview?.actionTr || '—') }
  };
  return { blockers, funnel, desks, stage, decisionHealth, execution, entryLanes, normalEntryActive, diagnosticScope:'NORMAL_ENTRY', budget: budget || null, budgetBlocked,
    scanner: { scanRuns: h.scanRuns ?? null, tickResults: h.tickResults ?? null,
      deepAnalyses: h.deepAnalyses ?? null, uniqueAnalyzedSymbols: h.uniqueAnalyzedSymbols ?? null,
      latestLightweightUniverseCount: h.latestLightweightUniverseCount ?? null,
      latestShortlistCount: h.latestShortlistCount ?? null, topReasons: h.topReasons ?? [] } };
}

let DEMO_SCENARIO = 'base';
function snapLicenseStatus(coreLic) {
  let raw = coreLic;
  if (!raw) {
    const guard = loadLocalLicenseGuard();
    if (guard) raw = guard.status();
  }
  if (!raw) return { edition: 'OWNER', canOpenNewTrades: true };
  return {
    edition: raw.edition || 'OWNER',
    enforcementRequired: raw.enforcementRequired === true,
    canOpenNewTrades: raw.canOpenNewTrades !== false,
    blockReason: raw.blockReason || null,
    hwid: raw.hwid || null,
    legalAccepted: raw.legal?.accepted === true,
    remainingDays: raw.license?.remainingDays ?? null,
    expiresAt: raw.license?.expiresAt || null,
    customer: raw.license?.customer || null,
    plan: raw.license?.plan || null
  };
}
async function buildSnapshot() {
  if (DEMO) {
    const demoFile = DEMO_SCENARIO === 'sim' ? 'demo-sim-v109.json' : 'demo-snapshot.json';
    const demo = readJsonFile(path.join(HERE, demoFile));
    if (demo) {
      // Demo zaman damgalarını "şimdi"ye kaydır; böylece LIVE kalan süre ve 60 dk grafiği canlı görünür.
      const delta = Date.now() - Number(demo.demoBaseTs || Date.now());
      const shift = v => {
        if (Array.isArray(v)) return v.map(shift);
        if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = shift(x); return o; }
        if (typeof v === 'number' && v > 1.7e12 && v < 2.2e12) return v + delta;
        if (typeof v === 'string' && /^20\d\d-\d\d-\d\dT[\d:.]+Z$/.test(v)) return new Date(Date.parse(v) + delta).toISOString();
        return v;
      };
      const snap = { ...shift(demo), generatedAt: nowIso(), demo: true };
      snap.derived = derive(snap);
      return snap;
    }
  }
  const [health, status, visionProgress, journal, models, ollama, account, jevBudget] = await Promise.all([
    cached('health', 15000, () => brainGet('/health')),
    cached('status', 4000, () => brainGet('/live/status')),
    cached('vision', 2500, () => brainGet('/vision/progress')),
    cached('journal', 15000, () => brainGet('/journal', 'limit=80')),
    cached('models', 20000, () => brainGet('/models/healthy')),
    cached('ollama', 10000, () => getJson(OLLAMA_URL + '/api/ps', { timeoutMs: 3000 })),
    ACCOUNT_ENABLED ? cached('account', 30000, () => brainGet('/live/account')) : Promise.resolve(null),
    cached('jevBudget', 4000, () => brainGet('/jev/budget'))
  ]);
  // CLAUDE_V113_POSITION_LEDGER: açık pozisyonlar + kapanan işlem sonuçları (Brain Hub defteri, salt-okunur).
  const positions = ACCOUNT_ENABLED ? await cached('positions', 10000, () => brainGet('/live/positions', 'limit=40')) : null;
  const realWallet = ACCOUNT_ENABLED ? await cached('realWallet', 30000, () => brainGet('/live/real-wallet')) : null; // R2544.142
  const caseMemory = await cached('caseMemory', 10000, () => brainGet('/learning/case-memory', 'limit=12'));
  const knowledge = await cached('knowledge', 60000, () => brainGet('/jev/knowledge'));
  const scannerLast = await cached('scannerLast', 5000, () => brainGet('/scanner/last'));
  const burst = await cached('burst', 1000, () => brainGet('/live/burst'));
  const top3 = await cached('top3', 5000, () => brainGet('/live/top3'));
  const zirve5 = await cached('zirve5', 5000, () => brainGet('/live/zirve5'));
  const kesif = await cached('kesif', 15000, () => brainGet('/live/kesif')); // R2544.148
  const anlik = await cached('anlik', 5000, () => brainGet('/live/anlik')); // R2544.200
  const alfa = await cached('alfa', 1000, () => brainGet('/live/alfa')); // R2544.387
  const fiboHacim = await cached('fiboHacim', 1000, () => brainGet('/live/fibo-hacim')); // R2544.372
  const sepet = await cached('sepet', 5000, () => brainGet('/live/sepet')); // R2544.275
  const spartacus = await cached('spartacus', 4000, () => brainGet('/live/spartacus')); // R2544.217 SPARTACUS
  const movers = await cached('movers', 15000, () => brainGet('/live/movers'));
  // R2544.66 referans projeler ve test sonuçları (Office klasöründeki kayıt; sonuçlar raporlardan, elle güncellenir)
  const research = await cached('research', 60000, async () => { try { return JSON.parse(fs.readFileSync(path.join(HERE, 'research-registry.json'), 'utf8')); } catch { return null; } });
  const router = await cached('router', 30000, () => getJson(ROUTER_URL + '/', { timeoutMs: 3000 }).then(r => ({ ok: r.status > 0 && r.status < 500, status: r.status, ms: r.ms, error: r.error || null })));
  const headroom = await cached('headroom', 15000, () => getJson(HEADROOM_URL + '/health', { timeoutMs: 2500 }).then(r => ({ ok: r.ok === true, status: r.status, ms: r.ms, data: scrub(r.data), error: r.error || (r.ok ? null : 'HTTP ' + r.status), url: HEADROOM_URL })));
  const logTail = await cached('log', 8000, async () => tailFile(path.join(BRAIN_ROOT, 'logs', 'brainpub.log')));
  const backups = await cached('backups', 60000, async () => listBackups());
  const jevUsage = await cached('jevUsage', 15000, async () => readJsonFile(path.join(BRAIN_ROOT, 'data', 'jev-usage.json')));
  const packetHealth = await cached('packetHealth', 10000, async () => readPacketHealth());
  const journalSummary = summarizeJournal(journal?.data?.items || []);
  const logEvents = parseLog(logTail?.lines || []);
  const events = [...journalSummary.events, ...logEvents]
    .filter(e => Number.isFinite(e.ts))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 120);
  const localLic = snapLicenseStatus(status?.data?.license);
  if (status?.data?.appUpdate) localLic.appUpdate = status.data.appUpdate;
  const snap = {
    officeVersion: OFFICE_VERSION,
    generatedAt: nowIso(),
    demo: false,
    setup: localLic,
    config: { brainUrl: BRAIN_URL, brainRoot: BRAIN_ROOT, backupRoot: BACKUP_ROOT, tokenConfigured: Boolean(TOKEN), accountEnabled: ACCOUNT_ENABLED },
    health: { ok: health?.ok === true, status: health?.status, ms: health?.ms, data: scrub(health?.data), error: health?.error || null },
    status: { ok: status?.ok === true, status: status?.status, ms: status?.ms, data: scrub(status?.data), error: status?.error || null },
    visionProgress: { ok: visionProgress?.ok === true, data: scrub(visionProgress?.data) },
    models: { ok: models?.ok === true, data: scrub(models?.data) },
    account: account ? { ok: account.ok === true, data: scrub(account.data), error: account.error || null } : { ok: false, disabled: true },
    realWallet: realWallet ? { ok: realWallet.ok === true, data: scrub(realWallet.data), error: realWallet.error || null } : { ok: false, disabled: true },
    positions: positions ? { ok: positions.ok === true, data: positions.ok === true ? scrub(canonicalPositions(positions.data)) : null, error: positions.error || (positions.ok ? null : 'HTTP ' + positions.status) } : { ok: false, disabled: true },
    ollama: { ok: ollama?.ok === true, data: scrub(ollama?.data), error: ollama?.error || null },
    router,
    headroom,
    backups,
    jevUsage: scrub(jevUsage),
    packetHealth,
    caseMemory: { ok: caseMemory?.ok === true, data: scrub(caseMemory?.data), error: caseMemory?.error || null },
    knowledge: { ok: knowledge?.ok === true, data: scrub(knowledge?.data), error: knowledge?.error || null },
    jevBudget: { ok: jevBudget?.ok === true, data: scrub(jevBudget?.data), error: jevBudget?.error || null },
    // CLAUDE_R2544_15: canlı Binance yükselenler merdiveni + 24 saatlik likidasyon kaydı sağlığı
    ladder: scannerLast?.ok === true ? scrub(scannerLast.data) : null,
    burst: burst?.ok === true ? scrub(burst.data) : null,
    top3: top3?.ok === true ? scrub(top3.data) : null,
    zirve5: zirve5?.ok === true ? scrub(zirve5.data) : null,
    kesif: kesif?.ok === true ? scrub(kesif.data) : null, // R2544.148 KEŞİF
    anlik: anlik?.ok === true ? scrub(anlik.data) : null, // R2544.200 ANLIK HAT
    alfa: alfa?.ok === true ? scrub(alfa.data) : null,
    fiboHacim: fiboHacim?.ok === true ? scrub(fiboHacim.data) : null, // R2544.372 FİBO + HACİM
    sepet: sepet?.ok === true ? scrub(sepet.data) : null, // R2544.275 SEPET
    spartacus: spartacus?.ok === true ? scrub(spartacus.data) : null, // R2544.217 SPARTACUS
    movers: movers?.ok === true ? scrub(movers.data) : null,
    research,
    plans: journalSummary.plans.slice(0, 40),
    lastJev: journalSummary.lastJev,
    lastRisk: journalSummary.lastRisk,
    events,
    log: { ok: logTail?.ok === true, mtime: logTail?.mtime || null, error: logTail?.error || null }
  };
  snap.derived = derive(snap);
  return snap;
}

function send(res, code, body, type = 'application/json; charset=utf-8', extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'",
    ...extraHeaders
  });
  res.end(buf);
}

function keyOk(req, u) {
  if (!OFFICE_KEY) return true;
  const supplied = String(u.searchParams.get('key') || req.headers['x-office-key'] || '');
  if (supplied.length !== OFFICE_KEY.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(OFFICE_KEY));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    // R2544.51: the only Office writes — TEST/LIVE mode, LIVE arm/disarm, OTO on/off — forwarded to the core with the
    // server-side token. Local only (HOST 127.0.0.1); JSON body + custom header, so a cross-site page cannot send it
    // without a CORS preflight (Office never answers OPTIONS); the core still demands an explicit confirmation for mode
    // and arm. The body is rebuilt from a whitelist per route.
    // R2544.58 (user 19.10): "Sistemi aç" - the core is down, Office starts it (manage.ps1 Start, hidden, detached).
    if (req.method === 'POST' && u.pathname === '/api/control/system-start') {
      if (!keyOk(req, u)) return send(res, 401, { ok: false, error: 'office key required' });
      if (req.headers['x-jev-office-control'] !== '1') return send(res, 403, { ok: false, error: 'control header required' });
      const up = await brainGet('/health', '').catch(() => null);
      if (up && up.ok) return send(res, 200, { ok: true, alreadyRunning: true });
      if (Date.now() - lastSystemStart < 120000) return send(res, 200, { ok: true, starting: true, since: new Date(lastSystemStart).toISOString() });
      const manage = path.join(BRAIN_ROOT, 'manage.ps1');
      if (!fs.existsSync(manage)) return send(res, 500, { ok: false, error: 'manage.ps1 not found' });
      try {
        const child = require('child_process').spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', manage, '-Action', 'Start', '-Root', BRAIN_ROOT], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref(); lastSystemStart = Date.now();
      } catch (e) { return send(res, 500, { ok: false, error: clip(e?.message || e, 120) }); }
      return send(res, 200, { ok: true, starting: true });
    }
    if (req.method === 'POST' && CONTROL_ROUTES[u.pathname]) {
      if (!keyOk(req, u)) return send(res, 401, { ok: false, error: 'office key required' });
      if (req.headers['x-jev-office-control'] !== '1' || !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(res, 403, { ok: false, error: 'control header required' });
      let raw = '';
      try { raw = await readSmallBody(req, u.pathname === '/api/control/setup/update-upload' ? (24 * 1024 * 1024) : (u.pathname.startsWith('/api/control/setup/') ? 262144 : 2048)); } catch { return send(res, 413, { ok: false, error: 'body too large' }); }
      let parsed;
      try { parsed = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { ok: false, error: 'invalid json' }); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
      const r = await brainPost(CONTROL_ROUTES[u.pathname], JSON.stringify(CONTROL_BODY[u.pathname](parsed)));
      for (const k of ['status', 'account', 'positions', 'burst', 'top3', 'zirve5']) cache.delete(k); cache.delete('kesif'); cache.delete('fiboHacim'); cache.delete('alfa'); cache.delete('anlik'); cache.delete('spartacus'); cache.delete('sepet'); // R2544.148/217 // the next snapshot shows the new state
      return send(res, r.status || 502, scrub(r.data || { ok: false, error: r.error || 'core unavailable' }));
    }
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'read-only' });
    if (!keyOk(req, u)) return send(res, 401, { ok: false, error: 'office key required' });
    if (u.pathname === '/' || u.pathname === '/index.html') {
      return send(res, 200, fs.readFileSync(path.join(HERE, 'public', 'office.html')), 'text/html; charset=utf-8');
    }
    if (u.pathname === '/kurulum' || u.pathname === '/setup') {
      return send(res, 200, fs.readFileSync(path.join(HERE, 'public', 'setup.html')), 'text/html; charset=utf-8');
    }
    if (u.pathname === '/api/setup/status') {
      const upstream = await brainGet('/setup/status');
      if (upstream.ok) return send(res, 200, scrub(upstream.data));
      const guard = loadLocalLicenseGuard();
      const fallback = guard ? guard.status() : { edition: 'OWNER', enforcementRequired: false, canOpenNewTrades: true };
      return send(res, 200, { ok: true, coreOnline: false, ...scrub(fallback), binance: { configured: fs.existsSync(path.join(BRAIN_ROOT, 'config', 'binance-api-key.dpapi')) }, openRouter: { configured: fs.existsSync(path.join(BRAIN_ROOT, 'config', 'openrouter-api-key.dpapi')) }, router: { loaded: fs.existsSync(path.join(BRAIN_ROOT, 'config', 'router-key.dpapi')) }, tailscaleInstalled: fs.existsSync('C:\\Program Files\\Tailscale\\tailscale.exe') });
    }
    if (u.pathname === '/api/setup/system-check') {
      const upstream = await brainGet('/setup/system-check');
      if (upstream.ok) return send(res, 200, scrub(upstream.data));
      const guard = loadLocalLicenseGuard();
      if (guard) return send(res, 200, scrub(await guard.inspectSystemReadiness({ root: BRAIN_ROOT })));
      return send(res, 503, { ok: false, error: 'system check unavailable' });
    }
    if (u.pathname === '/api/setup/update-status') {
      const upstream = await brainGet('/setup/update-status');
      if (upstream.ok) return send(res, 200, scrub(upstream.data));
      return send(res, 503, { ok: false, error: 'update status unavailable' });
    }
    if (u.pathname === '/api/snapshot') { DEMO_SCENARIO = u.searchParams.get('demo') === 'sim' ? 'sim' : 'base'; return send(res, 200, await buildSnapshot()); }
    if (u.pathname === '/api/jev-mirror') {
      const symbol=String(u.searchParams.get('symbol')||'').trim().toUpperCase();
      const tf=String(u.searchParams.get('tf')||'15m').trim().toLowerCase();
      if(!/^[A-Z0-9]{1,28}USDT$/.test(symbol)) return send(res,400,{ok:false,error:'invalid symbol'});
      if(!['5m','15m'].includes(tf)) return send(res,400,{ok:false,error:'invalid tf'});
      const upstream=await brainGet('/context/jev-live-mirror',new URLSearchParams({symbol,tf}).toString());
      return send(res,upstream?.ok===true?200:(upstream?.status||503),upstream?.ok===true?scrub(upstream.data):{ok:false,error:upstream?.error||upstream?.data?.error||'mirror unavailable'});
    }
    if (u.pathname === '/api/chart') {
      const symbol=String(u.searchParams.get('symbol')||'').trim().toUpperCase();
      const tf=String(u.searchParams.get('tf')||'15m').trim().toLowerCase();
      const mode=String(u.searchParams.get('mode')||'clean').trim().toLowerCase();
      const bars=Math.max(64,Math.min(256,Number(u.searchParams.get('bars'))||128));
      const snapshotId=String(u.searchParams.get('snapshotId')||'').trim();
      const fresh=u.searchParams.get('fresh')==='1';
      const source=String(u.searchParams.get('source')||'').trim().toLowerCase();
      const svgFmt=source==='spartacus'&&u.searchParams.get('format')==='svg';
      const allowedTfs=svgFmt?['1m','3m','5m','15m','30m','1h','4h']:['5m','15m'];
      if(!/^[A-Z0-9]{1,28}USDT$/.test(symbol)) return send(res,400,{ok:false,error:'invalid symbol'});
      if(!allowedTfs.includes(tf)) return send(res,400,{ok:false,error:'invalid tf'});
      if(!['clean','annotated','sade'].includes(mode)) return send(res,400,{ok:false,error:'invalid mode'});
      const qs=new URLSearchParams({symbol,tf,mode,bars:String(bars),...(source==='spartacus'?{source:'spartacus'}:{}),...(svgFmt?{format:'svg'}:{}),...(u.searchParams.get('view')==='position'?{view:'position'}:{}),...(snapshotId?{snapshotId}:{}),...(u.searchParams.get('htf')==='0'?{htf:'0'}:{}),...(u.searchParams.get('pos')==='0'?{pos:'0'}:{})}).toString();
      const nowMs=Date.now();
      const hit=!fresh&&!snapshotId?chartPngCache.get(qs):null;
      if(hit&&nowMs-hit.at<15000)return send(res,200,hit.data,hit.type||'image/png',{'x-chart-generated-at':hit.generatedAt||''});
      let task=chartPngInFlight.get(qs);
      if(!task){
        task=brainBinary('/chart/png',qs).finally(()=>{if(chartPngInFlight.get(qs)===task)chartPngInFlight.delete(qs);});
        chartPngInFlight.set(qs,task);
      }
      const upstream=await task;
      if(svgFmt&&(!upstream.ok||upstream.type!=='image/svg+xml')){
        try{
          const mkPath=fs.existsSync(path.join(HERE,'..','market.js'))?path.join(HERE,'..','market.js'):path.join(BRAIN_ROOT,'server','market.js');
          const localMarket=require(mkPath);
          if(typeof localMarket.renderTradingViewSvg==='function'){
            const ch=await localMarket.chartContext(symbol,tf,bars);
            const svgBuf=Buffer.from(localMarket.renderTradingViewSvg(ch,mode,{spartacus:true}));
            const genAt=String(ch.generatedAt||new Date().toISOString());
            if(!snapshotId){chartPngCache.set(qs,{at:Date.now(),data:svgBuf,type:'image/svg+xml',generatedAt:genAt});}
            return send(res,200,svgBuf,'image/svg+xml',{'x-chart-generated-at':genAt});
          }
        }catch{}
      }
      if(!upstream.ok)return send(res,upstream.status||503,{ok:false,error:upstream.error||'chart unavailable'});
      if(!snapshotId&&upstream.data?.length){
        chartPngCache.set(qs,{at:Date.now(),data:upstream.data,type:upstream.type,generatedAt:upstream.generatedAt});
        if(chartPngCache.size>24){const oldest=chartPngCache.keys().next().value;chartPngCache.delete(oldest);}
      }
      return send(res,200,upstream.data,upstream.type==='image/svg+xml'?'image/svg+xml':'image/png',{'x-chart-generated-at':upstream.generatedAt||''});
    }
    if (u.pathname === '/api/fibo-grafik' || u.pathname === '/api/alfa-grafik') { // R2544.372 canlı Fibo + hacim grafiği (yalnız okuma)
      const s = String(u.searchParams.get('sym') || '').toUpperCase(), id = String(u.searchParams.get('id') || '');
      if (!/^[A-Z0-9]{1,24}USDT$/.test(s)) return send(res, 400, { ok: false, error: 'invalid symbol' });
      const r = await brainGet(u.pathname === '/api/alfa-grafik' ? '/live/alfa-grafik' : '/live/fibo-hacim-grafik', 'sym=' + s + '&dk=' + (u.searchParams.get('dk') === '15' ? 15 : 5) + (/^[a-f0-9]{12}$/.test(id) ? '&id=' + id : ''));
      return send(res, r.ok ? 200 : 502, r.data || { ok: false, error: r.error || 'core unavailable' });
    }
    if (u.pathname === '/api/ping') return send(res, 200, { ok: true, officeVersion: OFFICE_VERSION, demo: DEMO, time: nowIso() });
    return send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    return send(res, 500, { ok: false, error: clip(e?.message || e, 160) });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`BrainHub Trade Office ${OFFICE_VERSION} → http://${HOST}:${PORT}/  (demo=${DEMO ? 'evet' : 'hayır'}, brain=${BRAIN_URL}, token=${TOKEN ? 'var' : 'yok'})`);
  });
}

module.exports = { derive, summarizeJournal, parseLog, waitIsFake, scrub, server, CONTROL_ROUTES, CONTROL_BODY, canonicalPositions, eventDetail };
