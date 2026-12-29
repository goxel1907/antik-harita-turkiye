'use strict';
const userSizing=require('./user-sizing');
const { enrichCloses } = require('./office-performance');

const fs = require('node:fs');
const { performanceReport, laneOf, sameEntry, reconcileCloses } = require('./office-performance');
const { sameExecutionClose } = require('./close-idempotency');
const { marketStream,reviewFrame } = require('./market');
const { capacity } = require('./capacity-accounting');
const path = require('node:path');
const {createAnlikExecutor,buildAnlikLesson}=require('./anlik-yurutucu'); // R2544.202 ANLIK yürütücü (TEST kâğıt / CANLI Binance, anahtarlar kullanıcıda)
const anlikLib=require('./anlik-hat');
const sepetLib=require('./sepet'); // R2544.275 SEPET (göreli güç çifti: 1 AL + 1 SAT; Alpha101 + GTJA191 + Qlib158)
const spartacusLib=require('./spartacus'); // R2544.217 SPARTACUS tek ana strateji & beyin
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { LiveAuthorizationRegistry } = require('./live-authorization');
const { BinanceLiveTransport, PaperExchange, readTradingMode, writeTradingMode } = require('./binance-live-transport');
const { assessApiPermissionDeclaration, containsSecretLikeKey } = require('./binance-account-context');
const { selectDeepCandidates, executionEligibility, executionEligible } = require('./leader-committee');
const SCAN_PREMOVE_REUSE_MS = 35000;
const { buildLeaderLiveIntent } = require('./leader-live-intent');
const { buildDryRunOrder } = require('./binance-dry-run-executor');
const { preflightRiskGate, accountRiskCaps, structuralStopGate, killSwitchGate, executionClaimGate } = require('./risk-gate');
const { combineRiskGate:combineReadinessRiskGate, enforceExecutionLineage:enforceReadinessLineage, combineExecutionReadiness:combineReadiness } = require('./pipeline');
const positionManager = require('./position-manager');
const planWorkers = require('./plan-workers');
const { isNonConcreteWait } = require('./wait-condition');
const claudeV109 = require('./claude-v109');
const claudeV111 = require('./claude-v111');
const claudeV112 = require('./claude-v112');
const tradeLanesV111 = require('./trade-lanes');
const positionGuard = require('./position-guard');
const jevEdgeLib = require('./jev-edge'); // R2544.55 expected-value gate from JEV's own probabilities
const tradeLessonsLib = require('./trade-lessons');
const caseMemoryLib = require('./case-memory');
const {createProfitBudget}=require('./profit-budget');
const {createBurstReduction}=require('./burst-reduction');
const { BurstScalpManager, burstMarginRule, BURST_PAUSE_EXCEPTION_MIN, PullbackEntry, PULLBACK_RULES } = require('./burst-scalp');
const { locationChaseGate } = require('./chart-readout');
const { BurstPreparationQueue, burstPreparationReadiness } = require('./burst-preparation');
const {freshAttention,pickFreshAttention,coverageState}=require('./attention-priority');
const {readCloseExitEvidence}=require('./close-exit-evidence');
const top3Lib=require('./top3-hunter'); // R2544.56 İlk 3 Avcısı (top-3 gainer hunter lane)
const PA=require('./pa-core');
const IND=require('./ind-info'); // R2544.79 indikatör bilgisi (yalnız bilgi)
const TB=require('./trader-brain'); // R2544.87 kurulun giriş ekranı (gölge)
const KESIF=require('./kesif'); // R2544.148 modellerin kendi tahmini + ileriye dönük karne (gölge)
const IZ=require('./iz'); // R2544.149 piyasa yapıcı / bot izleri: iz askerleri karnede yarışır (gölge)
const MC=require('./model-committee'); // R2544.94 model karnesi + kalan limit
const DESK=require('./position-desk'); // R2544.84 pozisyon masası (gölge trader kararı)
const decisionAdvisory=require('./decision-advisors');
const AUTOPSY=require('./trade-autopsy'); // R2544.80 işlem otopsisi (neden kaybetti / nasıl kazandı) // R2544.70 price-action core (sweeps / liquidity / range), one source for all lanes
const z5Lib=require('./zirve5'); // R2544.64 ZİRVE-5 SHORT (piyasa geneli ilk 5 volatil, 15 dk Fibo dip kırılımı)

const LIVE_RESOURCE = 'BINANCE_LIVE_EXECUTOR';
const LIVE_OWNER = 'BRAINHUB_PC';
const ID_RE = /^[A-Za-z0-9:_-]{8,128}$/;

function finite(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function text(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function readDpapi(file) {
  if (process.platform !== 'win32' || !fs.existsSync(file)) return null;
  const script = [
    '$p=$env:BH_DPAPI_FILE', // R2544.146: path via env (with -Command a trailing arg is glued into the script; $args stayed empty)
    '$s=(Get-Content -LiteralPath $p -Raw).Trim() | ConvertTo-SecureString',
    '$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)',
    // R2544.146: try / finally in ONE statement (joined with ';' PowerShell refused it: "Try statement is missing its Catch or Finally")
    'try {[Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b))} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)}'
  ].join(';');
  const out = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script
  ], { env:{ ...process.env, PSModulePath:path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','Modules'), BH_DPAPI_FILE:String(file) }, encoding:'utf8', windowsHide:true, timeout:5000, maxBuffer:16384 });
  if (out.error || out.status !== 0) return null;
  return text(out.stdout);
}

// R2544.146: DPAPI writer (same format as manage.ps1 Save-Dpapi: ConvertFrom-SecureString, CurrentUser). The value goes through
// stdin, never the command line or a log; written to a temp file and moved over the old one.
function saveDpapi(file, value) {
  if (process.platform !== 'win32') throw new Error('DPAPI_WINDOWS_ONLY');
  const script = [
    '$p=$env:BH_DPAPI_FILE', '$v=[Console]::In.ReadToEnd().Trim()', // path via env: -Command glues trailing args into the script
    'if($v.Length -lt 8){exit 3}',
    '$s=ConvertTo-SecureString -String $v -AsPlainText -Force', '$v=$null',
    '$t=$p+\'.tmp\'', 'Set-Content -LiteralPath $t -Value ($s | ConvertFrom-SecureString) -Encoding ASCII -NoNewline',
    'Move-Item -LiteralPath $t -Destination $p -Force'
  ].join(';');
  const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { input:String(value), env:{ ...process.env, PSModulePath:path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','Modules'), BH_DPAPI_FILE:String(file) }, encoding:'utf8', windowsHide:true, timeout:10000, maxBuffer:16384 });
  if (out.error || out.status !== 0) throw new Error('DPAPI_WRITE_FAILED');
  if (readDpapi(file) !== String(value).trim()) throw new Error('DPAPI_VERIFY_FAILED');
}

function resolveCredentials(root, supplied = {}) {
  const apiKey = text(supplied?.apiKey) || readDpapi(path.join(root, 'config', 'binance-api-key.dpapi'));
  const apiSecret = text(supplied?.apiSecret) || readDpapi(path.join(root, 'config', 'binance-api-secret.dpapi'));
  return {
    apiKey:apiKey && apiKey.length >= 8 ? apiKey : null,
    apiSecret:apiSecret && apiSecret.length >= 8 ? apiSecret : null
  };
}

function credentialsReady(credentials) {
  return Boolean(text(credentials?.apiKey)?.length >= 8 && text(credentials?.apiSecret)?.length >= 8);
}

function normalizePolicy(raw) {
  const reasons = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) reasons.push('LIVE_POLICY_REQUIRED');
  if (containsSecretLikeKey(raw)) reasons.push('LIVE_POLICY_MUST_NOT_CONTAIN_SECRETS');

  const armMinutes = finite(raw?.armMinutes);
  const expectedLeverage = finite(raw?.expectedLeverage);
  const maxEntryDeviationPct = finite(raw?.maxEntryDeviationPct);
  const limits = {
    maxRiskPctPerTrade:finite(raw?.limits?.maxRiskPctPerTrade),
    maxNotionalPctPerTrade:finite(raw?.limits?.maxNotionalPctPerTrade),
    maxDailyLossPct:finite(raw?.limits?.maxDailyLossPct),
    maxOpenPositions:finite(raw?.limits?.maxOpenPositions),
    maxFamilyExposurePct:finite(raw?.limits?.maxFamilyExposurePct)
  };

  if (armMinutes === null || !Number.isInteger(armMinutes) || armMinutes < 5 || armMinutes > 1440) reasons.push('LIVE_ARM_MINUTES_INVALID');
  if (expectedLeverage === null || !Number.isInteger(expectedLeverage) || expectedLeverage < 1 || expectedLeverage > 125) reasons.push('EXPECTED_LEVERAGE_INVALID');
  if (maxEntryDeviationPct === null || maxEntryDeviationPct <= 0 || maxEntryDeviationPct > 5) reasons.push('MAX_ENTRY_DEVIATION_INVALID');
  if (limits.maxRiskPctPerTrade === null || limits.maxRiskPctPerTrade <= 0) reasons.push('MAX_RISK_LIMIT_MISSING');
  if (limits.maxNotionalPctPerTrade === null || limits.maxNotionalPctPerTrade <= 0) reasons.push('MAX_NOTIONAL_LIMIT_MISSING');
  if (limits.maxDailyLossPct === null || limits.maxDailyLossPct <= 0) reasons.push('MAX_DAILY_LOSS_LIMIT_MISSING');
  if (limits.maxOpenPositions === null || !Number.isInteger(limits.maxOpenPositions) || limits.maxOpenPositions < 1) reasons.push('MAX_OPEN_POSITIONS_LIMIT_MISSING');
  if (limits.maxFamilyExposurePct === null || limits.maxFamilyExposurePct <= 0) reasons.push('MAX_FAMILY_EXPOSURE_LIMIT_MISSING');

  const declared = raw?.apiPermissions || {};
  const apiPolicy = assessApiPermissionDeclaration({
    configured:declared.configured === true,
    futuresTradingEnabled:declared.futuresTradingEnabled === true || declared.futuresEnabled === true,
    withdrawalsEnabled:declared.withdrawalsEnabled,
    ipRestricted:declared.ipRestricted === true
  });
  if (!apiPolicy.ok) reasons.push(...apiPolicy.reasons);

  // CLAUDE_V109_RISK_AUTHORITY_SWITCH: USER_PANEL_EXACT (varsayılan, v108 davranışı) panelde seçilen
  // marj×kaldıraç'ı risk otoritesi sayar; likidasyon kapısı zarar tavanını sınırlar.
  // STRICT_POLICY_CAP: ChatGPT v109 davranışı; maxRiskPctPerTrade sert tavan olarak uygulanır.
  const riskAuthority = String(raw?.riskAuthority || 'USER_PANEL_EXACT').toUpperCase() === 'STRICT_POLICY_CAP'
    ? 'STRICT_POLICY_CAP'
    : 'USER_PANEL_EXACT';

  return {
    ok:reasons.length === 0,
    armMinutes,
    expectedLeverage,
    maxEntryDeviationPct,
    limits,
    riskAuthority,
    apiPolicy,
    reasons:[...new Set(reasons)]
  };
}

function readPolicy(root) {
  const file = path.join(root, 'config', 'live-policy.json');
  if (!fs.existsSync(file)) return { ok:false, reasons:['LIVE_POLICY_FILE_MISSING'], file };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return { ...normalizePolicy(raw), file };
  } catch (e) {
    return { ok:false, reasons:['LIVE_POLICY_JSON_INVALID'], detail:String(e.message || e).slice(0,160), file };
  }
}

function publicPolicy(policy) {
  if (!policy) return null;
  return {
    ok:policy.ok === true,
    armMinutes:policy.armMinutes ?? null,
    expectedLeverage:policy.expectedLeverage ?? null,
    maxEntryDeviationPct:policy.maxEntryDeviationPct ?? null,
    limits:policy.limits || null,
    riskAuthority:policy.riskAuthority || 'USER_PANEL_EXACT',
    apiPolicy:policy.apiPolicy || null,
    reasons:Array.isArray(policy.reasons) ? policy.reasons : []
  };
}

function utcDayStart(ts) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function requestedExecutionSettings(body, policy) {
  const supplied = body?.requestedMarginQuote !== undefined ||
    body?.requestedLeverage !== undefined ||
    body?.requestedMaxOpenPositions !== undefined;
  if (!supplied) {
    return {
      ok:true,
      dynamic:false,
      marginQuote:null,
      leverage:policy?.expectedLeverage ?? null,
      maxOpenPositions:policy?.limits?.maxOpenPositions ?? null,
      requestedLeverage:null,
      requestedMaxOpenPositions:null,
      sizingAuthority:'PC_DEFAULT',
      adjustments:[],
      reasons:[]
    };
  }

  const reasons = [];
  const marginQuote = finite(body?.requestedMarginQuote);
  const leverage = finite(body?.requestedLeverage);
  const maxOpenPositions = finite(body?.requestedMaxOpenPositions);
  if (marginQuote === null || marginQuote <= 0) reasons.push('REQUESTED_MARGIN_INVALID');
  if (leverage === null || !Number.isInteger(leverage) || leverage < 1 || leverage > 125) reasons.push('REQUESTED_LEVERAGE_INVALID');
  if (maxOpenPositions === null || !Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 5) reasons.push('REQUESTED_MAX_OPEN_POSITIONS_INVALID');

  return {
    ok:reasons.length === 0,
    dynamic:true,
    marginQuote,
    leverage,
    maxOpenPositions,
    requestedLeverage:leverage,
    requestedMaxOpenPositions:maxOpenPositions,
    sizingAuthority:'USER_PANEL_EXACT',
    adjustments:[],
    reasons:[...new Set(reasons)]
  };
}

function applyDynamicSizingGuards(accountRisk, settings, policy) {
  if (!settings?.dynamic) return { ok:true, accountRisk, reasons:[] };
  const reasons = [];
  const equity = finite(accountRisk?.account?.equity);
  const availableBalance = finite(accountRisk?.account?.availableBalance);
  const notionalQuote = finite(accountRisk?.intent?.notionalQuote);
  const familyExposureAfterQuote = finite(accountRisk?.intent?.familyExposureAfterQuote);
  const expectedNotional = settings.marginQuote * settings.leverage;

  if (availableBalance === null || availableBalance < settings.marginQuote) reasons.push('REQUESTED_MARGIN_EXCEEDS_AVAILABLE_BALANCE');
  if (notionalQuote === null || notionalQuote <= 0) reasons.push('TRADE_NOTIONAL_INVALID');
  if (familyExposureAfterQuote === null || familyExposureAfterQuote < 0) reasons.push('FAMILY_EXPOSURE_INVALID');
  if (Number.isFinite(expectedNotional) && expectedNotional > 0 && notionalQuote !== null && notionalQuote > expectedNotional * 1.02) {
    reasons.push('ORDER_NOTIONAL_EXCEEDS_REQUESTED_MARGIN_LEVERAGE');
  }
  if (equity === null || equity <= 0) reasons.push('ACCOUNT_EQUITY_INVALID');
  if (reasons.length) return { ok:false, accountRisk, reasons:[...new Set(reasons)] };

  // USER_PANEL_EXACT: panelde seçilen boyutlandırma yürütme otoritesidir.
  // Eski PC yüzde varsayımları seçilen boyutu küçültmez/veto etmez. Account risk
  // kapısı yine seçilenden daha büyük emir oluşmasını ve portföy/günlük limitleri denetler.
  const riskPct = equity > 0 && finite(accountRisk?.intent?.riskQuote)!==null
    ? (Math.max(0,finite(accountRisk.intent.riskQuote)) / equity) * 100
    : null;
  const notionalPct = equity > 0 && notionalQuote!==null
    ? (Math.max(0,notionalQuote) / equity) * 100
    : null;
  const requestedFamilyExposureQuote = Number.isFinite(expectedNotional) && expectedNotional > 0
    ? expectedNotional * settings.maxOpenPositions
    : null;
  const requestedFamilyExposurePct = equity > 0 && requestedFamilyExposureQuote!==null
    ? (requestedFamilyExposureQuote / equity) * 100
    : null;
  const effectiveLimits = {
    ...policy.limits,
    // CLAUDE_V109_RISK_AUTHORITY_SWITCH: ChatGPT v109 bu tavanı sert yaptı. Kullanıcının gerçek
    // ayarında (≈80 USDT bakiye, 25 USDT × 10x, maxRiskPctPerTrade=1) bu, yapısal stoplu hiçbir
    // işlemin açılamaması demekti (0,8 USDT risk → %0,32 stop). Varsayılan v108 panel otoritesine
    // döndü; artık likidasyon kapısı (STOP_BEYOND_LIQUIDATION) zarar tavanını sınırlıyor.
    // live-policy.json "riskAuthority":"STRICT_POLICY_CAP" ile sert tavan seçilebilir.
    // CLAUDE_R2543_RISK_CAP_BINDING: bu tavan ESKİDEN talebe göre büyütülüyordu (max(limit, riskPct*1.001))
    // → config'teki %0,5 hiç bağlamıyordu (ESP: talep %15,4039, "tavan" %15,4193). Artık config değeri
    // aynen uygulanır; boyut leader-live-intent içinde bu tavana göre AŞAĞI ölçeklenir.
    // CLAUDE_R2544_USER_PANEL_RISK_AUTHORITY (kullanıcı kararı 28.09.2026): varsayılan USER_PANEL_EXACT.
    // İşlem başına risk tavanı YALNIZ live-policy.json "riskAuthority":"STRICT_POLICY_CAP" ise bağlayıcıdır.
    // Panel (marj × kaldıraç × max pozisyon) tek otoritedir; zarar sınırını yapısal stop + likidasyon
    // kapısı + position-guard (açık pozisyon koruması) belirler.
    maxRiskPctPerTrade:policy.riskAuthority==='STRICT_POLICY_CAP'||riskPct===null
      ? policy.limits.maxRiskPctPerTrade
      : Math.max(Number(policy.limits.maxRiskPctPerTrade)||0,riskPct*1.001),
    maxNotionalPctPerTrade:notionalPct===null
      ? policy.limits.maxNotionalPctPerTrade
      : Math.max(Number(policy.limits.maxNotionalPctPerTrade)||0,notionalPct*1.001),
    // USER_PANEL_EXACT_TOTAL_EXPOSURE: derive the total family envelope from
    // the user's own margin × leverage × max-position contract instead of the
    // legacy PC percentage, so exact sizing cannot be silently made impossible.
    maxFamilyExposurePct:requestedFamilyExposurePct===null
      ? policy.limits.maxFamilyExposurePct
      : Math.max(Number(policy.limits.maxFamilyExposurePct)||0,requestedFamilyExposurePct*1.001),
    maxOpenPositions:settings.maxOpenPositions
  };
  return {
    ok:true,
    reasons:[],
    accountRisk:{ ...accountRisk, limits:effectiveLimits },
    sizing:{
      sizingAuthority:policy.riskAuthority==='STRICT_POLICY_CAP'?'USER_PANEL_EXACT_WITHIN_CONFIGURED_RISK_CAP':'USER_PANEL_EXACT',
      riskAuthority:policy.riskAuthority==='STRICT_POLICY_CAP'?'STRICT_POLICY_CAP':'USER_PANEL_EXACT',
      riskPctOfEquity:riskPct===null?null:Number(riskPct.toFixed(4)),
      // R2543_EXACT_PANEL_AUTHORITY: panel boyutu degismez; risk tavani asilirsa emir fail-closed olur.
      configuredMaxRiskPctPerTrade:finite(policy?.limits?.maxRiskPctPerTrade),
      riskCapQuote:policy.riskAuthority==='STRICT_POLICY_CAP'&&equity>0&&finite(policy?.limits?.maxRiskPctPerTrade)!==null
        ? Number((equity*Number(policy.limits.maxRiskPctPerTrade)/100).toFixed(8)) : null,
      requestedMarginQuote:settings.marginQuote,
      appliedMarginQuote:settings.marginQuote,
      requestedLeverage:settings.leverage,
      appliedLeverage:settings.leverage,
      requestedMaxOpenPositions:settings.maxOpenPositions,
      appliedMaxOpenPositions:settings.maxOpenPositions,
      adjustments:[],
      expectedNotionalQuote:expectedNotional,
      requestedFamilyExposureQuote,
      requestedFamilyExposurePct,
      effectiveLimits
    }
  };
}

function jevFinalAuthorityPreflight({ plan, unified } = {}) {
  const reasons=[];
  const side=String(plan?.side||'').toUpperCase();
  if (plan?.valid!==true) reasons.push('JEV_FINAL_PLAN_INVALID');
  if (String(plan?.status||'').toUpperCase()!=='QUALIFIED') reasons.push('JEV_FINAL_PLAN_NOT_QUALIFIED');
  if (!['LONG','SHORT'].includes(side)) reasons.push('JEV_FINAL_SIDE_INVALID');
  if (!unified?.dataQuality?.advisoryUsable) reasons.push('JEV_FINAL_CONTEXT_NOT_USABLE');
  if (finite(unified?.livePrice)===null) reasons.push('JEV_FINAL_LIVE_PRICE_UNAVAILABLE');
  const unique=[...new Set(reasons)];
  return {
    ok:unique.length===0,
    eligibleForDryRun:unique.length===0,
    liveAllowed:false,
    execution:'ADVISORY_ONLY',
    finalAuthority:true,
    reasons:unique,
    remainingMandatoryControls:[
      'ACCOUNT_RISK_CAPS',
      'STRUCTURAL_STOP_AND_NO_WIDEN',
      'LEASE_AND_LINEAGE_CLAIM',
      'KILL_SWITCH',
      'BINANCE_DRY_RUN_EXECUTOR'
    ]
  };
}

function createLiveController({ root, store, scanner, pipeline, committee, market = null, freeWorker = null, exitJudge = null, lessonJudge = null, burstJudge = null, burstExitJudge = null, top3Judge = null, zirve5Judge = null, deskJudges = null, credentials = {}, fetchImpl = globalThis.fetch, clock = () => Date.now(), defaultTradingMode = 'LIVE', paperAutoTick = true, paperStartBalance = 100 } = {}) {
  if (!root || !store || !scanner || !pipeline || typeof committee !== 'function') throw new Error('live controller dependencies required');
  const registry = new LiveAuthorizationRegistry();
  const transport = new BinanceLiveTransport({ registry, fetchImpl, clock });
  const candidateStream=market?.marketStream||marketStream;
  // R2544.51 TEST mode: paper exchange in the transport; prices from the live stream, else public REST bookTicker.
  const paperPrice=async symbol=>{
    // R2544.388 (29.12: 65 giriş/çıkış fiyatının 28'i o saniyede borsada yoktu): akışın "ageMs" değeri HERHANGİ bir mesajın yaşıdır; fiyatın kendisi 15 sn'ye kadar
    // eski olabiliyordu. Artık fiyatın kendi yaşına bakılır, stratejilerin canlı defteriyle akıştan EN YENİSİ kullanılır, ikisi de 3 sn'den eskiyse Binance'e sorulur.
    const now=clock();let s=null,mark=null,en=null;
    // R2544.72: the stream's mark price rides along (paper stop/TP trigger on it like Binance's MARK_PRICE); without it: mid
    try{s=candidateStream?.snapshot?.(symbol,now)||null;mark=finite(s?.markPrice)>0?finite(s.markPrice):null;
      if(s?.available===true&&finite(s.bid)>0&&finite(s.ask)>0){const olay=finite(s.bookAsOf)>0?finite(s.bookAsOf)+(finite(s.eventLagMs)||0):now-Number(s.ageMs),gelis=finite(s.bookReceivedAt)>0?finite(s.bookReceivedAt):now;
        en={bid:finite(s.bid),ask:finite(s.ask),at:Math.min(olay,gelis,now),source:'STREAM'};}}catch{}
    // R2544.387 (29.12: TEST'te giriş 1,0-1,6 sn, stop 3-4 sn sürdü): fiyat stratejinin canlı defterinde varsa Binance'e sorulmaz (her soru 0,4 sn ve sırayla)
    for(const x of [fiboInst,alfaInst])try{const d=x?.defterFiyat?.(symbol);if(d&&(!en||!(en.at>=d.at)))en={bid:d.bid,ask:d.ask,at:d.at,source:'DEFTER'};}catch{}
    if(en&&now-en.at<=3000)return {bid:en.bid,ask:en.ask,...(mark?{mark}:{}),source:en.source};
    const b=await transport._fetchJsonReal('GET','/fapi/v1/ticker/bookTicker',{params:{symbol}});
    return {bid:finite(b?.bidPrice),ask:finite(b?.askPrice),...(mark?{mark}:{}),source:'REST'};
  };
  // public 1m candles for the paper exchange's catch-up after a gap (PC off); up to 12 pages = 200 h
  // R2544.72: kind 'MARK' = mark-price candles (the catch-up of MARK_PRICE stop/TP orders, as Binance triggers them)
  const paperCandles=async(symbol,start,end,kind='LAST')=>{
    const out=[];let t=start;
    for(let i=0;i<12&&t<end;i++){
      const k=await transport._fetchJsonReal('GET',kind==='MARK'?'/fapi/v1/markPriceKlines':'/fapi/v1/klines',{params:{symbol,interval:'1m',startTime:String(t),endTime:String(end),limit:'1000'}});
      if(!Array.isArray(k)||!k.length)break;
      for(const r of k)out.push([Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4])]);
      t=Number(k[k.length-1][0])+60000;if(k.length<1000)break;
    }
    return out;
  };
  const paper=new PaperExchange({root,clock,priceOf:paperPrice,candlesOf:paperAutoTick?paperCandles:null,defaultMode:defaultTradingMode,startBalance:paperStartBalance,autoTick:paperAutoTick});
  transport.attachPaper(paper);
  const testModeNow=()=>paper.active();
  // Every journal/learning row written while TEST mode is active carries tradingMode:'TEST' (reports keep it apart).
  store=(base=>{if(!base||typeof base.journal!=='function')return base;const w=Object.create(base);const tag=p=>testModeNow()&&p&&typeof p==='object'&&!Array.isArray(p)?{...p,tradingMode:'TEST'}:p;
    w.journal=(k,s,p)=>base.journal(k,s,tag(p));if(typeof base.recordLearning==='function')w.recordLearning=(k,s,p)=>base.recordLearning(k,s,tag(p));return w;})(store);
  const profitBudget=createProfitBudget({transport,clock,emit:runnerEvent,persist:writeRunnerState});
  const burst = new BurstScalpManager({marketStream:candidateStream,now:clock,maxArmed:4,maxActive:1,onEvent:event=>{try{store.journal('BURST_WATCH_EVENT',event.symbol||null,event);}catch{}}});
  // R2544.48 burst bookkeeping (user report 05.10 21:35: a BrainHub burst showed as "dış/manuel / ESKİ/ETİKETSİZ").
  // Burst lots never enter the core lifecycle, so Office called them external, the core position review also
  // asked JEV about them, and their closes never reached POSITION_CLOSED / the closed-trades table.
  const BURST_RELEASE_CONTRACT='R2544.48_BURST_SCALP';
  const burstClosePending=[];
  const activeBurstFor=symbol=>{const s=String(symbol||'').toUpperCase();return [...burst.active.values()].find(a=>String(a?.symbol||'').toUpperCase()===s)||null;};
  const burstWhy=a=>`JEV vur-kaç (radar ${String(a?.jevReason||'').split('|')[0]||'—'}), tetik puanı ${finite(a?.triggerScore)??'—'}, ${finite(a?.leverage)??'—'}x`;
  const queueBurstClose=closed=>{if(closed?.burstId&&closed?.symbol&&!burstClosePending.some(x=>x.burstId===closed.burstId))burstClosePending.push({...closed,queuedAt:clock()});};
  // R2544.49 scalper discipline: per-authorization impulse->pullback state, and a burst-only loss pause
  // (2 consecutive net-losing bursts -> 30 min; -3R net in an Istanbul day -> rest of the day). No revenge trading;
  // during the pause JEV is not asked for burst pre-authorizations either.
  const burstPullback=new Map();
  // R2544.56 İlk 3 Avcısı state: own lots (data/top3-hunter-state.json, survives restarts) and the hourly rank book.
  const TOP3_STATE_FILE=path.join(String(root),'data','top3-hunter-state.json');
  let top3State=(()=>{try{const x=JSON.parse(fs.readFileSync(TOP3_STATE_FILE,'utf8'));if(x&&typeof x.active==='object'&&x.active&&Array.isArray(x.pendingCloses))return x;}catch{}return {version:top3Lib.TOP3_VERSION,active:{},pendingCloses:[],recentCloses:[],recentSignals:[],lastEntry:{},lastScanHour:null,lastScan:null,bootstrap:null,lessons:[]};})();
  if(!Array.isArray(top3State.lessons))top3State.lessons=[];
  const saveTop3State=()=>{try{fs.mkdirSync(path.dirname(TOP3_STATE_FILE),{recursive:true});const tmp=TOP3_STATE_FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(top3State),'utf8');fs.renameSync(tmp,TOP3_STATE_FILE);}catch{}};
  // R2544.77: the ZİRVE-5 lane memory (its own lessons) gets the same one-time repair
  {const z=top3State.z5;if(z&&Array.isArray(z.lessons)){const rep=top3Lib.repairLessons(z.lessons);if(rep.repaired){z.lessons=rep.lessons;saveTop3State();try{store?.journal?.('ZIRVE5_LESSONS_REPAIRED',null,{repaired:rep.repaired,reason:'R2544_77_LESSONS'});}catch{}}}}
  {const rep=top3Lib.repairLessons(top3State.lessons);if(rep.repaired){top3State.lessons=rep.lessons;saveTop3State();try{store?.journal?.('TOP3_LESSONS_REPAIRED',null,{repaired:rep.repaired,reason:'CUT_SHORT_NOT_STOP'});}catch{}}}
  const top3Ranks=new top3Lib.RankBook({file:path.join(String(root),'data','top3-ranks.json'),keepHours:200});
  // R2544.58 (15.10: 我踏马来了USDT was entered; the store books only [A-Z0-9] symbols, so its entry/close could not be
  // journaled): the lane trades only symbols the system can book, like every other lane.
  const top3SymbolOk=s=>/^[A-Z0-9]{2,24}USDT$/.test(String(s||''));
  const activeTop3For=symbol=>{const s=String(symbol||'').toUpperCase();return Object.values(top3State.active||{}).find(a=>String(a?.symbol||'').toUpperCase()===s)||null;};
  // R2544.202: ANLIK lotu kendi yürütücüsünce yönetilir (10-60 sn); Normal sistemin incelemesi ve lot sayımı ona karışmaz
  let anlikExec=null,sepetExec=null,spartacusInst=null,fiboInst=null,alfaInst=null;const yalnizFibo=()=>fiboInst?.tekMi?.()===true;const activeAnlikFor=symbol=>!!((anlikExec&&anlikExec.hasOpen(symbol))||(sepetExec&&sepetExec.hasOpen(symbol))||(spartacusInst&&spartacusInst.hasOpen(symbol))||(fiboInst&&fiboInst.hasOpen(symbol))||(alfaInst&&alfaInst.hasOpen(symbol))); // R2544.275: SEPET lotları da hattın kendi lotudur
  let top3Busy=false,top3CloseCache={at:0,rows:null};
  // R2544.57 lane selection (user 13.10.2026: "normal sistem seçildiğinde yalnız JEV karar vererek; İlk 3 Avcısı JEV'li ya da
  // JEV'siz; ayrı ayrı, istenildiğinde CANLI'ya"). OTO is the normal lane's on/off while the run is on (STOP turns it off),
  // so the normal lane's selection is remembered here; İlk 3's selection is its own switch (top3-hunter.json enabled).
  // A missing file means: normal lane NOT selected (the user's TEST measures İlk 3 only).
  const LANES_FILE=path.join(String(root),'config','lane-selection.json');
  // R2544.60_SUB_LANES (user 19.10: "oto live a geçilmeden hangi hattın çalışacağı seçilmeli, ister 1 hat ister 3 hat"):
  // the normal system (OTO) carries three sub-lanes: 5M scalp (also the fast lane), 15M main trade, burst. A sub-lane that
  // was never chosen is ON (old files and TEST keep testing everything); a deselected sub-lane gets no new entry.
  const SUB_LANES=['scalp5m','trade15m','burst'];
  function readLanes(){try{const x=JSON.parse(fs.readFileSync(LANES_FILE,'utf8').replace(/^\uFEFF/,''));const o={normal:x.normal===true,updatedAt:x.updatedAt||null,defaulted:false};for(const k of SUB_LANES)o[k]=x[k]!==false;return o;}catch{return {normal:false,scalp5m:true,trade15m:true,burst:true,updatedAt:null,defaulted:true};}}
  function writeLanes(patch){const cur=readLanes(),next={normal:'normal' in patch?patch.normal===true:cur.normal};for(const k of SUB_LANES)next[k]=k in patch?patch[k]===true:cur[k];next.updatedAt=new Date(clock()).toISOString();fs.mkdirSync(path.dirname(LANES_FILE),{recursive:true});const tmp=LANES_FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(next,null,2),'utf8');fs.renameSync(tmp,LANES_FILE);return next;}
  const burstAllowedNow=()=>testModeNow()||readLeaderAutoConfig().config?.burstLiveEnabled===true;
  // R2544.60: which sub-lane a normal-system plan belongs to; an unknown lane enters only while both 5M and 15M are on.
  function subLaneGate(plan={},fastLane=false){
    const l=readLanes();if(l.scalp5m&&l.trade15m)return {ok:true};
    const desk=fastLane?'5M_SCALP':laneOf({lane:plan?.lane,tradeLaneName:plan?.tradeLaneName||plan?.tradeLane?.name,entryContext:plan?.entryContext});
    if(desk==='5M_SCALP')return l.scalp5m?{ok:true,desk}:{ok:false,desk,reason:'LANE_NOT_SELECTED_5M_SCALP'};
    if(desk==='15M_TRADE')return l.trade15m?{ok:true,desk}:{ok:false,desk,reason:'LANE_NOT_SELECTED_15M_TRADE'};
    return {ok:false,desk,reason:'LANE_UNKNOWN_SUB_LANE_OFF'};
  }
  let burstLossCache={at:0,value:null};
  const burstNetR=p=>{const e=finite(p?.entryPrice),s=finite(p?.stopPrice),g=finite(p?.realizedR);const stopPct=e>0&&s>0?Math.abs(e-s)/e*100:null;
    const gross=g??(finite(p?.mfeR)>0?0:-0.1);return stopPct>0?gross-0.10/stopPct:gross;};
  function burstLossPause(){
    if(burstLossCache.at&&clock()-burstLossCache.at<15000)return burstLossCache.value;
    let value=null;
    try{
      const day=86400000,tz=3*3600000,dayStart=Math.floor((clock()+tz)/day)*day-tz;
      const rows=(store.recentJournal?.('BURST_CLOSED',{limit:200,sinceTs:clock()-day})||[]).map(x=>x?.payload||{}).filter(p=>finite(p.closedAt)).sort((a,b)=>a.closedAt-b.closedAt);
      const last2=rows.slice(-2);
      if(last2.length===2&&last2.every(p=>burstNetR(p)<0)&&clock()-last2[1].closedAt<30*60000)value={reason:'BURST_TWO_LOSS_PAUSE',until:last2[1].closedAt+30*60000};
      const dayR=rows.filter(p=>p.closedAt>=dayStart).reduce((a,p)=>a+burstNetR(p),0);
      if(!value&&dayR<=-3)value={reason:'BURST_DAILY_LOSS_CAP',until:dayStart+day,dayR:Number(dayR.toFixed(2))};
    }catch{value=null;}
    burstLossCache={at:clock(),value};return value;
  }
  const burstPreparation=new BurstPreparationQueue({now:clock,onExpire:(symbol,reason)=>{candidateStream.localL2?.releaseReservation?.(symbol);try{store.journal('BURST_PREP_EXPIRED',symbol,{reason});}catch{}}});
  const burstTrace=new Map();
  function traceBurst(kind,symbol,evidence){const key=kind+':'+symbol,prior=burstTrace.get(key),signature=JSON.stringify([evidence.reason,evidence.state,evidence.reasons,evidence.contradictions]);if(!prior||prior.signature!==signature||clock()-prior.at>=30000){burstTrace.set(key,{at:clock(),signature});try{store.journal(kind,symbol,evidence);}catch{}}if(burstTrace.size>400)for(const [k,v] of burstTrace)if(clock()-v.at>300000)burstTrace.delete(k);}
  function releaseBurstPreparation(symbol){burstPreparation.release(symbol);if(!burst.armed.has(symbol))candidateStream.localL2?.releaseReservation?.(symbol);}
  let burstArmBusy=false, burstTickBusy=false;
  let burstArmReview={at:null,checked:0,results:[],reason:'NOT_REVIEWED'};
  const burstReviewAt=new Map();
  const leaseToken = crypto.randomBytes(32).toString('base64url');
  let armState = { armed:false, armedAt:null, expiresAt:null };
  let armSource = null; // R2544.52: 'TEST_AUTORUN' | 'USER_GO_LIVE' | 'USER'
  let armGeneration = 0;
  const pendingFile=path.join(root,'data','r2542-pending-orders.json');
  let pendingOrders=[];
  try{if(fs.existsSync(pendingFile)){pendingOrders=JSON.parse(fs.readFileSync(pendingFile,'utf8'));if(!Array.isArray(pendingOrders)||pendingOrders.some(x=>!x||!x.symbol))throw new Error('invalid reservations');}}catch{pendingOrders=[{symbol:'UNKNOWN',state:'UNKNOWN',unavailable:true}];}
  function savePending(){fs.mkdirSync(path.dirname(pendingFile),{recursive:true});fs.writeFileSync(pendingFile+'.tmp',JSON.stringify(pendingOrders));fs.renameSync(pendingFile+'.tmp',pendingFile);}
  async function reconcilePending(active,creds,snapshotAt){
    const open=new Set(active.map(x=>x.symbol));
    const remove=new Set();
    // Snapshot identities: an awaited exchange query must never erase a newly submitted reservation.
    for(const row of [...pendingOrders]){
      if(open.has(row.symbol)){remove.add(row);continue;}
      if(row.state==='RESERVED'&&row.expiresAt<=clock()){remove.add(row);continue;}
      if(row.clientOrderId){
        try{
          const result=await transport._fetchJson('GET','/fapi/v1/order',{params:{symbol:row.symbol,origClientOrderId:row.clientOrderId},credentials:creds,signed:true});
          if(['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(result.status)){remove.add(row);continue;}
          if(result.status==='FILLED'&&Number(result.updateTime)>0&&snapshotAt>Number(result.updateTime)+2000){remove.add(row);continue;}
        }catch{} // Unknown exchange state continues occupying its slot; never expire a sent order blindly.
      }
    }
    if(remove.size){pendingOrders=pendingOrders.filter(row=>!remove.has(row));savePending();}
  }
  let executionBusy = false;
  // CLAUDE_V112_EXECUTION_LOCK_ONLY_AT_ORDER: Leader AUTO analiz akışı (Vision ~8 dk) artık emir kilidini
  // tutmaz; kendi bayrağını tutar. Emir anı (executeExclusive) yine tek kilitte (executionBusy).
  let leaderFlowBusy = false;
  let fastLaneBusy = false;
  let leaderVisionSymbol = null;
  let fastLaneSymbol = null;
  let fastLaneJevCalls = [];
  const fastLaneSeen = new Map();
  // CLAUDE_R2544_REENTRY_COOLDOWN: zararla kapanan coin → soğuma bitene kadar HİÇBİR yoldan (hızlı hat,
  // ana OTO döngüsü, takip yenilemesi) yeni giriş yok. Açık pozisyon yönetimi etkilenmez.
  const reentryCooldown = new Map();
  function reentryBlock(symbol){
    const sym=String(symbol||'').toUpperCase();
    const row=reentryCooldown.get(sym);
    if(!row)return null;
    if(!(Number(row.until)>clock())){reentryCooldown.delete(sym);return null;}
    return {...row,remainingMin:Math.ceil((Number(row.until)-clock())/60000)};
  }
  // CLAUDE_R2544_4_LOSS_STREAK: art arda zararlı kapanışlar → hesap düzeyinde kısa mola (tüm giriş yolları).
  let lossStreak={count:0,lastLossAt:null,pauseUntil:0,pauseStartedAt:null,symbols:[]};
  function noteClosedForStreak(symbol,netPnl,closedAt){
    const n=finite(netPnl);if(n===null)return;
    const gcfg=positionGuard.readConfig(root);
    if(n<0){
      lossStreak.count+=1;lossStreak.lastLossAt=closedAt;lossStreak.symbols=[...lossStreak.symbols,String(symbol||'').toUpperCase()].slice(-4);
      if(gcfg.lossStreakPauseCount>0&&gcfg.lossStreakPauseMin>0&&lossStreak.count>=gcfg.lossStreakPauseCount){
        const until=Number(closedAt)+gcfg.lossStreakPauseMin*60000;
        if(until>Number(lossStreak.pauseUntil||0)){lossStreak.pauseUntil=until;lossStreak.pauseStartedAt=closedAt;}
      }
    }else if(n>0){lossStreak.count=0;lossStreak.symbols=[];}
  }
  function lossStreakPause(){
    if(!(Number(lossStreak.pauseUntil)>clock()))return null;
    return {reason:'LOSS_STREAK_PAUSE',streak:lossStreak.count,symbols:lossStreak.symbols.slice(),until:new Date(Number(lossStreak.pauseUntil)).toISOString(),
      remainingMin:Math.ceil((Number(lossStreak.pauseUntil)-clock())/60000)};
  }
  // Yeniden başlatmada soğumalar kaybolmasın: son kapanışlardan zararlı-kapanış soğuması + seri molası geri kurulur.
  function restoreCooldownsFromJournal(){
    try{
      if(typeof store?.recentJournal!=='function')return;
      const cooldownMin=Number(claudeV111.readConfig().fastLaneVetoCooldownMin)||30;
      const since=clock()-6*3600000;
      const rows=(store.recentJournal('POSITION_CLOSED',{limit:60,sinceTs:since})||[])
        .map(x=>({symbol:String(x.symbol||'').toUpperCase(),p:x.payload||{},at:Date.parse(x.payload?.closedAt||'')||Number(x.ts)||0}))
        .filter(x=>x.symbol&&x.at>0).sort((a,b)=>a.at-b.at);
      const seenKeys=new Set();
      for(const x of rows){
        if(x.p.tradeLane==='TOP3_HUNTER'||x.p.tradeLane==='ZIRVE5')continue; // R2544.56/64: own lanes, not core loss-streak inputs
        const key=x.p.closeBusinessKey||x.p.eventId||(x.symbol+'|'+x.at);if(seenKeys.has(key))continue;seenKeys.add(key);
        const net=finite(x.p.netPnl);
        noteClosedForStreak(x.symbol,net,x.at);
        if((x.p.exitType==='STOP_LOSS'||x.p.exitType==='TP1_THEN_STOP'||(net!==null&&net<0))&&x.at+cooldownMin*60000>clock()){
          reentryCooldown.set(x.symbol,{until:x.at+cooldownMin*60000,side:String(x.p.side||'').toUpperCase(),exitType:x.p.exitType||null,netPnl:net,closedAt:x.at,restored:true});
          fastLaneSeen.set('VETO|'+x.symbol,x.at+cooldownMin*60000);
        }
      }
    }catch{}
  }
  // CLAUDE_R2544_CHASE_REQUEUE: fiyatı kaçan (kovalama engellenen) sembol, taze veriyle hemen yeniden JEV'e gider.
  const fastLanePriority = new Map();
  let fastLanePreMoveOffset = 0;
  let fastLaneState = { lastTickAt:null, lastSignal:null, lastResult:null, history:[] };
  let lastDisarmReason = 'STARTUP_FAIL_CLOSED';
  let accountSummaryCache = { at:0, value:null };
  const commissionRateCache = new Map();
  let leaderAutoBusy = false;
  let lastLeaderAutoResult = null;
  let leaderAutoCandidateCursor = 0;
  let leaderAutoConsecutiveBlocked = 0;
  let leaderAutoLastTickAt = null;
  let leaderAutoLastHealthyAt = null;
  let leaderAutoLastDiagnostics = { universeCount:0, shortlistCount:0, eligibleCount:0, candidates:[] };
  const LEADER_AUTO_HEALTH_WINDOW_MS = 60 * 60 * 1000;
  const LEADER_AUTO_REANALYSIS_COOLDOWN_MS = 5 * 60 * 1000;
  let leaderAutoPickCount = 0;
  const attentionAttempts=new Map();
  let fastAttentionTurns=0;
  let currentCoverageCandidates=[];
  const coverageFirstSeen=new Map();
  const WORKER_ESCALATION_COOLDOWN_MS = 15 * 60 * 1000;
  const leaderAutoHealthStartedAt = Number.isFinite(clock()) ? clock() : Date.now();
  let leaderAutoHealthEvents = [];
  let planWorkerState = { lastReview:null, history:[] };
  let planWorkerBusy = false;
  let planWorkerCursor = 0;

  function trimLeaderAutoHealth(now = clock()) {
    const ts = Number.isFinite(now) ? now : Date.now();
    const cutoff = ts - LEADER_AUTO_HEALTH_WINDOW_MS;
    leaderAutoHealthEvents = leaderAutoHealthEvents.filter(x => Number(x?.at || 0) >= cutoff).slice(-720);
    return ts;
  }

  const officeDecisionContext=new Map();
  // CLAUDE_R2543_OBS_RISK_NUMBERS: intent'in risk sayılarını tek küçük nesnede toplar (salt gözlem).
  function intentRiskContext(intent,riskCapContext,settings){
    const n=v=>{const x=Number(v);return Number.isFinite(x)?Number(x.toFixed(6)):null;};
    return {
      equity:n(riskCapContext?.equity),
      maxRiskPctPerTrade:n(riskCapContext?.maxRiskPctPerTrade),
      riskCapQuote:n(intent?.riskCapQuote??riskCapContext?.riskCapQuote),
      riskQuote:n(intent?.riskQuote),
      stopDistancePct:n(intent?.stopDistancePct),
      estimatedLiquidationDistancePct:n(intent?.estimatedLiquidationDistancePct),
      notionalQuote:n(intent?.notionalQuote),
      marginQuote:n(intent?.requestedMarginQuote??settings?.marginQuote),
      leverage:n(intent?.requestedLeverage??settings?.leverage),
      entryPrice:n(intent?.entryPrice),
      stopPrice:n(intent?.stopPrice),
      maintenanceMarginRate:n(intent?.maintenanceMarginRate)
    };
  }

  function leaderHealthEvent(kind, data = {}) {
    const at = trimLeaderAutoHealth();
    const symbol=String(data.symbol||'');
    if(kind==='ANALYSIS')officeDecisionContext.set(symbol,{decisionId:crypto.randomUUID(),tradeLaneName:laneOf(data)});
    const event={...(officeDecisionContext.get(symbol)||{}),at,kind:String(kind||'EVENT'),...data,releaseContract:'R2542_JEV_TRADER_OFFICE'};
    if(['ANALYSIS','JEV_FINAL_AUTHORITY','EXECUTION_STAGE','TICK_RESULT','DEDUPE'].includes(kind)){
      try{store.journal('R2542_OFFICE_EVENT',symbol||null,event);}catch{}
    }
    leaderAutoHealthEvents.push(event);
    if (leaderAutoHealthEvents.length > 720) leaderAutoHealthEvents = leaderAutoHealthEvents.slice(-720);
  }

  function leaderAutoHealthSnapshot() {
    const now = trimLeaderAutoHealth();
    const ev = leaderAutoHealthEvents;
    const analyses = ev.filter(x => x.kind === 'ANALYSIS');
    const scans = ev.filter(x => x.kind === 'SCAN');
    const skips = ev.filter(x => x.kind === 'SKIP');
    const ticks = ev.filter(x => x.kind === 'TICK_RESULT');
    const executionStages = ev.filter(x => x.kind === 'EXECUTION_STAGE');
    const workerReviews = ev.filter(x => x.kind === 'WORKER_REVIEW');
    const finalAuthorityEvents = ev.filter(x => x.kind === 'JEV_FINAL_AUTHORITY');
    // CLAUDE_V111: saniyelik yeniden doğrulamalar Vision süresi ortalamasını bozmasın.
    const durations = analyses.filter(x => x.claudeRevalidated !== true && !x.claudeFastLane).map(x => Number(x.durationMs)).filter(Number.isFinite);
    const reasonCounts = new Map();
    for (const x of [...analyses,...ticks,...finalAuthorityEvents]) {
      const perEvent=new Set([
        ...(Array.isArray(x.reasons)?x.reasons:[]),
        x.reason
      ].map(r=>String(r||'').trim()).filter(Boolean));
      for(const key of perEvent)reasonCounts.set(key,(reasonCounts.get(key)||0)+1);
    }
    const topReasons=[...reasonCounts.entries()]
      .sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))
      .slice(0,6)
      .map(([reason,count])=>({reason,count}));
    const statusCount = status => analyses.filter(x => String(x.planStatus || '').toUpperCase() === status).length;
    const uniqueAnalyzedSymbols=[...new Set(analyses.map(x=>String(x.symbol||'')).filter(Boolean))];
    const latestScan=scans.at(-1) || null;
    const sovereignAnalyses=analyses.filter(x=>x.jevSovereign===true);
    const windowStart=Math.max(leaderAutoHealthStartedAt,now-LEADER_AUTO_HEALTH_WINDOW_MS);
    return {
      windowMinutes:60,
      observedMinutes:Math.max(0,Math.round((now-windowStart)/6000)/10),
      scanRuns:scans.length,
      tickResults:ticks.length,
      skippedBusy:skips.length,
      skippedPipelineBusy:skips.filter(x=>x.reason==='LEADER_AUTO_PIPELINE_BUSY').length,
      skippedExecutorBusy:skips.filter(x=>x.reason==='LEADER_AUTO_BUSY').length,
      skippedPositionReviewBusy:skips.filter(x=>x.reason==='LEADER_AUTO_BACKGROUND_BUSY').length,
      deepAnalyses:analyses.length,
      uniqueAnalyzedSymbols:uniqueAnalyzedSymbols.length,
      coverage:coverageState(currentCoverageCandidates,leaderAnalysisState.bySymbol,attentionAttempts,now,coverageFirstSeen),
      preJevQualified:analyses.filter(x=>String(x.preJevStatus||'').toUpperCase()==='QUALIFIED').length,
      sovereignPass1Calls:sovereignAnalyses.filter(x=>x.jevPass1Called===true).length,
      sovereignFinalCalls:sovereignAnalyses.filter(x=>x.jevCalled===true).length,
      sovereignLong:sovereignAnalyses.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='LONG').length,
      sovereignShort:sovereignAnalyses.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='SHORT').length,
      sovereignWait:sovereignAnalyses.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='WAIT').length,
      sovereignMarketNow:sovereignAnalyses.filter(x=>String(x.jevEntryTiming||'').toUpperCase()==='MARKET_NOW').length,
      sovereignTimingWait:sovereignAnalyses.filter(x=>String(x.jevEntryTiming||'').toUpperCase().startsWith('WAIT_')).length,
      sovereignEntryTimingCounts:(()=>{
        const m=new Map();
        for(const x of sovereignAnalyses){const k=String(x.jevEntryTiming||'UNSPECIFIED').toUpperCase();m.set(k,(m.get(k)||0)+1);}
        return [...m.entries()].sort((a,b)=>b[1]-a[1]).map(([entryTiming,count])=>({entryTiming,count}));
      })(),
      sovereignWaitReasonCounts:(()=>{
        const m=new Map();
        for(const x of sovereignAnalyses){const k=String(x.jevWaitReason||'UNSPECIFIED').toUpperCase();m.set(k,(m.get(k)||0)+1);}
        return [...m.entries()].sort((a,b)=>b[1]-a[1]).map(([waitReason,count])=>({waitReason,count}));
      })(),
      sovereignDeskStats:(()=>{
        const laneOf=x=>{
          const raw=String(x?.tradeLaneName||'').toUpperCase();
          if(raw==='5M_SCALP'||raw==='SCALP_MOMENTUM')return '5M_SCALP';
          if(raw==='15M_TRADE'||raw==='MAIN_15M')return '15M_TRADE';
          return 'UNSPECIFIED';
        };
        return ['5M_SCALP','15M_TRADE'].map(desk=>{
          const xs=sovereignAnalyses.filter(x=>laneOf(x)===desk);
          const finals=xs.filter(x=>x.jevCalled===true);
          const marketNow=finals.filter(x=>String(x.jevEntryTiming||'').toUpperCase()==='MARKET_NOW').length;
          const timingWait=finals.filter(x=>String(x.jevEntryTiming||'').toUpperCase().startsWith('WAIT_')).length;
          const timing=new Map(), reasons=new Map();
          for(const x of finals){
            const t=String(x.jevEntryTiming||'UNSPECIFIED').toUpperCase();
            const w=String(x.jevWaitReason||'UNSPECIFIED').toUpperCase();
            timing.set(t,(timing.get(t)||0)+1);
            reasons.set(w,(reasons.get(w)||0)+1);
          }
          return {
            desk,analyses:xs.length,finalCalls:finals.length,
            ordersPlaced:executionStages.filter(x=>x.stage==='ORDER_PLACED'&&laneOf(x)===desk).length,
            long:finals.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='LONG').length,
            short:finals.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='SHORT').length,
            wait:finals.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='WAIT').length,
            marketNow,timingWait,
            timingWaitRatePct:finals.length?Number((100*timingWait/finals.length).toFixed(1)):null,
            entryTimingCounts:[...timing.entries()].sort((a,b)=>b[1]-a[1]).map(([entryTiming,count])=>({entryTiming,count})),
            waitReasonCounts:[...reasons.entries()].sort((a,b)=>b[1]-a[1]).map(([waitReason,count])=>({waitReason,count}))
          };
        });
      })(),
      sovereignEvidenceRequests:sovereignAnalyses.reduce((sum,x)=>sum+Math.max(0,Number(x.jevRequestedEvidenceCount)||0),0),
      sovereignFinalTotal:sovereignAnalyses.filter(x=>x.jevCalled===true).length,
      sovereignWaitRatePct:(()=>{
        const finals=sovereignAnalyses.filter(x=>x.jevCalled===true).length;
        const waits=sovereignAnalyses.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='WAIT').length;
        return finals?Number((100*waits/finals).toFixed(1)):null;
      })(),
      sovereignTimingWaitRatePct:(()=>{
        const finals=sovereignAnalyses.filter(x=>x.jevCalled===true).length;
        const waits=sovereignAnalyses.filter(x=>String(x.jevEntryTiming||'').toUpperCase().startsWith('WAIT_')).length;
        return finals?Number((100*waits/finals).toFixed(1)):null;
      })(),
      sovereignSelectivityDiagnostic:(()=>{
        const finals=sovereignAnalyses.filter(x=>x.jevCalled===true).length;
        const waits=sovereignAnalyses.filter(x=>String(x.jevFinalAction||'').toUpperCase()==='WAIT').length;
        return finals>=5&&waits===0
          ? {code:'NO_WAIT_OBSERVED_INFO_ONLY',blocking:false,note:'Recent JEV finals contain no WAIT decisions. This is a selectivity diagnostic only and never blocks or scores JEV.'}
          : {code:'NORMAL',blocking:false};
      })(),
      jevCalled:analyses.filter(x=>x.jevCalled===true).length,
      jevVetoed:analyses.filter(x=>x.jevVeto===true).length,
      jevShadowCalled:analyses.filter(x=>x.jevShadowCalled===true).length,
      laneMain15Plans:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>x?.tradeLaneName==='MAIN_15M').length,
      laneScalpPlans:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>x?.tradeLaneName==='SCALP_MOMENTUM').length,
      laneScalpReady:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>x?.tradeLaneName==='SCALP_MOMENTUM'&&x?.scalpReady===true).length,
      laneMain15Ready:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>x?.main15Ready===true).length,
      momentumStages:(()=>{
        const m=new Map();
        for(const x of Object.values(leaderAnalysisState.bySymbol||{})){
          const k=String(x?.momentumStage||'').trim();if(k)m.set(k,(m.get(k)||0)+1);
        }
        return [...m.entries()].sort((a,b)=>b[1]-a[1]).map(([stage,count])=>({stage,count}));
      })(),
      // CLAUDE_V109 gölge ölçümleri (Office ekranı ve PDF raporu bunları okur)
      claudeV109:{
        config:claudeV109.readConfig(),
        dtWouldQualify:analyses.filter(x=>x.claudeDtWouldQualify===true).length,
        dtApplied:analyses.filter(x=>x.claudeDtApplied===true).length,
        triggerAutoSelected:analyses.filter(x=>x.claudeTriggerAutoSelected===true).length,
        numericWaitFallback:analyses.filter(x=>x.claudeNumericWait===true).length,
        jevV108Veto:analyses.filter(x=>x.jevVeto===true).length,
        jevRoleWeightedVeto:analyses.filter(x=>x.jevRoleWeightedVeto===true).length,
        jevShadowV108WouldVeto:analyses.filter(x=>x.jevShadowWouldVeto===true).length,
        jevShadowRoleWeightedWouldVeto:analyses.filter(x=>x.jevShadowRoleWeightedVeto===true).length,
        chaseBlocked:executionStages.filter(x=>x.stage==='CHASE_BLOCKED').length
      },
      // CLAUDE_V111: sayısal tetik → yeniden doğrulama → Jev; momentum scalp; runner.
      claudeV111:{
        marker:claudeV111.marker,
        config:claudeV111.readConfig(),
        dtMode:claudeV109.readConfig().deterministicTriggerMode,
        revalidationAttempts:analyses.filter(x=>x.claudeRevalidationAttempted===true).length,
        revalidated:analyses.filter(x=>x.claudeRevalidated===true).length,
        revalidationFailed:analyses.filter(x=>x.claudeRevalidationAttempted===true&&x.claudeRevalidated!==true).length,
        revalidationReasonCounts:(()=>{
          const m=new Map();
          for(const x of analyses)for(const r of Array.isArray(x.claudeRevalidationReasons)?x.claudeRevalidationReasons:[]){const k=String(r||'').split(':')[0];if(k)m.set(k,(m.get(k)||0)+1);}
          return [...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([reason,count])=>({reason,count}));
        })(),
        jevCalledAfterCode:analyses.filter(x=>x.jevCalled===true&&(x.claudeRevalidated===true||x.claudeDtApplied===true)).length,
        jevApprovedAfterCode:analyses.filter(x=>x.jevCalled===true&&x.jevVeto!==true&&(x.claudeRevalidated===true||x.claudeDtApplied===true)).length,
        momentumScalpTriggers:analyses.filter(x=>x.claudeDtLane==='SCALP_MOMENTUM').length,
        finalAuthorityApproved:finalAuthorityEvents.filter(x=>x.stage==='APPROVED').length,
        finalAuthoritySoftWarnings:finalAuthorityEvents.filter(x=>x.stage==='SOFT_WARNING').length,
        finalAuthorityHardBlocks:finalAuthorityEvents.filter(x=>x.stage==='HARD_BLOCK').length,
        finalAuthorityIntentBuilt:finalAuthorityEvents.filter(x=>x.stage==='INTENT_BUILT').length,
        finalAuthorityHardSafetyReady:finalAuthorityEvents.filter(x=>x.stage==='HARD_SAFETY_READY').length,
        runner:runnerSummary()
      },
      claudeV112:{
        marker:claudeV112.marker,
        fastLaneMode:claudeV111.readConfig().scalpFastLane,
        fastLaneSignals:ev.filter(x=>x.kind==='FAST_LANE'&&x.fastKind==='SCALP_SIGNAL').length,
        fastLaneRevalidationTriggers:ev.filter(x=>x.kind==='FAST_LANE'&&x.fastKind==='REVALIDATION').length,
        fastLaneAnalyses:analyses.filter(x=>x.claudeFastLane==='SCALP').length,
        fastLaneQualified:analyses.filter(x=>x.claudeFastLane==='SCALP'&&x.claudeFastLaneQualified===true).length,
        fastLaneJevCalled:analyses.filter(x=>x.claudeFastLane&&x.jevCalled===true).length,
        fastLaneJevApproved:analyses.filter(x=>x.claudeFastLane&&x.jevCalled===true&&x.jevVeto!==true).length,
        concurrentRevalidations:analyses.filter(x=>x.claudeFastLane==='REVALIDATION').length,
        fastLane:fastLaneSummary(),
        positionRest:positionRestStatus()
      },
      jevShadowWouldVeto:analyses.filter(x=>x.jevShadowWouldVeto===true).length,
      jevShadowReasonCounts:(()=>{
        const m=new Map();
        for(const x of analyses)for(const r of Array.isArray(x.jevShadowReasons)?x.jevShadowReasons:[]){
          const k=String(r||'').trim();if(k)m.set(k,(m.get(k)||0)+1);
        }
        return [...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([reason,count])=>({reason,count}));
      })(),
      qualified:statusCount('QUALIFIED'),
      watch:statusCount('WATCH'),
      reviewRequired:statusCount('REVIEW_REQUIRED'),
      reject:statusCount('REJECT'),
      visionUnavailable:analyses.filter(x=>x.visionUnavailable===true).length,
      intentReady:executionStages.filter(x=>x.stage==='INTENT_READY').length,
      executionResults:executionStages.filter(x=>x.stage==='EXECUTION_RESULT').length,
      ordersPlaced:executionStages.filter(x=>x.stage==='ORDER_PLACED').length,
      workerReviews:workerReviews.length,
      workerWaits:workerReviews.filter(x=>x.state==='WAIT').length,
      workerTriggers:workerReviews.filter(x=>x.state==='TRIGGERED').length,
      workerRefreshes:workerReviews.filter(x=>x.state==='REFRESH_REQUIRED').length,
      workerReasonCounts:(()=>{
        const m=new Map();
        for(const x of workerReviews){
          const k=String(x.reason||'').trim()||'UNKNOWN';
          m.set(k,(m.get(k)||0)+1);
        }
        return [...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([reason,count])=>({reason,count}));
      })(),
      workerEscalationCooldownMinutes:WORKER_ESCALATION_COOLDOWN_MS/60000,
      fullVisionAvoided:workerReviews.filter(x=>x.visionAvoided===true).length,
      workerEscalationPending:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>
        ['TRIGGERED','REFRESH_REQUIRED'].includes(String(x?.workerState||'').toUpperCase()) &&
        Number(x?.workerEscalatedAt||0)>=Number(x?.lastAnalyzedAt||0)).length,
      visionFreeQuotaFallbacks:analyses.filter(x=>x.visionFreeQuotaFallback===true).length,
      shadowPlans:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>x?.triggerValid===true).length,
      shadowTriggers:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>Number(x?.shadowTriggeredAt||0)>0).length,
      shadow15mMeasured:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>finite(x?.shadowOutcome15mPct)!==null).length,
      shadow60mMeasured:Object.values(leaderAnalysisState.bySymbol||{}).filter(x=>finite(x?.shadowOutcome60mPct)!==null).length,
      shadowAvg15mPct:(()=>{
        const xs=Object.values(leaderAnalysisState.bySymbol||{}).map(x=>finite(x?.shadowOutcome15mPct)).filter(x=>x!==null);
        return xs.length?Number((xs.reduce((a,b)=>a+b,0)/xs.length).toFixed(4)):null;
      })(),
      shadowAvg60mPct:(()=>{
        const xs=Object.values(leaderAnalysisState.bySymbol||{}).map(x=>finite(x?.shadowOutcome60mPct)).filter(x=>x!==null);
        return xs.length?Number((xs.reduce((a,b)=>a+b,0)/xs.length).toFixed(4)):null;
      })(),
      shadowEvidenceHours:(()=>{
        const xs=Object.values(leaderAnalysisState.bySymbol||{}).map(x=>Number(x?.shadowPlanAt||0)).filter(x=>x>0);
        return xs.length?Number(((now-Math.min(...xs))/3600000).toFixed(2)):0;
      })(),
      shadowReady24h:(()=>{
        const xs=Object.values(leaderAnalysisState.bySymbol||{}).map(x=>Number(x?.shadowPlanAt||0)).filter(x=>x>0);
        const hours=xs.length?(now-Math.min(...xs))/3600000:0;
        return hours>=24&&Object.values(leaderAnalysisState.bySymbol||{}).some(x=>finite(x?.shadowOutcome60mPct)!==null);
      })(),
      avgVisionBatchSize:(()=>{
        const xs=analyses.map(x=>Number(x.visionBatchSize)).filter(x=>Number.isFinite(x)&&x>0);
        return xs.length?Number((xs.reduce((a,b)=>a+b,0)/xs.length).toFixed(2)):null;
      })(),
      avgAnalysisMs:durations.length?Math.round(durations.reduce((a,b)=>a+b,0)/durations.length):null,
      lastAnalysisAt:analyses.length?new Date(analyses.at(-1).at).toISOString():null,
      lastQualifiedAt:(analyses.filter(x=>String(x.planStatus||'').toUpperCase()==='QUALIFIED').at(-1)?.at)
        ? new Date(analyses.filter(x=>String(x.planStatus||'').toUpperCase()==='QUALIFIED').at(-1).at).toISOString()
        : null,
      latestUniverseCount:latestScan?.universeCount ?? leaderAutoLastDiagnostics.universeCount ?? 0,
      latestLightweightUniverseCount:leaderAutoLastDiagnostics.lightweightUniverseCount ?? 0,
      latestShortlistCount:latestScan?.shortlistCount ?? leaderAutoLastDiagnostics.shortlistCount ?? 0,
      latestEligibleCount:latestScan?.eligibleCount ?? leaderAutoLastDiagnostics.eligibleCount ?? 0,
      topReasons
    };
  }

  function pickLeaderCandidate(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return {candidate:null,index:-1,reason:'NO_CANDIDATE'};
    const now=Number.isFinite(clock()) ? clock() : Date.now();
    // A cheap worker may detect that an existing WATCH plan has triggered or
    // needs structural refresh while local Vision is busy on another symbol.
    // That escalation gets the next full-9TF slot; workers themselves never qualify.
    let index=candidates.findIndex(c=>{
      const row=leaderAnalysisState.bySymbol?.[String(c?.symbol || '').toUpperCase()];
      const lastAnalyzed=Number(row?.lastAnalyzedAt||0);
      const pending=['TRIGGERED','REFRESH_REQUIRED'].includes(String(row?.workerState || '').toUpperCase()) &&
        Number(row?.workerEscalatedAt||0)>=lastAnalyzed;
      // CLAUDE_V109_ESCALATION_ATTEMPT_COOLDOWN: tam 9TF analizi hata verirse lastAnalyzedAt
      // güncellenmiyor; ChatGPT v109'da aynı sembol her tick önceliği yeniden alıyordu.
      const attemptAt=Number(row?.workerEscalationAttemptAt||0);
      const recentFailedAttempt=attemptAt>0&&attemptAt>=Number(row?.workerEscalatedAt||0)&&now-attemptAt<LEADER_AUTO_REANALYSIS_COOLDOWN_MS;
      // CLAUDE_V111: hızlı yeniden doğrulama Vision harcamaz → 5 dk yeniden analiz soğuması gerekmez.
      // Yalnız BINDING modda ve saklanan plan ön kontrolü geçerse (inceleme bulgusu #2).
      let cheapReval=false;
      if(pending&&claudeV109.readConfig().deterministicTriggerMode==='BINDING'){
        const ri=claudeV111.revalidationIntent(row,{now});
        if(ri){
          let stored=null;
          try{stored=typeof store?.latestJournal==='function'?store.latestJournal('PLAN',String(c?.symbol||'').toUpperCase()):null;}catch{stored=null;}
          cheapReval=claudeV111.revalidationPrecheck({stored,intent:ri,now}).ok===true;
        }
      }
      return pending && !recentFailedAttempt && (cheapReval || !lastAnalyzed || now-lastAnalyzed>=LEADER_AUTO_REANALYSIS_COOLDOWN_MS);
    });
    if(index>=0){
      const candidate=candidates[index];
      const escRow=leaderAnalysisState.bySymbol?.[String(candidate?.symbol || '').toUpperCase()];
      if(escRow){
        escRow.workerEscalationAttemptAt=now;
        escRow.workerEscalationAttempts=Number(escRow.workerEscalationAttempts||0)+1;
      }
      leaderAutoCandidateCursor=(index+1)%candidates.length;
      return {candidate,index,reason:'WORKER_ESCALATION_PRIORITY'};
    }
    // Coverage-first within the existing scanner priority order: a never-analyzed
    // or stale candidate is selected before repeating a recently analyzed one.
    // This avoids repeatedly spending 9TF Vision time on the same symbol while
    // keeping scanner ordering authoritative.
    // CLAUDE_R2544_15_PRIORITY_COVERAGE: 3 seçimin 2'si ÖNCELİK sırasında ilk bayat/yeni adayı alır (merdivenin ilk 3'ü,
    // erken teşhis ve erken ilgi 5 dk'dan eski analizle beklemesin); 3'üncüsü imleçle bütün listeyi dolaşır (ilk 24 aç kalmaz).
    leaderAutoPickCount=(leaderAutoPickCount+1)%3;
    const priorityTurn=leaderAutoPickCount!==0;
    const picked=pickFreshAttention(candidates,{history:leaderAnalysisState.bySymbol,attempts:attentionAttempts,seen:fastLaneSeen,now,cooldownMs:LEADER_AUTO_REANALYSIS_COOLDOWN_MS},priorityTurn);
    if(!picked.candidate){
      if(pipeline?.sovereignFlow===true)return picked;
      // Preserve legacy Vision refresh behavior. R40 scheduling targets the
      // active JEV sovereign path; legacy audit fixtures can still refresh.
      index=leaderAutoCandidateCursor%candidates.length;
      leaderAutoCandidateCursor=(index+1)%candidates.length;
      return {candidate:candidates[index],index,reason:'ROUND_ROBIN_RECENT_SET'};
    }
    const {candidate,reason}=picked;index=picked.index;
    if(!priorityTurn)leaderAutoCandidateCursor=(index+1)%candidates.length;
    return {candidate,index,reason};
  }
  let positionReviewBusy = false;
  let positionReviewCursor = 0;
  let positionManagerState = { lastReview:null, history:[], lastTickAt:null, lastError:null };
  const leaderAutoFile = path.join(root, 'config', 'leader-auto.json');
  const leaderAnalysisFile = path.join(root, 'data', 'leader-analysis-state.json');
  const LEADER_ANALYSIS_VERSION = 1;
  const LEADER_ANALYSIS_MAX_TRACKS = 24;
  const LEADER_ANALYSIS_RETENTION_MS = 24 * 60 * 60 * 1000;
  let lifecycleMigrationNeeded = false;
  let leaderAnalysisState = readLeaderAnalysisState();
  if (lifecycleMigrationNeeded) writeLeaderAnalysisState();

  function newLeaderSetupId(symbol, side) {
    return 'LHSET:'+symbol+':'+(side || 'NONE')+':'+clock().toString(36)+':'+crypto.randomBytes(6).toString('hex');
  }

  function lineageMismatch(row, symbol, side) {
    const parts=String(row?.setupId || '').split(':');
    return parts[0] !== 'LHSET' || parts[1] !== symbol || parts[2] !== side;
  }

  function emptyLeaderAnalysisState() {
    return { version:LEADER_ANALYSIS_VERSION, updatedAt:0, cursor:0, bySymbol:{} };
  }

  function readLeaderAnalysisState() {
    try {
      if (!fs.existsSync(leaderAnalysisFile)) return emptyLeaderAnalysisState();
      const raw=JSON.parse(fs.readFileSync(leaderAnalysisFile,'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyLeaderAnalysisState();
      const bySymbol=raw.bySymbol && typeof raw.bySymbol === 'object' && !Array.isArray(raw.bySymbol) ? raw.bySymbol : {};
      for (const [symbol,row] of Object.entries(bySymbol)) {
        if (!row || row.state === 'ACTIVE' || !['LONG','SHORT'].includes(row.side) || !lineageMismatch(row,symbol,row.side)) continue;
        row.previousSetupId=row.setupId || null;
        row.setupId=newLeaderSetupId(symbol,row.side);
        row.state=row.state === 'INVALIDATED' ? 'INVALIDATED' : 'WATCH';
        row.planStatus='REVIEW_REQUIRED';
        row.planReason='LINEAGE_MIGRATION_REQUIRES_REANALYSIS';
        row.executionEligibleNow=false;
        row.eligibilityReason='LINEAGE_MIGRATION_REQUIRES_REANALYSIS';
        row.lineageSideChanged=true;
        lifecycleMigrationNeeded=true;
      }
      return {
        version:LEADER_ANALYSIS_VERSION,
        updatedAt:Number(raw.updatedAt || 0),
        cursor:Number.isInteger(raw.cursor) && raw.cursor >= 0 ? raw.cursor : 0,
        bySymbol
      };
    } catch {
      return emptyLeaderAnalysisState();
    }
  }

  function writeLeaderAnalysisState() {
    const now=clock();
    const rows=Object.entries(leaderAnalysisState.bySymbol || {})
      .filter(([symbol,row]) => /^[A-Z0-9]{1,28}USDT$/.test(symbol) && row && typeof row === 'object')
      .filter(([,row]) => {
        const last=Number(row.lastAnalyzedAt || row.detectedAt || 0);
        return !last || !Number.isFinite(now) || now-last <= LEADER_ANALYSIS_RETENTION_MS || row.state === 'ACTIVE';
      })
      // CLAUDE_V113: açık (ACTIVE) pozisyon satırları kapasite sınırında asla düşmez (sonuç defteri).
      .sort((a,b) => (Number(b[1].state === 'ACTIVE') - Number(a[1].state === 'ACTIVE')) ||
        (Number(b[1].lastAnalyzedAt || b[1].detectedAt || 0) - Number(a[1].lastAnalyzedAt || a[1].detectedAt || 0)))
      .slice(0,LEADER_ANALYSIS_MAX_TRACKS);
    leaderAnalysisState.bySymbol=Object.fromEntries(rows);
    leaderAnalysisState.updatedAt=Number.isFinite(now) ? now : Date.now();
    fs.mkdirSync(path.dirname(leaderAnalysisFile),{recursive:true});
    const tmp=leaderAnalysisFile+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(leaderAnalysisState,null,2),{encoding:'utf8',mode:0o600});
    fs.renameSync(tmp,leaderAnalysisFile);
  }

  function markLeaderEligibility(symbol, eligible, detail = '') {
    const key=String(symbol || '').trim().toUpperCase();
    const row=leaderAnalysisState.bySymbol?.[key];
    if (!row || typeof row !== 'object') return null;
    row.executionEligibleNow=eligible === true;
    row.lastEligibilityCheckAt=clock();
    row.eligibilityReason=eligible === true ? null : String(detail || 'NOT_EXECUTION_ELIGIBLE_NOW').slice(0,160);
    leaderAnalysisState.bySymbol[key]=row;
    writeLeaderAnalysisState();
    return row;
  }

  function reconcileLeaderEligibility(rawCandidates, allowLong, allowShort) {
    const current=new Map();
    for (const c of Array.isArray(rawCandidates) ? rawCandidates : []) {
      const symbol=String(c?.symbol || '').trim().toUpperCase();
      if (symbol) current.set(symbol,c);
    }
    let changed=false;
    const now=clock();
    for (const [symbol,row] of Object.entries(leaderAnalysisState.bySymbol || {})) {
      if (!row || typeof row !== 'object') continue;
      const c=current.get(symbol);
      const e=c ? executionEligibility(c) : null;
      const side=String(c?.side || row?.side || '').toUpperCase();
      const directionAllowed=(side === 'LONG' && allowLong) || (side === 'SHORT' && allowShort);
      const sovereignFlow=pipeline?.sovereignFlow===true;
      const eligibleNow=sovereignFlow
        ? Boolean(c && /^[A-Z0-9]{1,28}USDT$/.test(String(c?.symbol||'').toUpperCase()))
        : Boolean(c && e?.eligible === true && directionAllowed);
      if (!eligibleNow) {
        row.executionEligibleNow=false;
        row.lastEligibilityCheckAt=now;
        row.eligibilityReason=c
          ? (sovereignFlow ? 'INVALID_ATTENTION_SYMBOL' : (directionAllowed ? ((e?.reasons || [])[0] || 'NOT_EXECUTION_ELIGIBLE_NOW') : 'DIRECTION_DISABLED'))
          : 'NOT_IN_CURRENT_DEEP_SHORTLIST';
        changed=true;
      } else {
        if (row.executionEligibleNow !== true || row.eligibilityReason) changed=true;
        row.executionEligibleNow=true;
        row.lastEligibilityCheckAt=now;
        row.eligibilityReason=null;
      }
      leaderAnalysisState.bySymbol[symbol]=row;
    }
    if (changed) writeLeaderAnalysisState();
  }

  function journalLeaderLifecycle(symbol, previousState, nextState, row, detail = null) {
    if (previousState === nextState && !detail) return;
    try {
      store.journal('LEADER_LIFECYCLE', symbol, {
        previousState:previousState || null,
        state:nextState,
        side:row?.side || null,
        setupId:row?.setupId || null,
        planStatus:row?.planStatus || null,
        originTF:row?.originTF || null,
        ownerTF:row?.ownerTF || null,
        tradeLaneName:row?.tradeLaneName || null,
        momentumStage:row?.momentumStage || null,
        momentumLadder:Array.isArray(row?.momentumLadder)?row.momentumLadder:[],
        rebaseCount:Number(row?.rebaseCount || 0),
        invalidationCount:Number(row?.invalidationCount || 0),
        detail:detail ? String(detail).slice(0,240) : null
      });
    } catch {}
  }

  function bestTrackedSide(unified, fallbackSide) {
    const score = side => {
      const p=unified?.opportunityPaths?.[side];
      const rows=Array.isArray(p?.continuity) ? p.continuity.filter(x => x?.immediateEligible === true) : [];
      return rows.reduce((sum,x) => sum + (finite(x?.score) || 0),0) + rows.length*100;
    };
    const l=score('LONG'), sh=score('SHORT');
    if (l > sh && l > 0) return 'LONG';
    if (sh > l && sh > 0) return 'SHORT';
    return ['LONG','SHORT'].includes(String(fallbackSide||'').toUpperCase()) ? String(fallbackSide).toUpperCase() : null;
  }

  function upsertLeaderLifecycle(candidate, advisory, forcedState = null, detail = null) {
    const symbol=String(candidate?.symbol || advisory?.symbol || '').toUpperCase();
    if (!/^[A-Z0-9]{1,28}USDT$/.test(symbol)) return null;
    const now=clock();
    const old=leaderAnalysisState.bySymbol?.[symbol] || null;
    const oldState=String(old?.state || '');
    const oldSide=String(old?.side || '').toUpperCase();
    const plan=advisory?.plan || {};
    const planStatus=String(plan.status || '').toUpperCase();
    const requestedSide=String(plan.side || candidate?.side || old?.side || '').toUpperCase();
    const proposedSide=['LONG','SHORT'].includes(requestedSide) ? requestedSide : bestTrackedSide(advisory?.unifiedContext, old?.side);
    // ACTIVE tracks the exchange-authoritative position direction. Analysis must
    // never silently flip its lineage side. Non-active tracked ideas may change
    // direction, but that direction change must start a new setupId.
    const side=oldState === 'ACTIVE' && ['LONG','SHORT'].includes(oldSide) ? oldSide : proposedSide;
    const sideChanged=Boolean(old && ['LONG','SHORT'].includes(oldSide) && ['LONG','SHORT'].includes(side) && oldSide !== side);
    const stillOpportunity=Boolean(
      side && Array.isArray(advisory?.unifiedContext?.opportunityPaths?.[side]?.continuity) &&
      advisory.unifiedContext.opportunityPaths[side].continuity.length
    );
    let nextState=forcedState;
    if (!nextState) {
      if (!old) nextState='DETECTED';
      if (planStatus === 'QUALIFIED') nextState=oldState === 'INVALIDATED' ? 'REBASE' : 'ARMED';
      else if (planStatus === 'WATCH') nextState=oldState === 'INVALIDATED' ? 'REBASE' : 'WATCH';
      else if (planStatus === 'REJECT') nextState='INVALIDATED';
      else if (planStatus === 'REVIEW_REQUIRED') {
        // A fresh fail-closed review must never leave an old ARMED/ENTERABLE badge visible.
        // ACTIVE remains exchange-authoritative and INVALIDATED is terminal until a real
        // opportunity rebase occurs.
        if (oldState === 'ACTIVE') nextState='ACTIVE';
        else if (oldState === 'INVALIDATED') nextState='INVALIDATED';
        else nextState='WATCH';
      } else if (!nextState) nextState=oldState || 'DETECTED';
    }

    if (oldState === 'ACTIVE') nextState='ACTIVE';
    let rebaseCount=Number(old?.rebaseCount || 0);
    let invalidationCount=Number(old?.invalidationCount || 0);
    if (nextState === 'INVALIDATED' && oldState !== 'INVALIDATED') invalidationCount += 1;
    if (nextState === 'REBASE' && oldState !== 'REBASE') rebaseCount += 1;
    const setupChanged=oldState !== 'ACTIVE' && (sideChanged || nextState === 'REBASE' || lineageMismatch(old,symbol,side));
    const nextTriggerId=String(plan.triggerSpec?.triggerLevelId || plan.triggerLevelId || old?.triggerLevelId || '');
    const nextTriggerTf=String(plan.triggerSpec?.tf || plan.triggerTF || old?.triggerTF || '');
    const triggerChanged=Boolean(old && (
      (old.triggerLevelId&&nextTriggerId&&String(old.triggerLevelId)!==nextTriggerId) ||
      (old.triggerTF&&nextTriggerTf&&String(old.triggerTF)!==nextTriggerTf)
    ));
    const resetShadow=setupChanged||triggerChanged;
    const setupId=setupChanged
      ? newLeaderSetupId(symbol,side)
      : old.setupId;

    const row={
      symbol,
      side,
      state:nextState,
      setupId,
      detectedAt:Number(old?.detectedAt || (Number.isFinite(now)?now:Date.now())),
      lastAnalyzedAt:Number.isFinite(now)?now:Date.now(),
      lastStateChangeAt:nextState !== oldState ? (Number.isFinite(now)?now:Date.now()) : Number(old?.lastStateChangeAt || old?.detectedAt || 0),
      planStatus:planStatus || String(old?.planStatus || ''),
      originTF:String(plan.originTF || old?.originTF || ''),
      ownerTF:String(plan.ownerTF || old?.ownerTF || ''),
      jevSovereign:plan?.jevSovereign===true || old?.jevSovereign===true,
      tradeLaneName:String(plan?.jevSovereign===true ? (plan?.lane||'') : (plan?.tradeLane?.name || old?.tradeLaneName || '')),
      momentumStage:String(plan?.jevSovereign===true ? 'JEV_FINAL' : (plan?.tradeLane?.stage || old?.momentumStage || '')),
      momentumLadder:plan?.jevSovereign===true?[]:(Array.isArray(plan?.tradeLane?.momentumLadder)?plan.tradeLane.momentumLadder.slice(0,9):(Array.isArray(old?.momentumLadder)?old.momentumLadder.slice(0,9):[])),
      scalpAlignedCount:plan?.jevSovereign===true?0:Number(plan?.tradeLane?.lowerAlignedCount ?? old?.scalpAlignedCount ?? 0),
      scalpReady:plan?.jevSovereign===true?(planStatus==='QUALIFIED'&&plan?.lane==='5M_SCALP'):(plan?.tradeLane?.scalpReady===true || (advisory==null&&old?.scalpReady===true)),
      main15Ready:plan?.jevSovereign===true?(planStatus==='QUALIFIED'&&plan?.lane==='15M_TRADE'):(plan?.tradeLane?.main15Ready===true || (advisory==null&&old?.main15Ready===true)),
      hard15mVeto:plan?.jevSovereign===true?false:plan?.tradeLane?.hard15mVeto===true,
      setup:String(plan.setup || old?.setup || ''),
      waitFor:String(plan.waitFor || old?.waitFor || ''),
      waitReason:plan.waitReason||plan.jevDecision?.waitReason||null,
      releaseContract:plan.releaseContract||old?.releaseContract||null,
      triggerLevelId:String(plan.triggerSpec?.triggerLevelId || plan.triggerLevelId || old?.triggerLevelId || ''),
      triggerTF:String(plan.triggerSpec?.tf || plan.triggerTF || old?.triggerTF || ''),
      triggerPrice:finite(plan.triggerSpec?.triggerPrice ?? old?.triggerPrice),
      invalidationLevelId:String(plan.triggerSpec?.invalidationLevelId || plan.invalidationLevelId || old?.invalidationLevelId || ''),
      invalidationPrice:finite(plan.triggerSpec?.invalidationPrice ?? old?.invalidationPrice),
      triggerValid:plan.triggerSpec?.valid===true || (advisory==null&&old?.triggerValid===true),
      triggerClosedPrice:finite(plan.triggerSpec?.closedPrice ?? old?.triggerClosedPrice),
      triggerWasSatisfied:plan.triggerSpec?.triggered===true,
      shadowPlanAt:(plan.triggerSpec?.valid===true)
        ? (resetShadow ? now : Number(old?.shadowPlanAt||now))
        : Number(old?.shadowPlanAt||0)||null,
      shadowTriggeredAt:resetShadow?null:(Number(old?.shadowTriggeredAt||0)||null),
      shadowEntryPrice:resetShadow?null:finite(old?.shadowEntryPrice),
      shadowOutcome15mPct:resetShadow?null:finite(old?.shadowOutcome15mPct),
      shadowOutcome15mAt:resetShadow?null:(Number(old?.shadowOutcome15mAt||0)||null),
      shadowOutcome60mPct:resetShadow?null:finite(old?.shadowOutcome60mPct),
      shadowOutcome60mAt:resetShadow?null:(Number(old?.shadowOutcome60mAt||0)||null),
      why:String(plan.why || old?.why || ''),
      riskNote:String(plan.riskNote || old?.riskNote || ''),
      planReason:String(advisory ? (plan.reason || '') : (old?.planReason || '')),
      confidence:advisory ? finite(plan.confidence) : finite(old?.confidence),
      visionAttached:Number(advisory ? (advisory.vision?.attached ?? advisory.committee?.vision?.attached ?? 0) : (old?.visionAttached || 0)),
      visionRequired:Number(advisory?.vision?.required || old?.visionRequired || 9),
      executionEligibleNow:typeof old?.executionEligibleNow === 'boolean' ? old.executionEligibleNow : undefined,
      lastEligibilityCheckAt:Number(old?.lastEligibilityCheckAt || 0) || null,
      eligibilityReason:old?.eligibilityReason || null,
      stillOpportunity,
      reanalysisEligible:nextState !== 'ACTIVE' && (nextState !== 'INVALIDATED' || stillOpportunity),
      rebaseCount,
      invalidationCount,
      lineageSideChanged:sideChanged,
      previousSetupId:sideChanged && old?.setupId ? old.setupId : (old?.previousSetupId || null),
      lastDetail:detail ? String(detail).slice(0,240) : null
    };
    // CLAUDE_V113_OUTCOME_LEDGER: açık pozisyonun yürütme alanları yeniden analizde silinmez (sonuç/R hesabı).
    if (oldState === 'ACTIVE' && old) {
      for (const k of ['entryPrice','quantity','stopPrice','takeProfit1','takeProfit2','takeProfit3','activeAt','entryOrderAt','entryContext','lastPositionReview','closeMissCount','closeDetectedAt'])
        if (old[k] !== undefined && row[k] === undefined) row[k]=old[k];
    }
    if (!leaderAnalysisState.bySymbol || typeof leaderAnalysisState.bySymbol !== 'object') leaderAnalysisState.bySymbol={};
    leaderAnalysisState.bySymbol[symbol]=row;
    writeLeaderAnalysisState();
    journalLeaderLifecycle(symbol,oldState,nextState,row,detail);
    return row;
  }

  function workerEligible(row) {
    if(!row||typeof row!=='object')return false;
    const state=String(row.state||'').toUpperCase();
    const planStatus=String(row.planStatus||'').toUpperCase();
    const wait=String(row.waitFor||'').trim().toUpperCase();
    const workerState=String(row.workerState||'').toUpperCase();
    const escalatedAt=Number(row.workerEscalatedAt||0);
    const analyzedAt=Number(row.lastAnalyzedAt||0);
    // V108_WORKER_ESCALATION_LATCH: once a cheap worker requests a full 9TF
    // refresh/trigger, do not re-run that same worker every 30 seconds. The latch
    // clears only after a newer full 9TF analysis registers a fresh WATCH plan.
    const unresolvedEscalation=['TRIGGERED','REFRESH_REQUIRED'].includes(workerState) &&
      escalatedAt>0 && escalatedAt>=analyzedAt;
    return !unresolvedEscalation &&
      row.reanalysisEligible===true &&
      state!=='ACTIVE' &&
      ['WATCH','REBASE','DETECTED'].includes(state) &&
      planStatus==='WATCH' &&
      (row.triggerValid===true || !isNonConcreteWait(wait)) &&
      ['LONG','SHORT'].includes(String(row.side||'').toUpperCase());
  }

  function activatePlanWorker(symbol, detail='VISION_WATCH_REGISTERED') {
    const key=String(symbol||'').trim().toUpperCase();
    const row=leaderAnalysisState.bySymbol?.[key];
    if(!workerEligible(row))return row||null;
    row.workerState='WAIT';
    row.workerPlanAt=clock();
    row.workerEscalatedAt=null;
    row.lastWorkerCheckAt=Number(row.lastWorkerCheckAt||0)||null;
    row.workerChecks=Number(row.workerChecks||0);
    row.workerVisionAvoided=Number(row.workerVisionAvoided||0);
    row.workerReason=detail;
    row.workerSource=row.tradeLaneName==='SCALP_MOMENTUM'?'SCALP_MOMENTUM_PLAN':'VISION_PLAN';
    row.workerRecheckTFs=[...new Set([row.originTF,row.ownerTF].map(x=>String(x||'').toLowerCase()).filter(x=>planWorkers.FRAMES.includes(x)))];
    leaderAnalysisState.bySymbol[key]=row;
    writeLeaderAnalysisState();
    return row;
  }

  function finishPlanWorker(symbol, detail='FULL_9TF_COMPLETED') {
    const key=String(symbol||'').trim().toUpperCase();
    const row=leaderAnalysisState.bySymbol?.[key];
    if(!row)return null;
    row.workerState='DONE';
    row.workerEscalatedAt=null;
    row.workerReason=detail;
    row.workerSource='FULL_9TF';
    row.lastWorkerCheckAt=clock();
    leaderAnalysisState.bySymbol[key]=row;
    writeLeaderAnalysisState();
    return row;
  }

  async function workerUnifiedContext(candidate) {
    if(!market||typeof market.symbolContext!=='function'||typeof market.globalContext!=='function'||typeof pipeline?.buildUnifiedContext!=='function')return null;
    const symbol=String(candidate?.symbol||'').toUpperCase();
    if(!/^[A-Z0-9]{1,28}USDT$/.test(symbol))return null;
    const [sym,global]=await Promise.all([market.symbolContext(symbol),market.globalContext()]);
    return pipeline.buildUnifiedContext({symbol:sym,global,candidate,now:clock()});
  }

  async function reviewTrackedPlan(candidate, scan) {
    const key=String(candidate?.symbol||'').trim().toUpperCase();
    const tracked=leaderAnalysisState.bySymbol?.[key];
    if(!workerEligible(tracked))return {handled:false,state:'NOT_ELIGIBLE'};
    let unified=null;
    try{unified=await workerUnifiedContext(candidate);}catch{}
    const deterministic=planWorkers.deterministicGuard({tracked,candidate,unified,now:clock()});
    let router=null,openRouter=null;

    if(deterministic.state==='REVIEW'){
      const workerRole=String(tracked.tradeLaneName||'').includes('SCALP')||tracked.ownerTF==='5m'?'SCALP':'STRUCTURE';
      const prompt=planWorkers.buildWorkerPrompt({tracked,candidate,unified,role:workerRole});
      try{
        const out=await committee({
          role:workerRole,
          freeOnly:true,
          system:'JEV PLAN WORKER. Text-only evidence watcher. Never QUALIFY, never place orders, never invent missing market facts. Return exactly the requested WORKER_* schema.',
          prompt
        });
        router=planWorkers.parseWorkerDecision(out?.text||out?.analysts?.[0]?.text||'');
        router.model=String(out?.model||'');
        router.mode=String(out?.mode||'');
      }catch(e){
        router={ok:false,state:'WAIT',reason:'WORKER_9ROUTER_UNAVAILABLE',detail:String(e?.message||e).slice(0,180),recheckTFs:[]};
      }

      // Routine WAIT checks stay on free 9Router. OpenRouter's free router is
      // summoned only when 9Router sees a trigger/refresh, reducing rate-limit load.
      if(router?.ok&&router.state==='TRIGGERED'&&freeWorker&&typeof freeWorker.review==='function'){
        try{
          const out=await freeWorker.review({
            role:workerRole,
            system:'You are a free second-opinion plan watcher. You cannot qualify or place an order. Return only WORKER_STATE, CONFIDENCE, REASON, RECHECK_TFS.',
            prompt,validate:text=>planWorkers.parseWorkerDecision(text)?.ok===true
          });
          if(out?.ok){
            openRouter=planWorkers.parseWorkerDecision(out.text);
            openRouter.model=String(out.model||'openrouter/free');
          }else{
            openRouter={ok:false,state:'WAIT',reason:String(out?.reason||'OPENROUTER_FREE_WORKER_UNAVAILABLE'),recheckTFs:[]};
          }
        }catch(e){
          openRouter={ok:false,state:'WAIT',reason:'OPENROUTER_FREE_WORKER_UNAVAILABLE',detail:String(e?.message||e).slice(0,180),recheckTFs:[]};
        }
      }
    }

    let decision=planWorkers.combineWorkerReviews({deterministic,router,openRouter});
    const now=clock();
    const lastEscalatedAt=Number(tracked.workerLastEscalationAt||0);
    if(['TRIGGERED','REFRESH_REQUIRED'].includes(String(decision?.state||'').toUpperCase()) &&
       lastEscalatedAt>0 && now-lastEscalatedAt<WORKER_ESCALATION_COOLDOWN_MS){
      decision={
        state:'WAIT',
        source:'ESCALATION_COOLDOWN',
        reason:'WORKER_ESCALATION_COOLDOWN',
        recheckTFs:Array.isArray(decision?.recheckTFs)?decision.recheckTFs:[],
        confidence:decision?.confidence??null
      };
    }
    tracked.lastWorkerCheckAt=now;
    tracked.workerChecks=Number(tracked.workerChecks||0)+1;
    tracked.workerState=decision.state;
    tracked.workerReason=String(decision.reason||'').slice(0,360);
    tracked.workerSource=decision.source||null;
    tracked.workerConfidence=finite(decision.confidence);
    tracked.workerRecheckTFs=Array.isArray(decision.recheckTFs)?decision.recheckTFs.slice(0,9):[];
    tracked.workerRouterModel=router?.model||null;
    tracked.workerOpenRouterModel=openRouter?.model||null;
    if(decision.state==='WAIT'){
      tracked.workerVisionAvoided=Number(tracked.workerVisionAvoided||0)+1;
      tracked.workerEscalatedAt=null;
    }else if(['TRIGGERED','REFRESH_REQUIRED'].includes(decision.state)){
      tracked.workerEscalatedAt=now;
      tracked.workerLastEscalationAt=now;
    }
    if(decision.state==='TRIGGERED'&&deterministic?.numericTrigger===true&&!Number(tracked.shadowTriggeredAt||0)){
      tracked.shadowTriggeredAt=now;
      tracked.shadowEntryPrice=finite(deterministic.closedPrice)??finite(tracked.triggerPrice);
      tracked.shadowTriggerReason=String(decision.reason||'WORKER_NUMERIC_TRIGGER_CLOSED');
      try{store.journal('SHADOW_TRIGGER',key,{side:tracked.side,triggerTF:tracked.triggerTF,triggerLevelId:tracked.triggerLevelId,triggerPrice:tracked.triggerPrice,entryPrice:tracked.shadowEntryPrice,triggeredAt:now,execution:'ADVISORY_ONLY'});}catch{}
      leaderHealthEvent('SHADOW_TRIGGER',{symbol:key,side:tracked.side,triggerTF:tracked.triggerTF,entryPrice:tracked.shadowEntryPrice});
    }
    leaderAnalysisState.bySymbol[key]=tracked;
    writeLeaderAnalysisState();

    const review={
      symbol:key,
      side:tracked.side,
      checkedAt:new Date(now).toISOString(),
      state:decision.state,
      source:decision.source||null,
      reason:tracked.workerReason,
      confidence:tracked.workerConfidence,
      recheckTFs:tracked.workerRecheckTFs,
      router:{ok:router?.ok===true,model:router?.model||null,state:router?.state||null},
      openRouter:{called:Boolean(openRouter),ok:openRouter?.ok===true,model:openRouter?.model||null,state:openRouter?.state||null},
      numericTrigger:deterministic?.numericTrigger===true,
      tradeLaneName:tracked.tradeLaneName||deterministic?.tradeLane?.name||null,
      momentumStage:deterministic?.tradeLane?.stage||tracked.momentumStage||null,
      scalpAlignedCount:Number(deterministic?.tradeLane?.lowerAlignedCount??tracked.scalpAlignedCount??0),
      scalpReady:deterministic?.tradeLane?.scalpReady===true||tracked.scalpReady===true,
      main15Ready:deterministic?.tradeLane?.main15Ready===true||tracked.main15Ready===true,
      triggerTF:tracked.triggerTF||null,
      triggerLevelId:tracked.triggerLevelId||null,
      triggerPrice:finite(tracked.triggerPrice),
      triggerClosedPrice:finite(deterministic?.closedPrice),
      invalidationLevelId:tracked.invalidationLevelId||null,
      invalidationPrice:finite(tracked.invalidationPrice),
      full9TfRequired:decision.state!=='WAIT',
      visionAvoided:decision.state==='WAIT',
      execution:'ADVISORY_ONLY',
      orderPlaced:false
    };
    planWorkerState.lastReview=review;
    planWorkerState.history=[review,...planWorkerState.history].slice(0,12);
    leaderHealthEvent('WORKER_REVIEW',{
      symbol:key,state:decision.state,source:decision.source||null,
      visionAvoided:decision.state==='WAIT',reason:tracked.workerReason
    });
    try{store.journal('PLAN_WORKER_REVIEW',key,review);}catch{}
    return {handled:true,...review,unified};
  }

  function workerCandidateFromScan(scan, tracked) {
    const symbol=String(tracked?.symbol||'').toUpperCase();
    const pools=[
      scan?.leaders,scan?.leaderHunters,scan?.top3Approach,scan?.top10Approach,
      scan?.earlyTop5,scan?.earlyExpansion,scan?.gainerCandidates,
      scan?.accumulationCandidates,scan?.attentionCandidates
    ];
    for(const pool of pools){
      const hit=Array.isArray(pool)?pool.find(x=>String(x?.symbol||'').toUpperCase()===symbol):null;
      if(hit)return hit;
    }
    return {symbol,side:tracked?.side||null,deepScanReason:'TRACKED_PLAN_WORKER'};
  }

  async function planWorkerTick() {
    if(fiboInst?.tekMi?.()===true)return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'}; // R2544.373
    if(positionReviewBusy||hasPendingUrgentReview())return {ok:true,skipped:true,reason:'URGENT_POSITION_REVIEW_PRIORITY'};
    // R2.5.3.2 JEV SOVEREIGN: legacy autonomous plan workers are disabled.
    // Workers run only when JEV PASS-1 explicitly requests evidence.
    if(pipeline?.sovereignFlow===true)return {ok:true,skipped:true,reason:'JEV_SOVEREIGN_WORKERS_ON_DEMAND'};
    if(planWorkerBusy)return {ok:true,skipped:true,reason:'PLAN_WORKER_BUSY'};
    const cfg=readLeaderAutoConfig();
    if(!cfg.ok||cfg.config?.enabled!==true)return {ok:true,skipped:true,reason:'PLAN_WORKER_AUTO_DISABLED'};
    if(await positionSlotsFull(cfg.config.maxOpenPositions))return {ok:true,skipped:true,reason:'PLAN_WORKER_REST_POSITIONS_FULL'};
    const rows=Object.values(leaderAnalysisState.bySymbol||{})
      .filter(workerEligible)
      .sort((a,b)=>Number(a.lastWorkerCheckAt||0)-Number(b.lastWorkerCheckAt||0));
    if(!rows.length)return {ok:true,skipped:true,reason:'PLAN_WORKER_NO_WATCH_PLAN'};
    const now=clock();
    const eligible=rows.filter(x=>!Number(x.lastWorkerCheckAt||0)||now-Number(x.lastWorkerCheckAt||0)>=25000);
    if(!eligible.length)return {ok:true,skipped:true,reason:'PLAN_WORKER_COOLDOWN'};
    const idx=planWorkerCursor%eligible.length;
    const tracked=eligible[idx];
    planWorkerCursor=(idx+1)%Math.max(1,eligible.length);
    planWorkerBusy=true;
    try{
      let scan;
      try{scan=await scanner.scan();}
      catch{return {ok:false,skipped:false,reason:'SCANNER_UNAVAILABLE'};}
      const candidate=workerCandidateFromScan(scan,tracked);
      const out=await reviewTrackedPlan(candidate,scan);
      // CLAUDE_V112_WORKER_SCALP_EVERY_TICK: 1m/3m/5m sayısal tetikli planlar sıra beklemez; her turda
      // (en fazla workerScalpPerTick) kontrol edilir. Sayısal kontrol model/9Router çağırmaz.
      const extraBudget=claudeV111.readConfig().workerScalpPerTick;
      const extras=[];
      if(extraBudget>0){
        const lowerRows=eligible
          .filter(x=>x!==tracked&&x.triggerValid===true&&finite(x.triggerPrice)!==null&&['1m','3m','5m'].includes(String(x.triggerTF||'').toLowerCase()))
          .slice(0,extraBudget);
        for(const row of lowerRows){
          if(!workerEligible(row))continue;
          try{
            const r=await reviewTrackedPlan(workerCandidateFromScan(scan,row),scan);
            extras.push({symbol:row.symbol,state:r?.state||null,reason:r?.reason||null});
          }catch(e){extras.push({symbol:row.symbol,state:'ERROR',reason:String(e?.message||e).slice(0,120)});}
        }
      }
      return {ok:true,...out,extraScalpChecks:extras};
    }catch(e){
      return {ok:false,skipped:false,reason:String(e?.message||e).slice(0,180)};
    }finally{
      planWorkerBusy=false;
    }
  }

  function leaderLifecycleSummary() {
    const rawRows=Object.values(leaderAnalysisState.bySymbol || {})
      .filter(x => x && typeof x === 'object')
      .sort((a,b) => Number(b.lastAnalyzedAt || 0)-Number(a.lastAnalyzedAt || 0))
      .slice(0,LEADER_ANALYSIS_MAX_TRACKS);
    const rows=rawRows.map(row => {
      const state=String(row.state || '').toUpperCase();
      const planStatus=String(row.planStatus || '').toUpperCase();
      if (['ARMED','ENTERABLE'].includes(state) &&
          (row.executionEligibleNow === false || planStatus !== 'QUALIFIED')) {
        return {
          ...row,
          persistedState:row.state,
          persistedPlanStatus:row.planStatus,
          state:'WATCH',
          planStatus:'REVIEW_REQUIRED',
          statusReason:row.eligibilityReason || row.planReason || 'PLAN_NOT_CURRENTLY_QUALIFIED'
        };
      }
      return { ...row };
    });
    return {
      version:LEADER_ANALYSIS_VERSION,
      tracked:rows.length,
      activeTracking:rows.filter(x => x.reanalysisEligible === true).length,
      rows
    };
  }

  async function refreshOneTrackedAnalysis(scan, skipSymbol = '') {
    const skip=String(skipSymbol || '').toUpperCase();
    const rows=Object.values(leaderAnalysisState.bySymbol || {})
      .filter(x => x && x.reanalysisEligible === true && ['LONG','SHORT'].includes(String(x.side || '').toUpperCase()))
      .filter(x => String(x.symbol || '').toUpperCase() !== skip)
      .sort((a,b) => {
        const ae=['TRIGGERED','REFRESH_REQUIRED'].includes(String(a.workerState||'').toUpperCase()) &&
          Number(a.workerEscalatedAt||0)>=Number(a.lastAnalyzedAt||0);
        const be=['TRIGGERED','REFRESH_REQUIRED'].includes(String(b.workerState||'').toUpperCase()) &&
          Number(b.workerEscalatedAt||0)>=Number(b.lastAnalyzedAt||0);
        if(ae!==be)return ae?-1:1;
        return Math.max(Number(a.lastAnalyzedAt || 0),Number(a.lastWorkerCheckAt || 0)) -
          Math.max(Number(b.lastAnalyzedAt || 0),Number(b.lastWorkerCheckAt || 0));
      });
    if (!rows.length) return null;
    const idx=leaderAnalysisState.cursor % rows.length;
    const tracked=rows[idx];
    leaderAnalysisState.cursor=(idx+1)%rows.length;
    writeLeaderAnalysisState();
    try {
      if(workerEligible(tracked)){
        const worker=await reviewTrackedPlan({symbol:tracked.symbol,side:tracked.side},scan);
        if(worker?.handled&&worker.state==='WAIT'){
          return {ok:true,symbol:tracked.symbol,worker:true,state:tracked.state,planStatus:tracked.planStatus,workerState:'WAIT',visionAvoided:true};
        }
      }
      // CLAUDE_V112: hızlı hat bu coini tam Vision sürerken ayrıca işlemesin.
      leaderVisionSymbol=String(tracked.symbol||'').toUpperCase();
      let advisory;
      try{
        advisory=await pipeline.run({
          scan,
          store,
          committee,
          executionIntent:{ symbol:tracked.symbol, side:tracked.side, analysisTracking:true }
        });
      }finally{leaderVisionSymbol=null;}
      if(advisory?.analysisSkipped)return {ok:true,orderPlaced:false,liveAllowed:false,execution:'LEADER_AUTO_WAIT',symbol:tracked.symbol,reasons:['UNCHANGED_EVIDENCE']};
      if(advisory?.plan)advisory.plan.releaseContract='R2542_JEV_TRADER_OFFICE';
      const planStatus=String(advisory?.plan?.status || '').toUpperCase();
      if (advisory?.candidateFound && advisory?.unifiedContext && advisory?.plan) {
        const before=String(tracked.state || '');
        const row=upsertLeaderLifecycle({symbol:tracked.symbol,side:tracked.side},advisory,null,'BACKGROUND_9TF_REANALYSIS');
        // A rejected structure that still has a deterministic opportunity path is
        // retained for a fresh rebase on the next analysis-only pass.
        if (planStatus === 'REJECT' && row?.stillOpportunity) {
          row.reanalysisEligible=true;
          leaderAnalysisState.bySymbol[tracked.symbol]=row;
          writeLeaderAnalysisState();
        }
        return { ok:true, symbol:tracked.symbol, previousState:before, state:row?.state || null, planStatus };
      }
      return { ok:false, symbol:tracked.symbol, reason:advisory?.reason || 'TRACK_ANALYSIS_NOT_READY' };
    } catch (e) {
      return { ok:false, symbol:tracked.symbol, reason:String(e?.message || e).slice(0,160) };
    }
  }

  async function exchangeOpenPositions() {
    const creds=currentCredentials();
    if(!credentialsReady(creds))return {ok:false,positions:[],reason:'BINANCE_CREDENTIALS_REQUIRED'};
    const snapshotStartedAt=clock();
    const valid=x=>x&&/^[A-Z0-9]{1,28}USDT$/.test(x.symbol);
    try{
      await transport._syncServerTime();
      // CLAUDE_V113: /fapi/v3/account pozisyonlarında giriş/mark/likidasyon fiyatı YOK; /fapi/v3/positionRisk
      // (sembolsüz) açık pozisyonları bu alanlarla döndürür. Hata olursa hesap uç noktasına düşülür.
      let rows=null, source='POSITION_RISK_V3';
      try{rows=await transport._fetchJson('GET','/fapi/v3/positionRisk',{credentials:creds,signed:true});}catch{rows=null;}
      if(!Array.isArray(rows)){
        const account=await transport._fetchJson('GET','/fapi/v3/account',{credentials:creds,signed:true});
        if(!Array.isArray(account?.positions))return {ok:false,positions:[],reason:'BINANCE_POSITIONS_FIELD_MISSING',snapshotStartedAt};
        rows=account.positions; source='ACCOUNT_V3';
      }
      const positions=rows.map(x=>{
        const amt=finite(x?.positionAmt);
        if(amt===null||Math.abs(amt)<=0)return null;
        return {
          symbol:String(x?.symbol||'').toUpperCase(),
          side:amt>0?'LONG':'SHORT',
          quantity:Math.abs(amt),
          signedQuantity:amt,
          entryPrice:finite(x?.entryPrice),
          markPrice:finite(x?.markPrice),
          unrealizedPnl:finite(x?.unRealizedProfit??x?.unrealizedProfit)??0,
          leverage:finite(x?.leverage),
          notional:finite(x?.notional),
          liquidationPrice:finite(x?.liquidationPrice)
        };
      }).filter(valid);
      return {ok:true,positions,source,snapshotStartedAt};
    }catch(e){
      return {ok:false,positions:[],reason:'BINANCE_ACTIVE_POSITIONS_UNAVAILABLE',detail:String(e?.message||e).slice(0,180),snapshotStartedAt};
    }
  }

  // CLAUDE_V113_OUTCOME_LEDGER: kapanan her işlemin gerçek sonucu (Binance income: REALIZED_PNL +
  // COMMISSION + FUNDING_FEE), R çarpanı, çıkış türü ve GİRİŞ NEDENİ beyne (learning_events) ve
  // journal POSITION_CLOSED'a yazılır. Önceden bu adım yalnız Vision boştayken çalışan pozisyon
  // incelemesinin içindeydi ve Vision neredeyse hiç boş olmadığı için hiç çalışmıyordu (12 işlem, 0 sonuç).
  // Tek sahip: positionLedgerTick (tek uçuş). Kapanış = sembol ardışık 2 anlıkta yok; gelir okunamazsa
  // satır ACTIVE kalır ve ≤10 dk yeniden denenir.
  function runnerForRow(row,symbol){
    const r=runnerState.bySymbol?.[symbol]||null;
    if(!r)return null;
    const a=Number(row?.activeAt||0), c=Number(r.createdAt||0);
    return a>0&&c>0&&Math.abs(c-a)<=180000?r:null;
  }
  // CLAUDE_R2543_INITIAL_ENTRY_RECOVERY: kapanış muhasebesi için ilk miktar/giriş/stop.
  // Sıra: lifecycle.initial* → entryPlan → giriş journal'ı (LIVE_EXECUTION) → son çare kalan miktar.
  // Kalan miktar (0 veya kısmi) ASLA sessizce ilk miktar sayılmaz; kullanıldığında riskBasis bunu söyler.
  function recoverInitialEntry(row, symbol) {
    const out={quantity:finite(row?.initialQuantity),entryPrice:finite(row?.initialEntryPrice),
      stopPrice:finite(row?.initialStopPrice)??finite(row?.originalStopPrice),source:'LIFECYCLE_INITIAL'};
    const plan=row?.entryPlan&&typeof row.entryPlan==='object'?row.entryPlan:null;
    if(plan){
      if(out.entryPrice===null){out.entryPrice=finite(plan.entryPrice);out.source='ENTRY_PLAN';}
      if(out.stopPrice===null){out.stopPrice=finite(plan.stopPrice);out.source='ENTRY_PLAN';}
      if(out.quantity===null&&finite(plan.quantity)!==null){out.quantity=finite(plan.quantity);out.source='ENTRY_PLAN';}
    }
    if(out.quantity===null||out.stopPrice===null||out.entryPrice===null){
      try{
        if(typeof store?.recentJournal==='function'){
          const at=Number(row?.entryOrderAt||row?.activeAt||0);
          const hits=store.recentJournal('LIVE_EXECUTION',{limit:500,sinceTs:Math.max(0,at-120000)}).filter(x=>
            String(x.symbol||'').toUpperCase()===String(symbol||'').toUpperCase() &&
            x.payload?.result?.orderPlaced===true &&
            String(x.payload?.result?.side||'').toUpperCase()===String(row?.side||'').toUpperCase() &&
            (row?.eventId?x.payload?.eventId===row.eventId:(at>0&&Math.abs(Number(x.ts)-at)<=120000)));
          const hit=hits.length?hits[0]:null;
          if(hit){
            if(out.quantity===null)out.quantity=finite(hit.payload?.result?.executedQty)??finite(hit.payload?.plan?.quantity);
            if(out.entryPrice===null)out.entryPrice=finite(hit.payload?.plan?.entryPrice);
            if(out.stopPrice===null)out.stopPrice=finite(hit.payload?.plan?.stopPrice);
            out.source='LIVE_EXECUTION_JOURNAL';
          }
        }
      }catch{}
    }
    if(out.entryPrice===null)out.entryPrice=finite(row?.entryPrice);
    if(out.stopPrice===null)out.stopPrice=finite(row?.stopPrice);
    if(out.quantity===null||out.quantity===0){
      const rem=finite(row?.quantity);
      if(rem!==null&&rem>0){out.quantity=rem;out.source=out.source+'+REMAINING_FALLBACK';}
      else out.source=out.source+'+QUANTITY_UNAVAILABLE';
    }
    out.riskQuote=out.entryPrice!==null&&out.stopPrice!==null&&finite(out.quantity)!==null&&out.quantity>0
      ? Math.abs(out.entryPrice-out.stopPrice)*Math.abs(out.quantity) : null;
    return out;
  }
  // CLAUDE_R2543_EXIT_CLASSIFICATION: JEV reduce-only çıkışı kanıtla etiketlenir; "manuel?" tahmini kaldırıldı.
  // USER_MANUAL yalnız gerçek kanıt olduğunda yazılır (şu an BrainHub dışı kapanış için kanıt yoktur → EXTERNAL_CLOSE).
  function classifyExit({ runner, netPnl, riskQuote, row = null, closedAt = null }) {
    const events = Array.isArray(runner?.events) ? runner.events : [];
    const jev = row?.lastExitExecution && row.lastExitExecution.by==='JEV' ? row.lastExitExecution : null;
    const jevAt = jev ? Number(jev.at||0) : 0;
    const jevFresh = jev && jevAt>0 && (closedAt===null||!Number.isFinite(Number(closedAt))||Math.abs(Number(closedAt)-jevAt)<=15*60000);
    if (jevFresh && jev.fullyClosed===true) return jev.action==='EXIT_NOW' ? 'JEV_EXIT_NOW' : 'JEV_PARTIAL_TAKE_PROFIT';
    const guard=events.filter(e=>e?.kind==='GUARD_CLOSE'&&e.ok===true&&e.fullyClosed===true&&
      Number.isFinite(Date.parse(e.at))&&Math.abs(Number(closedAt)-Date.parse(e.at))<=15*60000).at(-1);
    if(guard)return 'GUARD_CLOSE';
    // A partial fill, a moved stop or the size/sign of P&L cannot identify the
    // final closer. Preserve those milestones in outcomePath, not exit cause.
    if (jevFresh) return 'JEV_PARTIAL_THEN_EXTERNAL_CLOSE';
    if (riskQuote && riskQuote > 0) return 'EXTERNAL_CLOSE';
    return 'OTHER_CLOSE';
  }
  async function positionIncome(symbol, startTime, endTime, creds) {
    try {
      await transport._syncServerTime();
      const income = await transport._fetchJson('GET', '/fapi/v1/income', {
        params:{ symbol, startTime:Math.max(0, Math.floor(Number(startTime) || 0)), endTime:Math.floor(Number(endTime) || clock()), limit:1000 }, credentials:creds, signed:true
      });
      if (!Array.isArray(income) || income.length >= 1000) return null;
      const sum = t => income.filter(x => String(x?.incomeType || '') === t).reduce((a, x) => a + (finite(x?.income) || 0), 0);
      const realized = sum('REALIZED_PNL'), commission = sum('COMMISSION'), funding = sum('FUNDING_FEE');
      const pnlTimes = income.filter(x => String(x?.incomeType || '') === 'REALIZED_PNL').map(x => Number(x?.time)).filter(Number.isFinite);
      return { realized, commission, funding, net:realized + commission + funding, rows:income.length, lastPnlAt:pnlTimes.length ? Math.max(...pnlTimes) : null, pnlRows:pnlTimes.length };
    } catch { return null; }
  }
  // CLAUDE_R2544_16_TRADE_LESSONS: kapanışın deterministik ders kartı (journal TRADE_LESSON_CARD) + karşılaştırılabilir geçmiş.
  // Ders öğretmenine (JEV) bu kart ve geçmiş verilir; kart ayrıca Office'te ve deneyim hafızasında görünür.
  function closeLessonContext(symbol,record){
    try{
      if(typeof store?.tradeLessons!=='function')return {};
      const cand=record?.entryContext?.attention||null;
      const tl=store.tradeLessons({symbol,candidate:cand?{symbol,...cand}:null,limit:400});
      const cards=Array.isArray(tl?.cards)?tl.cards:[];
      const card=(record?.eventId&&cards.find(c=>c.eventId===record.eventId))||[...cards].reverse().find(c=>c.symbol===symbol)||null;
      const d=tl?.digest||{};
      const caseAnalog=(record?.entryContext?.entryCase&&typeof store?.caseMemory==='function')?store.caseMemory({currentCase:record.entryContext.entryCase,symbol,limit:5}):null;
      const comparable={current:d.current||null,symbol:d.symbol||null,
        family:(d.byFamilySide||[]).find(r=>card&&r[0]===card.family+'|'+card.side)||null,
        repeatedMistakes:(d.repeatedMistakes||[]).slice(0,4),worked:(d.worked||[]).slice(0,3),failed:(d.failed||[]).slice(0,3),caseAnalog};
      if(card){try{store.journal('TRADE_LESSON_CARD',symbol,{...card,comparable});}catch{}}
      return {lessonCard:card,comparable};
    }catch{return {};}
  }
  async function recordJevShadowLesson(symbol,record){
    if(typeof lessonJudge!=='function')return null;
    try{
      const lesson=await lessonJudge({symbol,outcome:record});
      if(!lesson?.ok)return lesson||null;
      const payload={
        side:record?.side||null,setup:record?.setup||null,originTF:record?.originTF||null,ownerTF:record?.ownerTF||null,
        setupFamily:record?.entryContext?.setupFamily||null,entryTiming:record?.entryContext?.entryTiming||null,
        edgeBasis:record?.entryContext?.edgeBasis||null,contractVersion:record?.entryContext?.contractVersion||null,
        outcomePct:record?.outcomePct??null,rMultiple:record?.rMultiple??null,
        decision:'SHADOW_LESSON',
        teacher:'JEV',application:'SHADOW_ONLY',selfModify:false,autoPromotion:false,
        lessonFocus:lesson.lessonFocus,evidenceFocus:lesson.evidenceFocus,lessonAction:lesson.lessonAction,scope:lesson.scope,
        // R2544.16: deterministik kartın özeti derse eklenir (JEV'in dersi somut etikete bağlanır)
        lessonTags:Array.isArray(record?.lessonCard?.tags)?record.lessonCard.tags.slice(0,8):null,
        lessonVerdict:record?.lessonCard?.verdict||null,lessonText:record?.lessonCard?.lesson||null,attentionTier:record?.lessonCard?.tier||null
      };
      try{store.recordLearning?.('JEV_LESSON',symbol,payload);}catch{}
      try{store.journal('JEV_LESSON',symbol,payload);}catch{}
      leaderHealthEvent('JEV_LESSON',{symbol,lessonFocus:lesson.lessonFocus,evidenceFocus:lesson.evidenceFocus,lessonAction:lesson.lessonAction,scope:lesson.scope});
      return lesson;
    }catch(e){
      leaderHealthEvent('JEV_LESSON_ERROR',{symbol,reason:String(e?.message||e).slice(0,160)});
      return {ok:false,reason:'JEV_LESSON_ERROR'};
    }
  }

  function appendClosedOnce(symbol,record){
    const rows=typeof store.officeRecords==='function'?store.officeRecords().filter(x=>x.kind==='POSITION_CLOSED'):store.recentJournal?.('POSITION_CLOSED',{limit:500,sinceTs:0})||[];
    if(rows.some(x=>sameExecutionClose({...x.payload,symbol:x.symbol},{...record,symbol},{eventId:record.eventId,sameEntry})))return false;
    // No await between the final check and synchronous SQLite append.
    store.journal('POSITION_CLOSED',symbol,record);
    return true;
  }
  // R2544.48: a closed burst becomes POSITION_CLOSED with the exchange's own income (realized PnL, commission,
  // funding) so the closed-trades table and totals include it. Core-lane lessons/case memory skip it
  // (learningAuthority EXCLUDED_BURST_LANE); the burst lane keeps its own BURST_CLOSED learning. Not a loss-streak input.
  function burstCloseRecord(c,inc){
    const qty=finite(c.initialQuantity)??finite(c.quantity),entry=finite(c.entryPrice),stop=finite(c.stopPrice);
    const openedAt=finite(c.openedAt)||finite(c.closedAt)||clock(),closedAt=finite(c.closedAt)||clock();
    const notional=entry!==null&&qty!==null?Math.abs(entry*qty):null,riskQuote=entry!==null&&stop!==null&&qty!==null?Math.abs(entry-stop)*qty:null;
    const netPnl=inc?inc.net:null;
    const exitType={JEV_BURST_EXIT:'BURST_JEV_EXIT',BURST_FAST_FAIL:'BURST_FAST_FAIL',BURST_TIME_EXIT:'BURST_TIME_EXIT',EXCHANGE_INVENTORY_EXIT_DETECTED:'BURST_STOP_OR_EXTERNAL'}[c.exitReason]||'BURST_OTHER_EXIT';
    return {side:c.side,setup:'BURST_SCALP',originTF:null,ownerTF:null,tradeLane:'BURST_SCALP',entryPrice:entry,stopPrice:stop,takeProfit1:null,quantity:qty,notional,riskQuote,
      initialQuantity:qty,remainingQuantityAtClose:0,riskBasis:'BURST_ENTRY_STOP',stopDistancePct:entry&&stop?Number((Math.abs(entry-stop)/entry*100).toFixed(4)):null,
      exitBy:c.exitReason==='JEV_BURST_EXIT'?'JEV':'BURST_WATCHER',realizedPnl:inc?inc.realized:null,commission:inc?inc.commission:null,funding:inc?inc.funding:null,netPnl,
      outcomePct:netPnl!==null&&notional>0?netPnl/notional*100:null,rMultiple:netPnl!==null&&riskQuote>0?netPnl/riskQuote:null,
      exitType,exitEvidenceVersion:'R2544.48_BURST',openedAt:new Date(openedAt).toISOString(),closedAt:new Date(closedAt).toISOString(),holdMinutes:Math.round((closedAt-openedAt)/60000),
      entryContext:{why:burstWhy(c),setup:'BURST_SCALP',setupFamily:'BURST',entryTiming:'BURST_TRIGGER',lane:'BURST_SCALP',releaseContract:BURST_RELEASE_CONTRACT,strategyVersion:BURST_RELEASE_CONTRACT,source:'BURST',
        burst:{burstId:c.burstId,triggerScore:finite(c.triggerScore),leverage:finite(c.leverage),marginQuote:finite(c.marginQuote),mfeR:finite(c.mfeR),maeR:finite(c.maeR),grossPriceR:finite(c.realizedR),entryPriceSource:c.entryPriceSource||null}},
      eventId:'BURST:'+c.burstId,closeBusinessKey:'BURST:'+c.burstId,incomeAvailable:inc!==null,learningAuthority:'EXCLUDED_BURST_LANE'};
  }
  async function finalizeBurstCloses(){
    if(!burstClosePending.length)return [];
    const creds=currentCredentials();if(!credentialsReady(creds))return [];
    const done=[];
    for(const c of [...burstClosePending]){
      const closedAt=finite(c.closedAt)||finite(c.queuedAt)||clock();
      if(clock()-closedAt<5000)continue; // let Binance post the income rows
      const openedAt=finite(c.openedAt)||closedAt;
      // Only this burst's own window: entry fill precedes openedAt (stop placement), exit fill precedes closedAt.
      const inc=await positionIncome(String(c.symbol).toUpperCase(),Math.max(0,openedAt-10000),Math.min(clock(),closedAt+2000),creds);
      if(!inc&&clock()-closedAt<10*60000)continue;
      const i=burstClosePending.indexOf(c);if(i>=0)burstClosePending.splice(i,1);
      const record=burstCloseRecord(c,inc);
      if(appendClosedOnce(String(c.symbol).toUpperCase(),record))done.push({symbol:String(c.symbol).toUpperCase(),...record});
    }
    return done;
  }
  // After a restart (and once after R48 deploy) re-queue bursts closed in the last 48 h that have no POSITION_CLOSED.
  function restoreBurstClosesFromJournal(){
    try{
      if(typeof store?.recentJournal!=='function')return 0;
      const since=clock()-48*3600000;
      const have=new Set((store.recentJournal('POSITION_CLOSED',{limit:1000,sinceTs:since})||[]).map(x=>x?.payload?.eventId).filter(Boolean));
      let n=0;
      for(const x of store.recentJournal('BURST_CLOSED',{limit:200,sinceTs:since})||[]){
        const p=x?.payload||{};if(!p.burstId||have.has('BURST:'+p.burstId))continue;
        queueBurstClose({...p,symbol:p.symbol||x.symbol});n++;
      }
      return n;
    }catch{return 0;}
  }
  async function finalizeClosedActiveRows(openPositions, { snapshotStartedAt = clock() } = {}) {
    const openSet=new Set((openPositions||[]).map(x=>x.symbol));
    const creds=currentCredentials();
    if(!credentialsReady(creds))return [];
    const finalized=[];
    for(const [symbol,row] of Object.entries(leaderAnalysisState.bySymbol||{})){
      if(!row||String(row.state||'').toUpperCase()!=='ACTIVE')continue;
      if(openSet.has(symbol)){ if(row.closeMissCount){row.closeMissCount=0;row.closeDetectedAt=null;} continue; }
      // Anlık görüntü alındıktan sonra/çok yakın açılan pozisyon "kapandı" sayılmaz.
      if(Number(row.activeAt||0)>=Number(snapshotStartedAt)-5000)continue;
      row.closeMissCount=Number(row.closeMissCount||0)+1;
      if(!row.closeDetectedAt)row.closeDetectedAt=clock();
      if(row.closeMissCount<2)continue;
      const activeAt=Number(row.activeAt||0);
      const entryAt=Number(row.entryOrderAt||0)||activeAt;
      const startTs=Math.max(0,entryAt>0?entryAt-(row.entryOrderAt?2000:60000):Number(row.lastStateChangeAt||row.detectedAt||0));
      const inc=await positionIncome(symbol,startTs,clock(),creds);
      // Bekleme sırasında satır değişti mi (yeniden giriş / başka tur)? Değiştiyse bu turda dokunma.
      if(leaderAnalysisState.bySymbol?.[symbol]!==row||String(row.state||'').toUpperCase()!=='ACTIVE'||Number(row.activeAt||0)!==activeAt)continue;
      if(!inc&&clock()-Number(row.closeDetectedAt||clock())<10*60000)continue; // gelir okunamadı: 10 dk'ya kadar yeniden dene
      const realizedPnl=inc?inc.realized:null;
      const netPnl=inc?inc.net:null;
      // CLAUDE_R2543_TRADE_R_FIX: R ve riskQuote İLK miktar + İLK stop üzerinden hesaplanır.
      // Eski davranış: row.quantity (kalan miktar) kullanılıyordu → tam çıkışta 0 (R=0), kısmi çıkışta şişik R.
      const init=recoverInitialEntry(row,symbol);
      const remainingAtClose=0; // two exchange snapshots confirmed no open position
      const entry=init.entryPrice,qty=finite(init.quantity),stop=init.stopPrice;
      const base=entry!==null&&qty!==null?Math.abs(entry*qty):null;
      const riskQuote=finite(row.plannedRiskQuote)??init.riskQuote;
      const outcomePct=netPnl!==null&&base&&base>0?netPnl/base*100:null;
      const rMultiple=netPnl!==null&&riskQuote&&riskQuote>0?netPnl/riskQuote:null;
      const riskBasis=finite(row.plannedRiskQuote)!==null?'LIFECYCLE_PLANNED_RISK':init.source;
      const runner=runnerForRow(row,symbol);
      const lastObservedQuantityBeforeClose=finite(runner?.lastObservedQuantity??runner?.runnerStopQty??row.quantity);
      const closedAt=clock();
      const exitType=classifyExit({runner,netPnl,riskQuote,row,closedAt});
      const holdMinutes=activeAt>0?Math.round((closedAt-activeAt)/60000):null;
      const prev=row.state;
      row.initialQuantity=qty??row.initialQuantity??null;
      row.riskBasis=riskBasis;
      row.state='CLOSED';
      row.reanalysisEligible=false;
      row.executionEligibleNow=false;
      row.closedAt=closedAt;
      row.realizedPnl=realizedPnl;
      row.netPnl=netPnl;
      row.outcomePct=outcomePct;
      row.rMultiple=rMultiple;
      row.exitType=exitType;
      row.lastDetail='BINANCE_POSITION_CLOSED';
      leaderAnalysisState.bySymbol[symbol]=row;
      writeLeaderAnalysisState();
      journalLeaderLifecycle(symbol,prev,'CLOSED',row,'BINANCE_POSITION_CLOSED');
      // R2542_CLOSE_EVENT_RECOVERY:
      // Restart/legacy lifecycle satirinda eventId kaybolduysa ayni LIVE_EXECUTION
      // kaydindan geri kazan. Bu backfill ile normal ledger'in ayni business
      // identity kullanmasini saglar.
      let closeEventId=String(row.eventId||'').trim()||null;
      if(!closeEventId&&typeof store?.recentJournal==='function'){
        try{
          const referenceAt=Number(entryAt||activeAt||0);
          const executionRows=store.recentJournal('LIVE_EXECUTION',{
            limit:500,
            sinceTs:Math.max(0,referenceAt-5*60000)
          }).filter(x=>{
            if(!x||x.symbol!==symbol||x.payload?.result?.orderPlaced!==true)return false;
            const p=x.payload||{}, r=p.result||{};
            const executionSide=String(r.side||p.plan?.side||'').toUpperCase();
            return executionSide===String(row.side||'').toUpperCase()&&sameExecutionClose(
              {symbol,side:row.side,openedAt:new Date(referenceAt).toISOString(),entryPrice:entry,quantity:qty},
              {symbol,side:executionSide,openedAt:new Date(x.ts).toISOString(),entryPrice:finite(p.riskGate?.structuralStop?.entryPrice)??finite(r.livePrice),quantity:finite(r.executedQty)}
            );
          }).sort((a,b)=>
            Math.abs(Number(a.ts||0)-referenceAt)-
            Math.abs(Number(b.ts||0)-referenceAt)
          );

          const best=executionRows[0];

          if(best&&Math.abs(Number(best.ts||0)-referenceAt)<=5*60000){
            const bp=best.payload||{}, br=bp.result||{};
            closeEventId=String(
              bp.eventId||
              br.authorization?.clientOrderId||
              best.id||
              ''
            ).trim()||null;

            if(closeEventId)row.eventId=closeEventId;
          }
        }catch{}
      }
      const record={
        side:row.side,setup:row.setup,originTF:row.originTF,ownerTF:row.ownerTF,tradeLane:row.tradeLaneName||row.entryContext?.lane||null,
        entryPrice:entry,stopPrice:stop,takeProfit1:finite(row.takeProfit1),quantity:qty,notional:base,riskQuote,
        // CLAUDE_R2543: ilk/kalan miktar ayrımı ve risk tabanı kayda girer (raporlama ve öğrenme bunu kullanır).
        initialQuantity:qty,remainingQuantityAtClose:remainingAtClose,lastObservedQuantityBeforeClose,riskBasis,
        stopDistancePct:finite(row.stopDistancePct),exitBy:row?.lastExitExecution?.by||null,
        realizedPnl,commission:inc?inc.commission:null,funding:inc?inc.funding:null,netPnl,outcomePct,rMultiple,exitType,exitEvidenceVersion:'R2544.35',
        openedAt:activeAt>0?new Date(activeAt).toISOString():null,closedAt:new Date(closedAt).toISOString(),holdMinutes,
        runner:runner?{phase:runner.phase,tpPlaced:runner.tpPlaced,stopMoves:Math.max(Number(runner.stopMoveCount||0),(runner.events||[]).filter(e=>e?.kind==='STOP_MOVED').length)}:null,
        entryContext:row.entryContext||null,
        outcomePath:caseMemoryLib.buildOutcomePath({row,runner,closedAt,netPnl,rMultiple,exitType,income:inc}),
        eventId:closeEventId,closeBusinessKey:closeEventId?('EVENT:'+closeEventId):null,
        incomeAvailable:inc!==null
      };
      writeLeaderAnalysisState();
      if(!appendClosedOnce(symbol,record))continue;
      try{store.recordLearning?.('POSITION_CLOSED',symbol,{...record,decision:'CLOSED_'+exitType});}catch{}
      await recordJevShadowLesson(symbol,{...record,...closeLessonContext(symbol,record)});
      // Stop olan coine hızlı hat hemen geri girmesin (intikam işlemi yok): veto soğuması kadar.
      // CLAUDE_R2544_REENTRY_COOLDOWN: yalnız stop değil, ZARARLA biten her kapanış (JEV EXIT_NOW dahil)
      // aynı coine yeniden girişi soğutur. 28.09 00:00:16 JEV MARSCOIN'i -1.06 USDT ile kapattı,
      // 00:01:08'de ana OTO döngüsü aynı coine aynı yönde, çıkıştan daha pahalıya yeniden girdi.
      if(exitType==='STOP_LOSS'||exitType==='TP1_THEN_STOP'||(finite(netPnl)!==null&&netPnl<0)){
        try{
          const until=closedAt+claudeV111.readConfig().fastLaneVetoCooldownMin*60000;
          fastLaneSeen.set('VETO|'+symbol,until);
          reentryCooldown.set(String(symbol).toUpperCase(),{until,side:String(row.side||'').toUpperCase(),exitType,netPnl:finite(netPnl),closedAt});
        }catch{}
      }
      try{
        const wasPaused=Boolean(lossStreakPause());
        noteClosedForStreak(symbol,netPnl,closedAt);
        const lp=lossStreakPause();
        if(lp&&!wasPaused){try{store.journal('LOSS_STREAK_PAUSE',symbol,lp);}catch{}leaderHealthEvent('LOSS_STREAK_PAUSE',lp);}
      }catch{}
      leaderHealthEvent('POSITION_CLOSED',{symbol,side:row.side,netPnl,rMultiple,exitType});
      finalized.push({symbol,...record});
    }
    return finalized;
  }

  // CLAUDE_V113_POSITION_LEDGER: Vision/Leader meşguliyetinden BAĞIMSIZ, 30 sn'de bir: Binance açık
  // pozisyonları (Office/uygulama için) + kapananların sonuç kaydı. Emir göndermez.
  let ledgerBusy=false;
  let ledgerState={at:null,ok:false,error:null,open:[],lastFinalized:[],source:null};
  let exitEvidenceLastAt=0;
  const exitReportingIdle=()=>!positionReviewBusy&&!hasPendingUrgentReview()&&!leaderFlowBusy&&!fastLaneBusy&&!executionBusy&&!burstTickBusy&&!runnerBusy&&burst.active.size===0;
  async function reconcileOneCloseExit(){
    const now=clock();if(exitEvidenceLastAt&&now-exitEvidenceLastAt<60000)return null;
    if(typeof store?.officeRecords!=='function')return null;
    const records=store.officeRecords();
    const pending=records.filter(x=>x.kind==='POSITION_CLOSED'&&['EXTERNAL_CLOSE','OTHER_CLOSE','JEV_PARTIAL_THEN_EXTERNAL_CLOSE'].includes(x.payload?.exitType)&&now-Date.parse(x.payload.closedAt)<7*86400000)
      .sort((a,b)=>Number(b.ts)-Number(a.ts)).find(x=>{
        const prev=records.filter(r=>r.kind==='CLOSE_EXIT_EVIDENCE'&&r.payload?.closedId===x.id).sort((a,b)=>b.ts-a.ts);
        return !prev[0]||(!prev[0].payload?.evidence?.confirmed&&prev.length<3&&now-Number(prev[0].ts)>=15*60000)||
          // R43: older MARKET-close evidence lacked the order source; read it once more to classify who closed.
          (prev[0].payload?.evidence?.reason==='NON_CONDITIONAL_FINAL_ORDER'&&!prev.some(r=>r.payload?.evidence?.actorVersion)&&now-Number(prev[0].ts)>=15*60000);
      });
    if(!pending)return null;
    exitEvidenceLastAt=now;
    const row={...pending.payload,id:pending.id,symbol:pending.symbol};
    const evidence=await readCloseExitEvidence(transport,row,currentCredentials(),exitReportingIdle);
    if(evidence.reason==='REPORTING_DEFERRED')return null;
    try{store.journal('CLOSE_EXIT_EVIDENCE',row.symbol,{closedId:row.id,eventId:row.eventId||null,openedAt:row.openedAt,closedAt:row.closedAt,evidence});}catch{}
    return evidence;
  }
  async function positionLedgerTick(){
    if(ledgerBusy)return {ok:true,skipped:true,reason:'LEDGER_BUSY'};
    ledgerBusy=true;
    try{
      const open=await exchangeOpenPositions();
      const at=new Date(clock()).toISOString();
      if(!open.ok){ledgerState={...ledgerState,at,ok:false,error:open.reason};return {ok:false,reason:open.reason};}
      await reconcilePending(open.positions,currentCredentials(),open.snapshotStartedAt);
      const finalized=await finalizeClosedActiveRows(open.positions,{snapshotStartedAt:open.snapshotStartedAt});
      try{finalized.push(...await finalizeBurstCloses());}catch{/* burst bookkeeping is reporting only */}
      const protectedSymbols=[...open.positions.map(x=>x.symbol),...burst.active.values(),...Object.values(top3State.active||{})].map(x=>typeof x==='string'?x:x.symbol);
      candidateStream.protectedSymbols=new Set(protectedSymbols);
      candidateStream.localL2?.setPositionSymbols?.(protectedSymbols);
      ledgerState={at,ok:true,error:null,open:open.positions,source:open.source||null,lastFinalized:finalized.length?finalized:ledgerState.lastFinalized};
      // Reporting-only reads yield entirely while any position requires protection.
      if(open.positions.length===0&&exitReportingIdle()){
        try{await reconcileOneCloseExit();}catch{/* Optional reporting cannot invalidate a successful position ledger read. */}
      }
      return {ok:true,open:open.positions.length,finalized:finalized.length};
    }catch(e){
      ledgerState={...ledgerState,ok:false,error:String(e?.message||e).slice(0,160)};
      return {ok:false,reason:ledgerState.error};
    }finally{ledgerBusy=false;}
  }
  // CLAUDE_V113_OUTCOME_BACKFILL: v9.5.113 öncesi açılıp kapanan işlemler (LIVE_EXECUTION journal) için
  // gerçek sonuç Binance income'dan bir kez hesaplanıp beyne yazılır. Aynı eventId iki kez yazılmaz.
  function marketSignatureFromAdvisory(advisory){
    const u=advisory?.unifiedContext||{};
    const f5=u?.frames?.['5m']||{}, f15=u?.frames?.['15m']||{};
    const flow=u?.marketMakerEvidence?.orderFlow||u?.microstructure?.streaming?.orderFlow||{};
    const depth=u?.microstructure||{};
    const d=u?.derivatives||{};
    const liq=u?.liquidationContext||{};
    const pickFrame=f=>{
      const ro=f?.readout||{},st=ro?.stretch||{},sq=ro?.squeeze||{},dp=ro?.displacement||{},ef=ro?.effort||{};
      return {
        trend:f?.trend||null,breakOfStructure:f?.breakOfStructure||null,rsi14:finite(f?.rsi14),atrPct:finite(f?.atrPct),
        swingState:f?.swingStructure?.state||null,patterns:Array.isArray(f?.patterns)?f.patterns.slice(-3):[],
        sweep:f?.liquidity?.sweep||f?.liquidity?.lastSweep||null,
        readout:{stretchState:st.state||null,zone:st.zone||null,chaseLong:st?.chaseRisk?.LONG||null,chaseShort:st?.chaseRisk?.SHORT||null,
          squeeze:sq.state||null,displacement:dp.dir||null,effort:ef.state||null,divergence:ef.divergence||null}
      };
    };
    return {
      regime5m:pickFrame(f5),regime15m:pickFrame(f15),
      orderFlow:{available:flow?.available===true,source:flow?.source||null,cvd120s:finite(flow?.cvdQuote120s??flow?.cvd120s??depth?.streaming?.cvdQuote120s)},
      depth:{imbalance:finite(depth?.depth20Imbalance??depth?.streaming?.depth20Imbalance),spreadBps:finite(depth?.spreadBps)},
      derivatives:{oiDeltaPct:finite(d?.openInterest?.delta5mPct??d?.oiDelta5mPct),fundingRate:finite(d?.fundingRate??d?.funding?.lastFundingRate),takerBuySellRatio:finite(d?.takerBuySellRatio??d?.taker?.buySellRatio)},
      observedLiquidations:{available:liq?.available===true,count:finite(liq?.count),source:liq?.source||null}
    };
  }

  function entryContextFromPlan(plan, jd, sizing){
    const pl=plan||{}; const fl=pl.claudeFastLane||null;
    return {
      why:String(pl.why||'').slice(0,400),waitFor:String(pl.waitFor||'').slice(0,200),setup:pl.setup||null,
      setupFamily:pl.setupFamily||jd?.setupFamily||null,entryTiming:pl.entryTiming||jd?.entryTiming||null,edgeBasis:pl.edgeBasis||jd?.edgeBasis||null,
      contractVersion:pl.contractVersion||null,
      strategyVersion:claudeV112.featureVersion||null,
      releaseContract:plan?.releaseContract||null,
      mirrorContract:plan?.mirrorContract||null,
      lane:(pl.tradeLane&&typeof pl.tradeLane==='object'?pl.tradeLane.name:pl.tradeLane)||pl.lane||null,
      originTF:pl.originTF||null,ownerTF:pl.ownerTF||null,supportTFs:Array.isArray(pl.supportTFs)?pl.supportTFs.slice(0,9):[],
      source:fl?'FAST_LANE':'VISION_9TF',momentum:Array.isArray(fl?.momentum?.tags)?fl.momentum.tags.slice(0,8):null,
      extension:fl?.extension||null,riskGeometry:fl?.riskGeometry||null,
      jev:jd?{veto:jd.veto===true,summaryTr:String(jd.summaryTr||'').slice(0,200),probabilities:jd.probabilities||null}:null,
      riskPctOfEquity:finite(sizing?.riskPctOfEquity)
    };
  }
  let backfillBusy=false;
  async function backfillClosedOutcomes({ sinceTs = 0, limit = 200 } = {}){
    if(backfillBusy)return {ok:true,skipped:true,reason:'BACKFILL_BUSY'};
    if(typeof store?.recentJournal!=='function')return {ok:false,reason:'STORE_RECENT_JOURNAL_UNAVAILABLE'};
    const creds=currentCredentials();
    if(!credentialsReady(creds))return {ok:false,reason:'BINANCE_CREDENTIALS_REQUIRED'};
    backfillBusy=true;
    const marker=path.join(root,'data','claude-v113-backfill.json');
    let done={};
    try{done=JSON.parse(fs.readFileSync(marker,'utf8'))||{};}catch{done={};}
    const written=[];
    try{
      const open=await exchangeOpenPositions();
      if(!open.ok)return {ok:false,reason:open.reason};
      const openSet=new Set(open.positions.map(p=>p.symbol));
      const execs=store.recentJournal('LIVE_EXECUTION',{limit,sinceTs})
        .filter(x=>x.payload?.result?.orderPlaced===true&&x.symbol).sort((a,b)=>a.ts-b.ts);
      const closedRecords=(typeof store.officeRecords==='function'?store.officeRecords().filter(x=>x.kind==='POSITION_CLOSED'):store.recentJournal('POSITION_CLOSED',{limit:500,sinceTs})).map(x=>({...x.payload,symbol:x.symbol}));
      const closedIds=new Set(closedRecords.map(x=>x.eventId).filter(Boolean));
      const runnerRows=store.recentJournal('CLAUDE_V111_RUNNER',{limit:500,sinceTs});
      for(let i=0;i<execs.length;i++){
        const e=execs[i], p=e.payload||{}, r=p.result||{}, sym=e.symbol;
        const eventId=String(p.eventId||r.authorization?.clientOrderId||e.id);
        if(done[eventId]||closedIds.has(eventId))continue;
        const entryIdentity={symbol:sym,side:String(r.side||p.plan?.side||'').toUpperCase(),openedAt:new Date(e.ts).toISOString(),quantity:finite(r.executedQty),entryPrice:finite(p.riskGate?.structuralStop?.entryPrice)??finite(r.livePrice)};
        if(closedRecords.some(x=>sameExecutionClose(x,entryIdentity,{eventId,sameEntry}))){done[eventId]='EXISTING_LEDGER_ENTRY';continue;}
        const next=execs.slice(i+1).find(x=>x.symbol===sym);
        if(!next&&openSet.has(sym))continue; // hâlâ açık: defter kapanışta yazar
        const endTs=next?next.ts-1000:clock();
        const inc=await positionIncome(sym,e.ts-2000,endTs,creds);
        if(!inc||!inc.pnlRows)continue; // kapanış geliri yok/okunamadı: sonra tekrar denenir
        const ss=p.riskGate?.structuralStop||{};
        const side=String(r.side||p.plan?.side||'').toUpperCase();
        const qty=finite(r.executedQty), entry=finite(ss.entryPrice)??finite(r.livePrice), stop=finite(ss.stopPrice);
        const base=entry!==null&&qty!==null?Math.abs(entry*qty):null;
        const riskQuote=entry!==null&&qty!==null&&stop!==null?Math.abs(entry-stop)*Math.abs(qty):null;
        const netPnl=inc.net;
        const rMultiple=riskQuote&&riskQuote>0?netPnl/riskQuote:null;
        const ev=runnerRows.filter(x=>x.symbol===sym&&x.ts>=e.ts&&x.ts<=endTs).map(x=>({kind:x.payload?.kind,to:x.payload?.to}));
        const exitType=classifyExit({runner:{events:ev},netPnl,riskQuote});
        const closedAt=inc.lastPnlAt||endTs;
        const record={
          side,setup:p.plan?.setup||null,originTF:p.plan?.originTF||null,ownerTF:p.plan?.ownerTF||null,
          tradeLane:(p.plan?.tradeLane&&typeof p.plan.tradeLane==='object'?p.plan.tradeLane.name:p.plan?.tradeLane)||null,
          entryPrice:entry,stopPrice:stop,takeProfit1:null,quantity:qty,notional:base,riskQuote,
          initialQuantity:qty,remainingQuantityAtClose:0,riskBasis:'BACKFILL_ENTRY_JOURNAL',
          realizedPnl:inc.realized,commission:inc.commission,funding:inc.funding,netPnl,
          outcomePct:base&&base>0?netPnl/base*100:null,rMultiple,exitType,
          openedAt:new Date(e.ts).toISOString(),closedAt:new Date(closedAt).toISOString(),holdMinutes:Math.round((closedAt-e.ts)/60000),
          runner:ev.length?{events:ev.length}:null,
          entryContext:entryContextFromPlan(p.plan,p.plan?.jevDecision,p.sizing),
          outcomePath:caseMemoryLib.buildOutcomePath({row:{openedAt:new Date(e.ts).toISOString()},runner:null,closedAt,netPnl,rMultiple,exitType,income:inc}),
          eventId,closeBusinessKey:'EVENT:'+eventId,backfilled:true,incomeAvailable:true
        };
        // R2542_CLOSE_LATE_RECHECK:
        // positionIncome beklerken normal ledger kapanisi yazmis olabilir.
        // Yazmadan hemen once store'u yeniden oku; stale snapshot ile ikinci
        // POSITION_CLOSED append edilmesini engelle.
        const latestClosedRecords=(
          typeof store.officeRecords==='function'
            ? store.officeRecords().filter(x=>x.kind==='POSITION_CLOSED')
            : store.recentJournal('POSITION_CLOSED',{limit:500,sinceTs})
        ).map(x=>({...x.payload,symbol:x.symbol}));

        if(latestClosedRecords.some(
          x=>sameExecutionClose(x,entryIdentity,{eventId,sameEntry})
        )){
          done[eventId]='EXISTING_LEDGER_ENTRY_LATE';
          continue;
        }
        if(!appendClosedOnce(sym,record)){done[eventId]='EXISTING_LEDGER_ENTRY_AT_APPEND';continue;}
        try{store.recordLearning?.('POSITION_CLOSED',sym,{...record,decision:'CLOSED_'+exitType});}catch{}
        await recordJevShadowLesson(sym,{...record,...closeLessonContext(sym,record)});
        done[eventId]=new Date(clock()).toISOString();
        written.push({symbol:sym,netPnl,rMultiple,exitType});
      }
      try{fs.mkdirSync(path.dirname(marker),{recursive:true});fs.writeFileSync(marker,JSON.stringify(done,null,2));}catch{}
      return {ok:true,written:written.length,rows:written};
    }catch(e){
      return {ok:false,reason:String(e?.message||e).slice(0,160)};
    }finally{backfillBusy=false;}
  }
  // R2544.374: kapanan işlemler ve eski hatların başarı raporu yalnız defter değişince ya da süre dolunca (60 sn; yalnız Fibo açıkken 10 dk)
  // yeniden hesaplanır. Office 10 sn'de bir sorar; hesap sürerken emir ve stop bekliyordu. Açık işlemler her soruşta tazedir.
  let raporOnbellek={anahtar:null,at:0,satirlar:null,performans:null};
  function positionsStatus({ closedLimit = 40 } = {}){
    const lifecycle=leaderAnalysisState.bySymbol||{};
    const open=(ledgerState.open||[]).map(p=>{
      // R2544.48: a live burst lot is BrainHub's own; never read a stale (closed) core lifecycle row for it
      // (GRIFFAIN 05.10 21:35 showed "dış/manuel" and "15m" from a 04.10 core row).
      const coreRow=lifecycle[p.symbol]||{};
      const bl=String(coreRow.state||'').toUpperCase()==='ACTIVE'?null:activeBurstFor(p.symbol);
      // R2544.56: an İlk 3 Avcısı lot is BrainHub's own as well (own stop/TP/time manager).
      const t3=bl||String(coreRow.state||'').toUpperCase()==='ACTIVE'?null:activeTop3For(p.symbol),fb=bl||t3?null:fiboInst?.lotOf?.(p.symbol)||alfaInst?.lotOf?.(p.symbol)||null,lot=bl||t3||(fb?{stopPrice:fb.stop,initialStopPrice:fb.stop,quantity:fb.miktar,initialQuantity:fb.toplam,openedAt:fb.girisAt}:null); // R2544.379: Fibo + hacim işlemi "dış" görünmez
      const row=lot?{}:coreRow;
      const rr=lot?null:runnerState.bySymbol?.[p.symbol]||null;
      const entry=finite(p.entryPrice),mark=finite(p.markPrice),qty=finite(p.quantity);
      const stop=lot?finite(lot.stopPrice):finite(rr&&rr.phase!=='CLOSED'?rr.currentStop:null)??finite(row.stopPrice);
      // R2544.72 (22.10 Office: BASED/ZAMA/AKE showed 26-37 R): a lot's R is from its ENTRY stop - after the partial / break-even
      // move lot.stopPrice is the moved stop and the risk read ~0 (initialStopPrice keeps the entry stop)
      const firstStop=lot?(finite(lot.initialStopPrice)??finite(lot.stopPrice)):finite(row.stopPrice)??stop;
      // CLAUDE_R2543: açık pozisyon R'si de ilk miktar + ilk stop ile (kısmi çıkış sonrası şişmesin).
      const initQty=lot?(finite(lot.initialQuantity)??finite(lot.quantity)??qty):finite(leaderAnalysisState.bySymbol?.[String(p.symbol||'').toUpperCase()]?.initialQuantity)??qty;
      const riskQuote=entry!==null&&firstStop!==null&&initQty!==null?Math.abs(entry-firstStop)*initQty:null;
      const own=String(row.state||'').toUpperCase()==='ACTIVE';
      const entryCase=row.entryContext?.entryCase||null;
      let caseAnalogs=null;try{caseAnalogs=entryCase&&typeof store?.caseMemory==='function'?caseMemoryLib.compactAnalogDigest(store.caseMemory({currentCase:entryCase,symbol:p.symbol,limit:5})):null;}catch{caseAnalogs=null;}
      return {
        symbol:p.symbol,side:p.side,quantity:qty,entryPrice:entry,markPrice:mark,unrealizedPnl:finite(p.unrealizedPnl),
        unrealizedR:riskQuote&&riskQuote>0&&finite(p.unrealizedPnl)!==null?Number((p.unrealizedPnl/riskQuote).toFixed(2)):null,
        leverage:finite(p.leverage),notional:finite(p.notional),liquidationPrice:finite(p.liquidationPrice),
        stopPrice:stop,originalStopPrice:lot?(finite(lot.initialStopPrice)??finite(lot.stopPrice)):finite(row.stopPrice),partialTaken:t3?.part?.done===true,partAtR:finite(t3?.part?.atR),partShare:finite(t3?.part?.share),
        // price distance in R from the entry stop (the chart's R); unrealizedR is the open quantity's PnL over the full entry risk
        priceR:entry!==null&&mark!==null&&firstStop!==null&&entry!==firstStop?Number(((String(p.side).toUpperCase()==='LONG'?1:-1)*(mark-entry)/Math.abs(entry-firstStop)).toFixed(2)):null,takeProfit1:t3?finite(t3.tpPrice):finite(row.takeProfit1),
        runnerPhase:rr&&rr.phase!=='CLOSED'?rr.phase:null,trailTf:rr?.lastDesired?.trail?.tf||null,
        openedBy:own?'BRAINHUB_AUTO':bl?'BRAINHUB_BURST':t3?(t3.lane==='ZIRVE5'?'BRAINHUB_ZIRVE5':'BRAINHUB_TOP3'):fb?(fb.neden==='ALFA'?'BRAINHUB_ALFA':'BRAINHUB_FIBO'):'EXTERNAL',
        openedAt:Number(row.activeAt)>0&&own?new Date(Number(row.activeAt)).toISOString():lot&&finite(lot.openedAt)?new Date(Number(lot.openedAt)).toISOString():null,
        lane:bl?'BURST_SCALP':t3?(t3.lane==='ZIRVE5'?'ZIRVE5':'TOP3_HUNTER'):row.tradeLaneName||row.entryContext?.lane||null,originTF:t3?.lane==='ZIRVE5'?'15m':row.originTF||null,setup:bl?'BURST_SCALP':t3?(t3.lane==='ZIRVE5'?(t3.rule||z5Lib.SETUP_SHORT):'TOP3_'+t3.rule):row.setup||null,
        strategyVersion:bl?BURST_RELEASE_CONTRACT:t3?(t3.lane==='ZIRVE5'?z5Lib.ZIRVE5_VERSION:top3Lib.TOP3_VERSION):row.entryContext?.strategyVersion||null,
        releaseContract:bl?BURST_RELEASE_CONTRACT:t3?(t3.lane==='ZIRVE5'?z5Lib.ZIRVE5_VERSION:top3Lib.TOP3_VERSION):row.entryContext?.releaseContract||null,
        mirrorContract:row.entryContext?.mirrorContract||null,
        entryReason:bl?burstWhy(bl):t3?top3Why(t3):row.entryContext?.why||null,
        entryCase:caseMemoryLib.compactEntryCase(entryCase),
        caseMemory:caseAnalogs,
        riskQuote:riskQuote!==null?Number(riskQuote.toFixed(6)):null,
        tradingMode:testModeNow()?'TEST':'LIVE'
      };
    });
    // R2544.52: in TEST the open rows take the paper exchange's live mark/PnL (the ledger read can be 30 s old), so every
    // screen shows the same number as the TEST summary.
    if(testModeNow()){
      const live=new Map((paper.summary().positions||[]).map(x=>[x.symbol,x]));
      for(const row of open){const p=live.get(row.symbol);if(!p||p.markPrice===null)continue;
        row.markPrice=p.markPrice;row.unrealizedPnl=p.unrealizedPnl;row.priceAt=p.priceAt;
        row.unrealizedR=row.riskQuote>0?Number((p.unrealizedPnl/row.riskQuote).toFixed(2)):row.unrealizedR;}
    }
    let closed=[];
    try{closed=typeof store?.recentJournal==='function'?store.recentJournal('POSITION_CLOSED',{limit:closedLimit}):[];}catch{closed=[];}
    const hamKayit=typeof store.officeRecords==='function'?store.officeRecords():closed;
    const raporAnahtar=hamKayit.length+'|'+(hamKayit[0]?.id??'')+'|'+(testModeNow()?'TEST':'LIVE')+(yalnizFibo()?'':'|'+open.map(x=>x.symbol+x.side+x.quantity).join(','));
    if(typeof store.officeRecords!=='function'||raporOnbellek.anahtar!==raporAnahtar||!(clock()-raporOnbellek.at<(yalnizFibo()?600000:60000)&&clock()>=raporOnbellek.at)){
    const allOfficeRecords=hamKayit.map(x=>x.kind==='POSITION_CLOSED'&&x.payload?.tradeLane==='TOP3_HUNTER'?{...x,payload:top3TfView(x.payload)}:x);
    const allRows=reconcileCloses(enrichCloses(allOfficeRecords.filter(x=>x.kind==='POSITION_CLOSED').map(x=>top3TfView({symbol:x.symbol,id:x.id,ts:new Date(x.ts).toISOString(),...x.payload})),allOfficeRecords)).trades
      .filter(x=>x.incomeAvailable!==undefined||Number.isFinite(Number(x.netPnl)))
      .sort((a,b)=>Date.parse(b.closedAt||b.ts)-Date.parse(a.closedAt||a.ts));
    raporOnbellek={anahtar:raporAnahtar,at:clock(),satirlar:allRows,performans:performanceReport(allOfficeRecords,open,clock())};
    }
    const allRows=raporOnbellek.satirlar;
    const rows=allRows.slice(0,closedLimit);
    // R2544.51: TEST (paper) closes stay in the closed list with tradingMode:'TEST' but never enter the real-money totals.
    const measuredAll=allRows.filter(x=>Number.isFinite(Number(x.netPnl)));
    const measured=measuredAll.filter(x=>x.tradingMode!=='TEST'),measuredTest=measuredAll.filter(x=>x.tradingMode==='TEST');
    const wins=measured.filter(x=>Number(x.netPnl)>0).length;
    const net=measured.reduce((a,x)=>a+Number(x.netPnl),0);
    const rs=measured.filter(x=>finite(x.rMultiple)!==null).map(x=>Number(x.rMultiple));
    const laneOf=row=>{
      const raw=String(row?.entryContext?.lane||row?.tradeLane||'').toUpperCase();
      if(raw==='5M_SCALP'||raw==='SCALP_MOMENTUM')return '5M_SCALP';
      if(raw==='15M_TRADE'||raw==='MAIN_15M')return '15M_TRADE';
      const tf=String(row?.originTF||row?.entryContext?.originTF||'').toLowerCase();
      return tf==='5m'?'5M_SCALP':tf==='15m'?'15M_TRADE':'UNSPECIFIED';
    };
    const deskSummary=['5M_SCALP','15M_TRADE'].map(desk=>{
      const xs=measured.filter(x=>laneOf(x)===desk);
      const winsDesk=xs.filter(x=>Number(x.netPnl)>0).length;
      const netDesk=xs.reduce((a,x)=>a+Number(x.netPnl),0);
      const rsDesk=xs.filter(x=>finite(x.rMultiple)!==null).map(x=>Number(x.rMultiple));
      const openDesk=open.filter(x=>laneOf(x)===desk&&x.openedBy==='BRAINHUB_AUTO').length;
      return {
        desk,open:openDesk,closed:xs.length,wins:winsDesk,losses:xs.length-winsDesk,
        winRatePct:xs.length?Number((100*winsDesk/xs.length).toFixed(1)):null,
        netPnl:Number(netDesk.toFixed(4)),
        netR:rsDesk.length?Number(rsDesk.reduce((a,b)=>a+b,0).toFixed(2)):null,
        avgR:rsDesk.length?Number((rsDesk.reduce((a,b)=>a+b,0)/rsDesk.length).toFixed(2)):null,
        // CLAUDE_R2544_4_MOBILE_DESKS: telefon masası kartı için son 24 saat (bu listedeki kapanışlardan).
        last24h:(()=>{const since=clock()-86400000;const ys=xs.filter(x=>Date.parse(x.closedAt||x.ts)>=since);
          return {closed:ys.length,wins:ys.filter(x=>Number(x.netPnl)>0).length,netPnl:Number(ys.reduce((a,x)=>a+Number(x.netPnl),0).toFixed(4))};})()
      };
    });
    return {
      ok:true,asOf:ledgerState.at,ledgerOk:ledgerState.ok,ledgerError:ledgerState.error,
      open,openCount:open.length,openUnrealizedPnl:Number(open.reduce((a,x)=>a+(Number(x.unrealizedPnl)||0),0).toFixed(4)),
      closed:rows,summaryScope:'ALL_RECONCILED_CLOSED_TRADES',
      summary:{closed:measured.length,wins,losses:measured.length-wins,winRatePct:measured.length?Number((100*wins/measured.length).toFixed(1)):null,
        netPnl:Number(net.toFixed(4)),avgR:rs.length?Number((rs.reduce((a,b)=>a+b,0)/rs.length).toFixed(2)):null},
      deskSummary:deskSummary,
      testSummary:(()=>{
        const sum=xs=>{const w=xs.filter(x=>Number(x.netPnl)>0).length,r=xs.filter(x=>finite(x.rMultiple)!==null).map(x=>Number(x.rMultiple));
          return {closed:xs.length,wins:w,losses:xs.length-w,winRatePct:xs.length?Number((100*w/xs.length).toFixed(1)):null,netPnl:Number(xs.reduce((a,x)=>a+Number(x.netPnl),0).toFixed(4)),
            netR:r.length?Number(r.reduce((a,b)=>a+b,0).toFixed(2)):null,avgR:r.length?Number((r.reduce((a,b)=>a+b,0)/r.length).toFixed(2)):null};};
        const deskOf=x=>[x.lane,x.tradeLane,x.tradeLaneName,x.entryContext?.lane].some(v=>String(v||'').toUpperCase()==='BURST_SCALP')?'BURST_SCALP':laneOf(x);
        return {mode:testModeNow()?'TEST':'LIVE',...sum(measuredTest),desks:['5M_SCALP','15M_TRADE','BURST_SCALP','UNSPECIFIED'].map(desk=>({desk,...sum(measuredTest.filter(x=>deskOf(x)===desk))}))};
      })(),
      performance:(()=>{const p=raporOnbellek.performans,g=open.filter(x=>x.tradingMode!=='TEST');return {...p,total:{...p.total,open:g.length,openPnl:g.reduce((a,x)=>a+(finite(x.unrealizedPnl)||0),0)}};})(),
      execution:'READ_ONLY'
    };
  }

  function positionManagerStatus() {
    return {
      ok:true,
      busy:positionReviewBusy,
      urgentPending:hasPendingUrgentReview(),
      cadenceMinutes:5,
      execution:'JEV_POSITION_REDUCE_BINDING_WHEN_LIVE_ARMED',
      bindingActions:['EXIT_NOW','PARTIAL_TAKE_PROFIT','REDUCE_RISK'],
      advisoryActions:['HOLD','PROTECT_PROFIT'],
      // CLAUDE_V111: bu kural AÇIK POZİSYONDAN ÇIKIŞ içindir; giriş/scalp fırsatlarını engellemez.
      ruleTr:'JEV SOVEREIGN: açık pozisyonda HOLD / kârı koru / kısmi al / EXIT kararını JEV verir. 5m, 15m, 1m/3m timing, akış, likidite ve derivatives kanıttır; sabit 2/3 veya 15m stratejik veto kuralı yoktur. Kod yalnız execution integrity ve hard safety uygular.',
      lastTickAt:positionManagerState.lastTickAt,
      lastError:positionManagerState.lastError,
      lastReview:(ledgerState.ok&&ledgerState.open.length&&(!positionManagerState.lastReview||String(positionManagerState.lastReview?.actionTr||'').includes('YOK')))
        ? {action:'HOLD',actionTr:`AÇIK POZİSYON ${ledgerState.open.length} (defter ${String(ledgerState.at||'').slice(11,19)})`,checkedAt:ledgerState.at}
        : positionManagerState.lastReview,
      history:positionManagerState.history.slice(0,6),
      // CLAUDE_V113_POSITION_LEDGER: Vision'dan bağımsız 30 sn'lik defter.
      ledger:{at:ledgerState.at,ok:ledgerState.ok,error:ledgerState.error,openCount:(ledgerState.open||[]).length,
        open:(ledgerState.open||[]).map(p=>({symbol:p.symbol,side:p.side,quantity:p.quantity,entryPrice:p.entryPrice,markPrice:p.markPrice,unrealizedPnl:p.unrealizedPnl}))}
    };
  }

  function hasPendingUrgentReview(){return Object.values(runnerState.bySymbol||{}).some(r=>r.phase!=='CLOSED'&&(finite(r.urgentReviewRequestedAt)||0)>(finite(r.urgentReviewConsumedAt)||0));}
  async function activePositionReviewTick({urgentOnly=false}={}) {
    if(urgentOnly&&!hasPendingUrgentReview())return {ok:true,skipped:true,reason:'NO_PENDING_URGENT_REVIEW'};
    if(positionReviewBusy||leaderAutoBusy||executionBusy||leaderFlowBusy)return {ok:true,skipped:true,reason:positionReviewBusy?'POSITION_REVIEW_BUSY':'VISION_PIPELINE_BUSY'};
    if(typeof pipeline?.isBusy==='function'&&pipeline.isBusy())return {ok:true,skipped:true,reason:'VISION_PIPELINE_BUSY'};
    // R2544.373 (kullanıcı 24.12: "jevi aradan çek"): tek strateji FİBO + HACİM iken JEV'e ve kurula açık işlem sorulmaz; yalnız eskiden kalmış, JEV'in kendi açtığı işlem varsa yönetilir.
    if(fiboInst?.tekMi?.()===true&&!Object.values(leaderAnalysisState.bySymbol||{}).some(r=>String(r?.state||'').toUpperCase()==='ACTIVE'))return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'};
    positionReviewBusy=true;
    positionManagerState.lastTickAt=new Date(clock()).toISOString();
    positionManagerState.lastError=null;
    try{
      const open=await exchangeOpenPositions();
      if(!open.ok){
        positionManagerState.lastError=open.reason;
        return {ok:false,skipped:true,reason:open.reason};
      }
      // CLAUDE_V113: kapanış sonucu artık yalnız positionLedgerTick'te (çift kayıt yok).
      if(!open.positions.length){
        positionManagerState.lastReview={action:'HOLD',actionTr:'AÇIK POZİSYON YOK',checkedAt:new Date(clock()).toISOString()};
        return {ok:true,skipped:true,reason:'NO_OPEN_POSITION'};
      }
      // R2544.48: a live burst lot has its own JEV exit manager; the core review must not also judge it
      // (05.10 21:35 the core review asked JEV about the GRIFFAIN burst as a "15m" trade).
      const reviewable=open.positions.filter(p=>{const row=leaderAnalysisState.bySymbol?.[p.symbol];return String(row?.state||'').toUpperCase()==='ACTIVE'||(!activeBurstFor(p.symbol)&&!activeTop3For(p.symbol)&&!activeAnlikFor(p.symbol));});
      if(!reviewable.length){
        positionManagerState.lastReview={action:'HOLD',actionTr:'YALNIZ VUR-KAÇ / İLK 3 POZİSYONU (kendi yöneticileri)',checkedAt:new Date(clock()).toISOString()};
        return {ok:true,skipped:true,reason:'BURST_LOT_OWN_MANAGER'};
      }
      let position=reviewable.find(p=>{const r=runnerState.bySymbol?.[p.symbol];return r&&(finite(r.urgentReviewRequestedAt)||0)>(finite(r.urgentReviewConsumedAt)||0);})||reviewable[positionReviewCursor%reviewable.length];
      if(urgentOnly&&!runnerState.bySymbol?.[position.symbol])return {ok:true,skipped:true,reason:'URGENT_POSITION_NOT_OPEN'};
      positionReviewCursor=(positionReviewCursor+1)%Math.max(1,reviewable.length);
      const preExisting=leaderAnalysisState.bySymbol?.[position.symbol]||{};
      const preRunner=runnerState.bySymbol?.[position.symbol]||null;
      const urgentAt=finite(preRunner?.urgentReviewRequestedAt)||0;
      const consumedAt=finite(preRunner?.urgentReviewConsumedAt)||0;
      const urgent=urgentAt>consumedAt;
      if(urgentOnly&&!urgent)return {ok:true,skipped:true,reason:'URGENT_POSITION_NOT_OPEN'};
      const lastReviewMs=Date.parse(preExisting?.lastPositionReview?.checkedAt||'');
      if(!urgent&&Number.isFinite(lastReviewMs)&&clock()-lastReviewMs<300000){
        return {ok:true,skipped:true,reason:'POSITION_REVIEW_NORMAL_CADENCE',nextInMs:300000-(clock()-lastReviewMs)};
      }
      const reviewArmGeneration=armGeneration;
      const reviewLiveArmedAtStart=armedNow();
      let scan;
      try{scan=await scanner.scan();}catch(e){throw new Error('SCANNER_UNAVAILABLE');}
      const existing=preExisting;
      const advisory=await pipeline.run({
        scan,store,committee,
        executionIntent:{symbol:position.symbol,side:position.side,analysisTracking:true,positionReviewOnly:true}
      });
      // Pipeline collection may take seconds. Give JEV a freshly read account
      // position, not the pre-collection quote; never review a vanished position.
      const refreshed=await exchangeOpenPositions();
      if(!refreshed.ok)return {ok:false,skipped:true,reason:'POSITION_REVIEW_REFRESH_UNAVAILABLE'};
      position=refreshed.positions.find(p=>p.symbol===position.symbol&&p.side===position.side);
      if(!position)return {ok:true,skipped:true,reason:'POSITION_CLOSED_DURING_REVIEW'};
      const positionObservedAt=clock();
      const lifecycle={
        ...existing,
        side:position.side,
        originTF:existing.originTF||advisory?.plan?.originTF||null,
        ownerTF:existing.ownerTF||advisory?.plan?.ownerTF||null,
        setup:existing.setup||advisory?.plan?.setup||null
      };
      // Recover original entry context for positions opened before this patch, without changing live state.
      if(!lifecycle.entryPlan&&typeof store.recentJournal==='function'){
        const at=Number(existing.activeAt||0);
        const matches=store.recentJournal('LIVE_EXECUTION',{limit:500,sinceTs:Math.max(0,at-2000)}).filter(x=>x.symbol===position.symbol&&x.payload?.result?.orderPlaced===true&&x.payload?.result?.side===position.side&&(existing.eventId?x.payload.eventId===existing.eventId:at>0&&Math.abs(Number(x.ts)-at)<=2000));
        if(matches.length===1){lifecycle.entryPlan=matches[0].payload.plan;lifecycle.entryPlanSource='LIVE_EXECUTION_JOURNAL';}
      }
      const assessment=positionManager.assessPosition({position,lifecycle,unified:advisory?.unifiedContext||{}});
      const runnerRow=preRunner;
      const managementEvents=[...(existing?.jevExitEvents||[])];
      for(const fill of runnerRow?.managementFills||[])if(!managementEvents.some(x=>x.clientOrderId&&x.clientOrderId===fill.clientOrderId))managementEvents.push(fill);
      const partialGate=positionGuard.partialContract({side:position.side,
        entryPrice:finite(runnerRow?.entryPrice)??finite(lifecycle?.entryPlan?.entryPrice)??finite(position.entryPrice),
        initialStop:finite(runnerRow?.originalStopPrice)??finite(lifecycle?.entryPlan?.stopPrice),
        markPrice:finite(position.markPrice),partialEvents:managementEvents,now:clock(),config:positionGuard.readConfig(root),
        // CLAUDE_R2544_8_PRE_TP1_CAP: TP1 öncesi toplam azaltma (JEV kısmi + guard kademeli) ilk miktara oranla.
        reducedFraction:finite(runnerRow?.initialQty)>0?(finite(runnerRow?.mgmtReducedQty)||0)/finite(runnerRow.initialQty):null,phase:runnerRow?.phase||null,
        // CLAUDE_R2544_10_RUNNER_FLOOR: TP1 sonrası kalan/ilk miktar (runner tabanı %25).
        remainingFraction:finite(runnerRow?.initialQty)>0&&Math.abs(finite(position.quantity)||0)>0?Math.abs(finite(position.quantity))/finite(runnerRow.initialQty):null});
      lifecycle.managementContract={...partialGate,guardScaleOut:runnerRow?.scaleOutDone===true?'DONE':(positionGuard.managementPolicy(runnerRow||lifecycle).allowMechanicalScaleOut?'ARMED_AT_'+positionGuard.readConfig(root).scaleOutAtR+'R':'DISABLED_BY_JEV_PROFILE'),
        rule:'PARTIAL_TAKE_PROFIT executes only inside the profit-partial contract: after TP1 fills, a partial needs progressR >= 1 (price beyond TP1) and must leave at least 25% of the initial size as the runner. REDUCE_RISK is a separate adverse-position action and never counts as profit taking. Mechanical 0.5R scale-out is disabled for 15M trades and JEV runner-heavy/structure-hold profiles. EXIT_NOW is never restricted.'};
      const initQty=finite(runnerRow?.initialQty)??finite(lifecycle?.initialQuantity);
      const remQty=Math.abs(finite(position?.quantity)||0);
      lifecycle.managementState={
        phase:runnerRow?.phase||null,mfeR:finite(runnerRow?.guardMfeR),maeR:finite(runnerRow?.guardMaeR),
        initialQuantity:initQty,remainingQuantity:remQty,remainingFraction:initQty>0?remQty/initQty:null,
        reducedFraction:initQty>0?(finite(runnerRow?.mgmtReducedQty)||0)/initQty:null,
        managementStyle:runnerRow?.managementStyle||lifecycle?.entryPlan?.managementStyle||null,partialProfile:runnerRow?.partialProfile||lifecycle?.entryPlan?.partialProfile||null,
        partialFractions:runnerRow?.partialFractions||lifecycle?.entryPlan?.partialFractions||null,breakevenRule:runnerRow?.breakevenRule||lifecycle?.entryPlan?.breakevenRule||null,trailRule:runnerRow?.trailRule||lifecycle?.entryPlan?.trailRule||null,
        recentManagementEvents:Array.isArray(runnerRow?.events)?runnerRow.events.slice(-12):[],recentJevActions:managementEvents.slice(-8)
      };
      let jevExit={ok:false,called:false,action:'HOLD_REVIEW',actionTr:'TUT • VERİYİ YENİDEN KONTROL ET',summaryTr:'Jev pozisyon hakemi kullanılamadı.'};
      if(typeof exitJudge==='function'&&advisory?.unifiedContext){
        try{jevExit=await exitJudge({position,lifecycle,currentPlan:advisory.plan,unified:advisory.unifiedContext,evidence:advisory?.evidence||null});}
        catch(e){jevExit={ok:false,called:true,action:'HOLD_REVIEW',actionTr:'TUT • VERİYİ YENİDEN KONTROL ET',summaryTr:'Jev pozisyon hakemi hata verdi; agresif çıkış kararı uygulanmadı.',reason:'JEV_EXIT_EXCEPTION'};}
      }
      const requestedAction=String(jevExit?.action||'HOLD_REVIEW');
      let action=jevExit?.finalAuthority===true
        ? (['HOLD','PROTECT_PROFIT','REDUCE_RISK','PARTIAL_TAKE_PROFIT','EXIT_NOW'].includes(requestedAction)?requestedAction:'HOLD_REVIEW')
        : positionManager.capJevExitAction(requestedAction,assessment);
      // CLAUDE_R2544_4_PARTIAL_CONTRACT: JEV KISMİ KÂR AL yalnız sözleşme içinde yürür (R2544.7: kârdayken, en çok 2, 10 dk ara).
      // Sözleşme JEV'e pakette açıkça verilir; ihlal eden kısmi TUT olarak kaydedilir. EXIT_NOW etkilenmez.
      let partialDeferred=null;
      if(action==='PARTIAL_TAKE_PROFIT'&&!partialGate.allow){
        partialDeferred=partialGate;action='HOLD';
        try{store.journal('JEV_PARTIAL_DEFERRED',position.symbol,{requestedJevAction:requestedAction,contract:partialGate,markPrice:position.markPrice});}catch{}
        leaderHealthEvent('JEV_PARTIAL_DEFERRED',{symbol:position.symbol,reason:partialGate.reason,progressR:partialGate.progressR});
      }
      let riskReduceDeferred=null;
      if(action==='REDUCE_RISK'){
        const adverseR=finite(partialGate?.progressR);
        const recent=managementEvents.filter(x=>x?.action==='REDUCE_RISK');
        const last=recent.reduce((m,x)=>Math.max(m,finite(x?.at)||0),0);
        const remFrac=initQty>0?remQty/initQty:null;
        if(adverseR===null||adverseR>=0)riskReduceDeferred='REDUCE_RISK_ONLY_WHILE_ADVERSE';
        else if(last&&clock()-last<10*60000)riskReduceDeferred='REDUCE_RISK_COOLDOWN';
        else if(remFrac!==null&&remFrac<=0.25)riskReduceDeferred='REDUCE_RISK_RUNNER_FLOOR';
        if(riskReduceDeferred){
          action='HOLD';
          try{store.journal('JEV_RISK_REDUCTION_DEFERRED',position.symbol,{requestedJevAction:requestedAction,reason:riskReduceDeferred,progressR:adverseR,remainingFraction:remFrac});}catch{}
        }
      }
      const actionTr=positionManager.actionTurkish(action);
      let reasonTr='Büyük resim ve owner yapı korunuyor; pozisyon izleniyor.';
      if(assessment.lowTfNoiseOnly)reasonTr='1m/3m/5m tersliği büyük resim tarafından doğrulanmadı; gürültü/erken uyarı olarak izlendi.';
      if(action==='PROTECT_PROFIT')reasonTr='Pozisyon kârda; düşük/orta zaman dilimi zayıflığı nedeniyle kârı koruma adayı, fakat yapısal çıkış teyidi yok.';
      if(action==='REDUCE_RISK')reasonTr='JEV tezin tamamen bozulmadığını fakat mevcut adverse/timing kanıtı altında tam exposure taşımayı gereksiz buldu; pozisyon reduce-only küçültülür.';
      if(action==='PARTIAL_TAKE_PROFIT')reasonTr='JEV açık pozisyonun bir bölümünü azaltmayı seçti; LIVE açıksa BrainHub-owned pozisyon seçilen oranla reduce-only MARKET azaltılır.';
      if(action==='EXIT_NOW')reasonTr='JEV tezi/invalidation artık pozisyonu taşımayı haklı çıkarmıyor; LIVE açıksa BrainHub-owned pozisyon reduce-only MARKET ile kapatılır.';
      if(action==='HOLD_REVIEW')reasonTr='Veri/kanıt yeterli değil; agresif çıkış uygulanmadı, yeniden analiz bekleniyor.';
      if(riskReduceDeferred)reasonTr=`JEV risk azaltmak istedi; sözleşme nedeniyle ertelendi (${riskReduceDeferred}). Pozisyon TUT.`;
      if(partialDeferred)reasonTr=`JEV kısmi kâr istedi; yönetim sözleşmesi nedeniyle ertelendi (${partialDeferred.reason}, ilerleme ${partialDeferred.progressR??'—'}R, alınan kısmi ${partialDeferred.reviewPartialsTaken}/${partialDeferred.maxReviewPartials}). Pozisyon TUT; 0,5R kademeli kâr + başabaş guard'da.`;

      let managementExecution={ok:true,attempted:false,orderPlaced:false,execution:'ADVISORY_ONLY',reason:null};
      const brainOwned=String(existing?.state||'').toUpperCase()==='ACTIVE';
      const bindingReduceAction=jevExit?.finalAuthority===true&&['EXIT_NOW','PARTIAL_TAKE_PROFIT','REDUCE_RISK'].includes(action);
      if(bindingReduceAction){
        if(!brainOwned){
          managementExecution={ok:true,attempted:false,orderPlaced:false,execution:'JEV_POSITION_EXTERNAL_ADVISORY_ONLY',reason:'POSITION_NOT_BRAINHUB_OWNED'};
        }else if(!reviewLiveArmedAtStart||!armedNow()){
          managementExecution={ok:true,attempted:false,orderPlaced:false,execution:'JEV_POSITION_WAIT_LIVE_ARM',reason:'LIVE_NOT_ARMED_FOR_POSITION_MANAGEMENT'};
        }else{
          const creds=currentCredentials();
          if(!credentialsReady(creds)){
            managementExecution={ok:false,attempted:false,orderPlaced:false,execution:'JEV_POSITION_REDUCE_BLOCKED',reason:'BINANCE_CREDENTIALS_REQUIRED'};
          }else if(reviewArmGeneration!==armGeneration||!armedNow()){
            managementExecution={ok:false,attempted:false,orderPlaced:false,execution:'JEV_POSITION_REDUCE_BLOCKED',reason:'LIVE_DISARMED_DURING_POSITION_REVIEW'};
          }else{
            let fraction=action==='EXIT_NOW'?1:Math.max(0.01,Math.min(0.99,finite(jevExit?.partialFraction)??(1/3)));
            // Profit partial and adverse risk-reduction have separate contracts.
            if(action==='PARTIAL_TAKE_PROFIT'&&finite(partialGate?.maxFractionOfInitial)!==null){
              const rr=runnerState.bySymbol?.[position.symbol],init=finite(rr?.initialQty),cur=finite(position.quantity);
              if(init>0&&cur>0)fraction=Math.max(0.01,Math.min(fraction,partialGate.maxFractionOfInitial*init/cur));
            }
            if(action==='REDUCE_RISK'&&initQty>0&&remQty>0){
              const maxReduceNow=Math.max(0,(remQty-initQty*0.25)/remQty);
              fraction=Math.max(0.01,Math.min(fraction,maxReduceNow));
            }
            executionBusy=true;
            try{
              const managedRunner=runnerState.bySymbol?.[position.symbol];
              const result=action!=='EXIT_NOW'&&runnerBinding(managedRunner)?await profitBudget.reduce({row:managedRunner,fraction,credentials:creds,
                reason:action==='REDUCE_RISK'?'JEV_REDUCE_RISK':'JEV_PARTIAL_TAKE_PROFIT'}):action==='EXIT_NOW'&&runnerBinding(managedRunner)?await profitBudget.close({row:managedRunner,credentials:creds,reason:'JEV_EXIT_NOW'}):await transport.reducePositionMarket({
                symbol:position.symbol,side:position.side,fraction,credentials:creds,
                reason:action==='EXIT_NOW'?'JEV_EXIT_NOW':(action==='REDUCE_RISK'?'JEV_REDUCE_RISK':'JEV_PARTIAL_TAKE_PROFIT')
              });
              managementExecution={...result,attempted:true,requestedFraction:fraction};
              if(result?.ok===true&&result?.orderPlaced===true){
                // CLAUDE_R2543_EXIT_PROVENANCE: `quantity` KALAN miktardır; initial* alanlarına dokunulmaz.
                if(Number.isFinite(Number(result?.remainingQty)))existing.quantity=Number(result.remainingQty);
                existing.lastExitExecution={by:'JEV',action,fraction,at:clock(),
                  executedQty:finite(result?.executedQty),remainingQty:finite(result?.remainingQty),
                  fullyClosed:result?.fullyClosed===true,
                  reason:action==='EXIT_NOW'?'JEV_EXIT_NOW':(action==='REDUCE_RISK'?'JEV_REDUCE_RISK':'JEV_PARTIAL_TAKE_PROFIT')};
                if(result?.fullyClosed!==true&&runnerState.bySymbol?.[position.symbol]){
                  const rr0=runnerState.bySymbol[position.symbol];
                  if(!runnerBinding(managedRunner))rr0.mgmtReducedQty=(finite(rr0.mgmtReducedQty)||0)+(finite(result?.executedQty)||0);
                  // CLAUDE_R2544_7_JEV_PARTIAL_BE: kârda yürüyen JEV kısmisi → guard kalan için stopu başabaşa çeker.
                  if(action==='PARTIAL_TAKE_PROFIT'&&finite(partialGate?.progressR)!==null&&partialGate.progressR>0){rr0.jevPartialBE=true;rr0.jevPartialBEAt=clock();}
                  writeRunnerState();
                }
                existing.jevExitEvents=[...(Array.isArray(existing.jevExitEvents)?existing.jevExitEvents:[]),
                  {action,at:clock(),fraction,clientOrderId:result.clientOrderId||managedRunner?.lastConfirmedPartial?.clientOrderId,executedQty:finite(result?.executedQty),remainingQty:finite(result?.remainingQty),fullyClosed:result?.fullyClosed===true}].slice(-8);
                if(result?.fullyClosed===true){
                  const rr=runnerState.bySymbol?.[position.symbol]||null;
                  if(rr){
                    const cleanup=[];
                    for(const ref of runnerOrderRefs(rr)){
                      try{cleanup.push(await transport.cancelAlgoOrder({...ref,credentials:creds}));}catch{}
                    }
                    rr.phase='CLOSED';rr.runnerOrdersLive=false;rr.closedBy=action;rr.closedAt=clock();
                    runnerState.bySymbol[position.symbol]=rr;writeRunnerState();
                    managementExecution.cleanup=cleanup;
                  }
                }
              }
              try{store.journal('JEV_POSITION_EXECUTION',position.symbol,{action,brainOwned,requestedJevAction:requestedAction,fraction,result:managementExecution});}catch{}
            }finally{executionBusy=false;}
          }
        }
      }
      const review={
        symbol:position.symbol,side:position.side,checkedAt:new Date(clock()).toISOString(),
        entryPrice:position.entryPrice,markPrice:position.markPrice,unrealizedPnl:position.unrealizedPnl,positionObservedAt,positionAgeMs:clock()-positionObservedAt,urgentRequestAt:urgent?urgentAt:null,
        pnlPct:assessment.pnlPct,originTF:lifecycle.originTF,ownerTF:lifecycle.ownerTF,
        action,actionTr,reasonTr,requestedJevAction:requestedAction,
        partialContract:partialGate,partialDeferred:partialDeferred?partialDeferred.reason:null,riskReduceDeferred,
        jevSummaryTr:String(jevExit?.summaryTr||'').slice(0,360),
        assessment,jev:{called:jevExit?.called===true,ok:jevExit?.ok===true,finalAuthority:jevExit?.finalAuthority===true,model:jevExit?.model||null,mode:jevExit?.mode||null,decisionOwner:jevExit?.decisionOwner||'JEV',decisionRoute:jevExit?.decisionRoute||null,
          reason:jevExit?.reason||(!advisory?.unifiedContext?(advisory?.reason||'POSITION_CONTEXT_NOT_RETURNED'):null),
          evidenceRoutingReason:advisory?.evidence?.routingAvailable===false?advisory?.reason||null:null},
        brainOwned,
        execution:managementExecution.execution||'ADVISORY_ONLY',
        orderPlaced:managementExecution.orderPlaced===true,
        managementExecution
      };
      positionManagerState.lastReview=review;
      positionManagerState.history=[review,...positionManagerState.history].slice(0,20);
      if(existing&&String(existing.state||'').toUpperCase()==='ACTIVE'){
        existing.lastPositionReview=review;
        existing.entryPrice=existing.entryPrice??position.entryPrice;
        existing.quantity=existing.quantity??position.quantity;
        leaderAnalysisState.bySymbol[position.symbol]=existing;
        writeLeaderAnalysisState();
      }
      try{store.journal('POSITION_REVIEW',position.symbol,review);}catch{}
      try{store.recordLearning?.('POSITION_REVIEW',position.symbol,{side:position.side,setup:lifecycle.setup,originTF:lifecycle.originTF,ownerTF:lifecycle.ownerTF,decision:action,confidence:advisory?.plan?.confidence,review});}catch{}
      if(urgent&&runnerRow&&jevExit?.ok===true&&jevExit?.called===true){runnerRow.urgentReviewConsumedAt=urgentAt;runnerEvent(runnerRow,'URGENT_REVIEW_CONSUMED',{reason:runnerRow.urgentReviewReason||null,action,requestedAt:urgentAt,latencyMs:clock()-urgentAt});writeRunnerState();}
      return {ok:true,...review,urgentReview:urgent};
    }catch(e){
      const reason=String(e?.message||e).slice(0,180);
      positionManagerState.lastError=reason;
      return {ok:false,skipped:false,reason};
    }finally{positionReviewBusy=false;}
  }

  // =====================================================================
  // CLAUDE_V111_TRAILING_RUNNER — TP3 yerine iz süren stop.
  // TP1 dolunca stop başabaşa (+ücret), TP2 dolunca kalan runner momentum merdiveninin en yüksek
  // destekleyen TF swing'iyle izlenir; momentum tükenirse 1m swing'e sıkılaşır. Stop asla genişlemez.
  // Orijinal closePosition stop pozisyon açıkken hiç iptal edilmez; yeni stoplar reduce-only'dir.
  // Borsa hatası tekrarlanırsa sabit TP3 yeniden konur (CLAUDE_V111_RUNNER_TP3_FALLBACK).
  // Her kayıt GİRİŞ anındaki moduna göre yönetilir: sonradan config SHADOW/OFF yapılsa da BINDING ile
  // açılmış (TP3'süz) pozisyon korunmaya ve kapanışta temizlenmeye devam eder.
  // =====================================================================
  const runnerFile=path.join(root,'data','claude-v111-runner-state.json');
  let runnerState=(()=>{try{const x=JSON.parse(fs.readFileSync(runnerFile,'utf8'));return x&&typeof x==='object'&&x.bySymbol&&typeof x.bySymbol==='object'?{orphans:[],...x}:{bySymbol:{},orphans:[]};}catch{return {bySymbol:{},orphans:[]};}})();
  let runnerBusy=false;
  let runnerLast=null;
  function writeRunnerState(){
    try{
      fs.mkdirSync(path.dirname(runnerFile),{recursive:true});
      const tmp=runnerFile+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(runnerState,null,2),'utf8');
      fs.renameSync(tmp,runnerFile);
    }catch{}
  }
  function runnerEvent(row,kind,data={}){
    const ev={at:new Date(clock()).toISOString(),kind,...data};
    // CLAUDE_V113: kalıcı sayaçlar (olay listesi 20 ile sınırlı; uzun iz sürmede PHASE kaybolmasın).
    if(kind==='PHASE'&&['TRAILING','BREAKEVEN'].includes(String(data?.to||'').toUpperCase())&&!row.tp1ReachedAt)row.tp1ReachedAt=clock();
    if(kind==='STOP_MOVED')row.stopMoveCount=Number(row.stopMoveCount||0)+1;
    row.events=[...(Array.isArray(row.events)?row.events:[]),ev].slice(-20);
    try{store.journal('CLAUDE_V111_RUNNER',row.symbol,{kind,mode:row.mode,phase:row.phase,side:row.side,...data});}catch{}
  }
  function runnerBinding(row){return row?.mode==='BINDING'&&row?.runnerOrdersLive===true;}
  function runnerOrderRefs(row){
    // Bu işleme ait (bilinen) tüm koşullu emirler: algoId veya clientAlgoId.
    const refs=[];
    for(const id of [...(row.runnerAlgoIds||[]),...(row.pendingCancel||[]),...(row.tpAlgoIds||[]),row.tp3FallbackAlgoId,row.originalStopAlgoId]){
      if(id!==null&&id!==undefined&&id!=='')refs.push({algoId:String(id)});
    }
    for(const cid of row.unknownClientAlgoIds||[])if(cid)refs.push({clientAlgoId:String(cid)});
    return refs;
  }
  function registerRunner({intent,result,mode,lane=null}){
    const symbol=String(result?.symbol||intent?.symbol||'').toUpperCase();
    if(!/^[A-Z0-9]{2,28}$/.test(symbol))return null;
    const prev=runnerState.bySymbol?.[symbol];
    if(prev&&prev.phase!=='CLOSED'&&runnerBinding(prev)){
      // Aynı sembolde yeni giriş = eski pozisyon kapanmış; eski emirler artık (inceleme bulgusu #4c).
      runnerState.orphans=[...(Array.isArray(runnerState.orphans)?runnerState.orphans:[]),...runnerOrderRefs(prev).map(r=>({...r,symbol}))].slice(-60);
    }
    const row={
      symbol,
      side:String(result?.side||intent?.side||'').toUpperCase(),
      mode,
      runnerOrdersLive:result?.runner?.enabled===true,
      entryPrice:finite(intent?.entryPrice),
      initialQty:finite(result?.executedQty),
      tpQty:Array.isArray(result?.tpQuantities)?result.tpQuantities.map(finite):null,
      originalTpQty:Array.isArray(result?.tpQuantities)?result.tpQuantities.map(finite):null,
      originalStopPrice:finite(intent?.stopPrice),
      originalStopAlgoId:result?.stopAlgoId??null,
      tpAlgoIds:Array.isArray(result?.tpAlgoIds)?result.tpAlgoIds.slice(0,3):[],
      tpPlaced:Number(result?.runner?.tpPlaced||(Array.isArray(result?.tpAlgoIds)?result.tpAlgoIds.length:2))||2,
      takeProfit3:finite(intent?.takeProfit3),
      takeProfit1:finite(intent?.takeProfit1),takeProfit2:finite(intent?.takeProfit2),
      managementStyle:intent?.managementStyle||null,
      targetProfile:intent?.targetProfile||null,
      partialProfile:intent?.partialProfile||null,
      partialFractions:Array.isArray(intent?.partialFractions)?intent.partialFractions.slice(0,3).map(finite):null,
      breakevenRule:intent?.breakevenRule||null,
      trailRule:intent?.trailRule||null,
      originTF:String(intent?.originTF||'').toLowerCase(),
      lane:lane?String(lane).toUpperCase():null,
      estimatedLiquidationPrice:finite(intent?.estimatedLiquidationPrice),
      requestedLeverage:finite(intent?.requestedLeverage),
      currentStop:finite(intent?.stopPrice),
      shadowStop:null,
      runnerAlgoIds:[],
      runnerStopQty:null,
      pendingCancel:[],
      unknownClientAlgoIds:[],
      phase:'INITIAL',
      failures:0,
      tp3FallbackPlaced:false,
      createdAt:clock(),
      lastActionAt:0,
      events:[]
    };
    runnerState.bySymbol[symbol]=row;
    runnerEvent(row,'REGISTERED',{runnerOrdersLive:row.runnerOrdersLive,entryPrice:row.entryPrice,initialQty:row.initialQty,tpQty:row.tpQty,tpPlaced:row.tpPlaced,originTF:row.originTF,partialProfile:row.partialProfile,partialFractions:row.partialFractions,breakevenRule:row.breakevenRule,trailRule:row.trailRule});
    writeRunnerState();
    return row;
  }
  function runnerSummary(){
    const rows=Object.values(runnerState.bySymbol||{}).filter(x=>x&&typeof x==='object');
    return {
      mode:claudeV111.readConfig().runnerMode,
      open:rows.filter(x=>x.phase!=='CLOSED').length,
      orphansPending:Array.isArray(runnerState.orphans)?runnerState.orphans.length:0,
      rows:rows.sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)).slice(0,6).map(x=>({
        symbol:x.symbol,side:x.side,mode:x.mode,phase:x.phase,runnerOrdersLive:x.runnerOrdersLive===true,
        entryPrice:finite(x.entryPrice),currentStop:finite(x.currentStop),shadowStop:finite(x.shadowStop),
        trailTf:x.lastDesired?.trail?.tf||null,lastReason:x.lastDesired?.reason||x.lastDesired?.basis||null,partialProfile:x.partialProfile||null,breakevenRule:x.breakevenRule||null,trailRule:x.trailRule||null,
        failures:Number(x.failures||0),tp3FallbackPlaced:x.tp3FallbackPlaced===true
      })),
      last:runnerLast,
      guard:guardSummary()
    };
  }
  async function cancelRefs(refs,creds){
    const failed=[],done=[];
    for(const r of refs){
      const res=await transport.cancelAlgoOrder({algoId:r.algoId,clientAlgoId:r.clientAlgoId,credentials:creds});
      // -2011 (bilinmeyen/zaten kapanmış emir) de "yok" demektir; tekrar denenmez.
      const gone=res.ok===true||Number(res.exchangeError?.code)===-2011||Number(res.exchangeError?.code)===-2013;
      (gone?done:failed).push(r);
    }
    return {done,failed};
  }
  async function manageRunner(row,cfg,creds){
    const snap=await transport.positionSnapshot({symbol:row.symbol,side:row.side,credentials:creds});
    if(!snap.ok)return {symbol:row.symbol,ok:false,reason:snap.reason};
    if(snap.qty>0){row.lastObservedQuantity=snap.qty;row.lastObservedQuantityAt=clock();}
    const binding=runnerBinding(row);
    if(!(snap.qty>0)){
      row.phase='CLOSED';
      row.closedAt=clock();
      let cleanup=null;
      // Pozisyon kapandı: bu işleme ait artık koşullu emirler sonraki pozisyonu etkilemesin.
      if(binding||row.guardOrdersPlaced===true){
        const c=await cancelRefs(runnerOrderRefs(row),creds);
        cleanup={cancelled:c.done.length,failed:c.failed.length};
        if(c.failed.length)runnerState.orphans=[...(runnerState.orphans||[]),...c.failed.map(r=>({...r,symbol:row.symbol}))].slice(-60);
      }
      runnerEvent(row,'CLOSED',{cleanup});
      return {symbol:row.symbol,ok:true,phase:'CLOSED',action:'CLOSED',cleanup};
    }
    // CLAUDE_R2544_4_RUNNER_PHASE: JEV kısmi / guard kademeli azaltması TP1 dolumu DEĞİLDİR. 29.09 MARSCOIN:
    // 0,13R'deki JEV kısmisi fazı TRAILING yapıp stopu başabaşa çekiyordu. Faz yalnız borsa TP dolumlarıyla ilerler.
    let phase=claudeV111.runnerPhase({initialQty:row.initialQty,tpQty:row.tpQty,remainingQty:snap.qty+(finite(row.mgmtReducedQty)||0),stepSize:snap.stepSize,tpPlaced:row.tpPlaced||2});
    if(row.profitBudgetVersion==='R2544.35'){
      const paid=Math.max(0,row.initialQty-snap.qty-(finite(row.mgmtReducedQty)||0)),tol=(finite(snap.stepSize)||0)/2;
      phase=paid<=tol?'INITIAL':snap.qty<=row.tpQty[2]+tol?'TRAILING':paid>=row.tpQty[0]-tol?(Number(row.tpPlaced)===1?'TRAILING':'BREAKEVEN'):'INITIAL';
    }
    if(phase!==row.phase){runnerEvent(row,'PHASE',{from:row.phase,to:phase,remainingQty:snap.qty});row.phase=phase;}
    // CLAUDE_R2544_POSITION_GUARD: runner'dan ÖNCE koruma (likidasyon + scalp/trade kuralları).
    const guarded=await applyPositionGuard(row,snap,phase,creds);
    if(guarded)return guarded;
    if(row.profitBudgetPending){
      const repaired=await profitBudget.restore(row,creds);
      if(!repaired.ok)return {symbol:row.symbol,ok:false,phase,action:'PROFIT_BUDGET_PENDING',reason:repaired.reason};
    }
    if(binding&&Array.isArray(row.pendingCancel)&&row.pendingCancel.length){
      const c=await cancelRefs(row.pendingCancel.map(id=>({algoId:id})),creds);
      row.pendingCancel=c.failed.map(r=>r.algoId);
    }
    if(!['BREAKEVEN','TRAILING'].includes(phase))return {symbol:row.symbol,ok:true,phase,action:'NONE'};
    let unified=null;
    if(phase==='TRAILING'){try{unified=await workerUnifiedContext({symbol:row.symbol,side:row.side});}catch{unified=null;}}
    const lane=unified?tradeLanesV111.analyzeTradeLanes(unified,row.side,null):null;
    const currentStop=binding?finite(row.currentStop):(finite(row.shadowStop)??finite(row.originalStopPrice));
    let desired=claudeV111.desiredRunnerStop({
      side:row.side,phase,entryPrice:finite(snap.entryPrice)??row.entryPrice,markPrice:snap.markPrice,
      currentStop,frames:unified?.frames||{},lane,originTF:row.originTF,preferredTrailRule:row.trailRule||null,tickSize:snap.tickSize,config:cfg
    });
    row.lastDesired={...desired,at:new Date(clock()).toISOString()};
    // TP dolunca runner stop miktarı pozisyondan büyük kalmasın (hedge modunda red riski; bulgu #8).
    const tolQty=(finite(snap.stepSize)||0)/2;
    const oversized=binding&&row.runnerAlgoIds?.length>0&&finite(row.runnerStopQty)!==null&&row.runnerStopQty>snap.qty+tolQty;
    if(!desired.ok&&oversized&&finite(row.currentStop)!==null)desired={ok:true,target:finite(row.currentStop),basis:'RESIZE_AFTER_TP_FILL',phase,trail:desired.trail||null};
    if(!desired.ok)return {symbol:row.symbol,ok:true,phase,action:'HOLD',reason:desired.reason};
    if(!binding){
      row.shadowStop=desired.target;
      runnerEvent(row,'SHADOW_STOP',{target:desired.target,basis:desired.basis,trailTf:desired.trail?.tf||null,markPrice:snap.markPrice});
      return {symbol:row.symbol,ok:true,phase,action:'SHADOW',target:desired.target};
    }
    const now=clock();
    if(!oversized&&now-Number(row.lastActionAt||0)<cfg.runnerReplaceCooldownSec*1000)return {symbol:row.symbol,ok:true,phase,action:'COOLDOWN'};
    row.lastActionAt=now;
    const clientAlgoId=('CR'+row.symbol.slice(0,10)+now.toString(36)).slice(0,36);
    const placed=await transport.placeRunnerStop({
      symbol:row.symbol,side:row.side,hedgeMode:snap.hedgeMode,quantity:snap.qty,triggerPrice:desired.target,
      clientAlgoId,credentials:creds
    });
    if(!placed.ok){
      row.failures=Number(row.failures||0)+1;
      // Zaman aşımı: istek gitmiş olabilir; clientAlgoId ile izlenir ve kapanışta iptal edilir (bulgu #4a).
      if(placed.requestSent!==false)row.unknownClientAlgoIds=[...(row.unknownClientAlgoIds||[]),clientAlgoId].slice(-10);
      runnerEvent(row,'STOP_MOVE_FAILED',{target:desired.target,reason:placed.reason,exchangeError:placed.exchangeError||null,failures:row.failures});
      if(row.failures>=cfg.runnerMaxFailuresBeforeTp3&&!row.tp3FallbackPlaced&&finite(row.takeProfit3)!==null){
        const q3=Array.isArray(row.tpQty)?finite(row.tpQty[2]):null;
        const tp=await transport.placeTakeProfit({
          symbol:row.symbol,side:row.side,hedgeMode:snap.hedgeMode,quantity:Number(row.tpPlaced)===1?snap.qty:Math.min(q3??snap.qty,snap.qty),triggerPrice:row.takeProfit3,
          clientAlgoId:('CT'+row.symbol.slice(0,10)+now.toString(36)).slice(0,36),credentials:creds
        });
        row.tp3FallbackPlaced=tp.ok===true;
        row.tp3FallbackAlgoId=tp.algoId??null;
        runnerEvent(row,'TP3_FALLBACK',{ok:tp.ok===true,reason:tp.reason||null});
      }
      return {symbol:row.symbol,ok:false,phase,action:'STOP_MOVE_FAILED',reason:placed.reason};
    }
    const previous=(row.runnerAlgoIds||[]).slice();
    row.runnerAlgoIds=[placed.algoId];
    row.runnerStopQty=snap.qty;
    const from=row.currentStop;
    row.currentStop=desired.target;
    row.failures=0;
    const c=await cancelRefs(previous.map(id=>({algoId:id})),creds);
    // İptal edilemeyen eski runner stop takipte kalır ve sonraki turda yeniden denenir (bulgu #4b).
    row.pendingCancel=[...(row.pendingCancel||[]),...c.failed.map(r=>r.algoId)].slice(-10);
    runnerEvent(row,'STOP_MOVED',{from,to:desired.target,basis:desired.basis,trailTf:desired.trail?.tf||null,algoId:placed.algoId,cancelled:c.done.length,cancelFailed:c.failed.length});
    return {symbol:row.symbol,ok:true,phase,action:'STOP_MOVED',target:desired.target};
  }
  // =====================================================================
  // CLAUDE_R2544_POSITION_GUARD: açık pozisyon ultra takip (10 sn). Yalnız reduce-only koruma.
  // =====================================================================
  function guardSummary(){
    const rows=Object.values(runnerState.bySymbol||{}).filter(x=>x&&typeof x==='object'&&x.phase!=='CLOSED');
    return {mode:positionGuard.readConfig(root).mode,rows:rows.slice(0,6).map(x=>({symbol:x.symbol,side:x.side,lane:positionGuard.laneOf(x),
      currentStop:finite(x.currentStop),estimatedLiquidationPrice:finite(x.estimatedLiquidationPrice),exchangeLiquidationPrice:finite(x.exchangeLiquidationPrice),
      mfeR:finite(x.guardMfeR),maeR:finite(x.guardMaeR),last:x.guardLast||null}))};
  }
  async function applyPositionGuard(row,snap,phase,creds){
    const gcfg=positionGuard.readConfig(root);
    if(gcfg.mode==='OFF')return null;
    const now=clock();
    const ev=positionGuard.evaluateGuard({row,snap,phase,now,config:gcfg});
    const m=ev.metrics||{};
    if(Number.isFinite(m.mfeR)){
      const prevMfe=finite(row.guardMfeR);
      if(prevMfe===null||m.mfeR>prevMfe){row.guardMfeR=m.mfeR;row.guardMfeAt=now;}
      else row.guardMfeR=m.mfeR;
    }
    if(Number.isFinite(m.progressR)){
      const prevMae=finite(row.guardMaeR);
      if(prevMae===null||m.progressR<prevMae){row.guardMaeR=m.progressR;row.guardMaeAt=now;}
      else row.guardMaeR=Math.min(prevMae,m.progressR);
    }
    row.guardLast={at:new Date(now).toISOString(),action:ev.action,reason:ev.reason,progressR:m.progressR??null,mfeR:m.mfeR??null,liquidationPrice:m.liquidationPrice??null,liquidationSource:m.liquidationSource||null};
    // R2544.28: adverse move asks JEV for an early strategic review; normal cadence remains 5m.
    if(String(phase||'INITIAL').toUpperCase()==='INITIAL'&&Number.isFinite(m.progressR)&&m.progressR<=-0.35&&now-Number(row.urgentReviewRequestedAt||0)>=120000){
      row.urgentReviewRequestedAt=now;row.urgentReviewReason='ADVERSE_PROGRESS_R';writeRunnerState();
      try{store.journal('JEV_POSITION_URGENT_REVIEW_REQUEST',row.symbol,{reason:row.urgentReviewReason,progressR:m.progressR,mfeR:m.mfeR??null});}catch{}
    }
    // Likidasyon tutarlılığı: tahmin (emir öncesi) vs Binance (açık pozisyon) bir kez kaydedilir.
    const exLiq=finite(snap?.liquidationPrice);
    if(exLiq!==null&&exLiq>0&&!row.liqCheckedAt){
      row.liqCheckedAt=now;row.exchangeLiquidationPrice=exLiq;
      const est=finite(row.estimatedLiquidationPrice);
      runnerEvent(row,'LIQUIDATION_CHECK',{estimated:est,exchange:exLiq,marginMode:snap?.marginMode||null,
        deviationPct:est!==null&&est>0?Number((Math.abs(est-exLiq)/exLiq*100).toFixed(4)):null,
        estimateConservative:est===null?null:(String(row.side).toUpperCase()==='LONG'?est>=exLiq:est<=exLiq)});
    }else if(exLiq!==null&&exLiq>0)row.exchangeLiquidationPrice=exLiq;
    if(ev.action==='NONE')return null;
    if(gcfg.mode==='SHADOW'){
      if(row.guardShadowReason!==ev.reason){row.guardShadowReason=ev.reason;runnerEvent(row,'GUARD_SHADOW',{action:ev.action,reason:ev.reason,target:ev.target,metrics:m});}
      return null;
    }
    if(ev.action==='CLOSE'){
      if(now-Number(row.guardCloseAttemptAt||0)<10000)return {symbol:row.symbol,ok:true,phase,action:'GUARD_CLOSE_PENDING',reason:ev.reason};
      row.guardCloseAttemptAt=now;
      const r=await profitBudget.close({row,credentials:creds,reason:ev.reason});
      runnerEvent(row,'GUARD_CLOSE',{reason:ev.reason,ok:r?.ok===true,fullyClosed:r?.fullyClosed===true,executedQty:r?.executedQty??null,remainingQty:r?.remainingQty??null,error:r?.ok===true?null:(r?.reason||null),exchangeError:r?.exchangeError?{code:r.exchangeError.code??null,msg:String(r.exchangeError.msg||'').slice(0,240)}:null,requestSent:r?.requestSent===true,clientOrderId:r?.clientOrderId||null,closeVerification:r?.closeVerification||null,metrics:m});
      leaderHealthEvent('POSITION_GUARD',{symbol:row.symbol,stage:'CLOSE',reason:ev.reason,ok:r?.ok===true});
      return {symbol:row.symbol,ok:r?.ok===true,phase,action:'GUARD_CLOSE',reason:ev.reason};
    }
    if(ev.action==='SCALE_OUT'){
      // CLAUDE_R2544_4_SCALE_OUT: 0,5R'de bir kez kısmi azaltma (reduce-only MARKET). Başabaş stopu sonraki turda.
      if(now-Number(row.scaleOutAttemptAt||0)<10000)return {symbol:row.symbol,ok:true,phase,action:'GUARD_SCALE_OUT_PENDING',reason:ev.reason};
      row.scaleOutAttemptAt=now;
      const r=runnerBinding(row)?await profitBudget.reduce({row,fraction:ev.fraction,credentials:creds,reason:'GUARD_SCALE_OUT'}):await transport.reducePositionMarket({symbol:row.symbol,side:row.side,fraction:ev.fraction,credentials:creds,reason:'GUARD_SCALE_OUT'});
      const okR=r?.ok===true&&(r?.orderPlaced!==false||r?.recovered===true);
      if(okR){
        row.scaleOutDone=true;row.scaleOutAt=now;
        if(!runnerBinding(row))row.mgmtReducedQty=(finite(row.mgmtReducedQty)||0)+(finite(r?.executedQty)||0);
      }else{
        row.scaleOutFailures=Number(row.scaleOutFailures||0)+1;
        if(row.scaleOutFailures>=3){row.scaleOutDone=true;row.scaleOutSkipped=true;} // döngü yok: başabaş kuralı devralır
      }
      runnerEvent(row,'GUARD_SCALE_OUT',{reason:ev.reason,ok:okR,fraction:ev.fraction,executedQty:r?.executedQty??null,remainingQty:r?.remainingQty??null,error:okR?null:(r?.reason||null),metrics:m});
      leaderHealthEvent('POSITION_GUARD',{symbol:row.symbol,stage:'SCALE_OUT',reason:ev.reason,ok:okR});
      writeRunnerState();
      return {symbol:row.symbol,ok:okR,phase,action:'GUARD_SCALE_OUT',reason:ev.reason};
    }
    if(now-Number(row.guardLastActionAt||0)<gcfg.tightenCooldownSec*1000)return {symbol:row.symbol,ok:true,phase,action:'GUARD_COOLDOWN',reason:ev.reason};
    row.guardLastActionAt=now;
    const clientAlgoId=('CG'+row.symbol.slice(0,10)+now.toString(36)).slice(0,36);
    const placed=await transport.placeRunnerStop({symbol:row.symbol,side:row.side,hedgeMode:snap.hedgeMode,quantity:snap.qty,triggerPrice:ev.target,clientAlgoId,credentials:creds});
    if(!placed?.ok){
      row.guardFailures=Number(row.guardFailures||0)+1;
      if(placed?.requestSent!==false)row.unknownClientAlgoIds=[...(row.unknownClientAlgoIds||[]),clientAlgoId].slice(-10);
      runnerEvent(row,'GUARD_STOP_FAILED',{target:ev.target,reason:ev.reason,error:placed?.reason||null,failures:row.guardFailures});
      // Likidasyon koruması stop koyamıyorsa pozisyon kapatılır (fail-closed).
      if(row.guardFailures>=3&&ev.reason==='GUARD_STOP_NEAR_LIQUIDATION'){
        const r=await profitBudget.close({row,credentials:creds,reason:'GUARD_LIQUIDATION_STOP_UNPLACEABLE'});
        runnerEvent(row,'GUARD_CLOSE',{reason:'GUARD_LIQUIDATION_STOP_UNPLACEABLE',ok:r?.ok===true,fullyClosed:r?.fullyClosed===true,error:r?.ok===true?null:(r?.reason||null),exchangeError:r?.exchangeError?{code:r.exchangeError.code??null,msg:String(r.exchangeError.msg||'').slice(0,240)}:null,closeVerification:r?.closeVerification||null});
        return {symbol:row.symbol,ok:r?.ok===true,phase,action:'GUARD_CLOSE',reason:'GUARD_LIQUIDATION_STOP_UNPLACEABLE'};
      }
      return {symbol:row.symbol,ok:false,phase,action:'GUARD_STOP_FAILED',reason:placed?.reason||null};
    }
    const previous=(row.runnerAlgoIds||[]).slice();
    row.runnerAlgoIds=[placed.algoId];
    row.runnerStopQty=snap.qty;
    const from=row.currentStop;
    row.currentStop=ev.target;
    row.guardOrdersPlaced=true;
    row.guardFailures=0;
    const c=await cancelRefs(previous.map(id=>({algoId:id})),creds);
    row.pendingCancel=[...(row.pendingCancel||[]),...c.failed.map(r=>r.algoId)].slice(-10);
    runnerEvent(row,'GUARD_STOP_MOVED',{from,to:ev.target,reason:ev.reason,algoId:placed.algoId,metrics:m});
    leaderHealthEvent('POSITION_GUARD',{symbol:row.symbol,stage:'STOP_MOVED',reason:ev.reason,to:ev.target});
    return {symbol:row.symbol,ok:true,phase,action:'GUARD_STOP_MOVED',target:ev.target,reason:ev.reason};
  }

  async function runnerTick(){
    const cfg=claudeV111.readConfig();
    const rows=Object.values(runnerState.bySymbol||{}).filter(x=>x&&typeof x==='object'&&x.phase!=='CLOSED');
    const orphans=Array.isArray(runnerState.orphans)?runnerState.orphans:[];
    // OFF yalnız yeni izlemeyi durdurur; BINDING ile açılmış pozisyonlar korunmaya devam eder (bulgu #3).
    // CLAUDE_R2544: position-guard açıksa runner OFF olsa da tüm açık kayıtlar korunur.
    const guardOn=positionGuard.readConfig(root).mode!=='OFF';
    const active=cfg.runnerMode==='OFF'&&!guardOn?rows.filter(runnerBinding):rows;
    if(!active.length&&!orphans.length)return {ok:true,skipped:true,reason:cfg.runnerMode==='OFF'?'RUNNER_OFF':'RUNNER_NO_POSITION'};
    if(runnerBusy)return {ok:true,skipped:true,reason:'RUNNER_BUSY'};
    const creds=currentCredentials();
    if(!credentialsReady(creds))return {ok:true,skipped:true,reason:'RUNNER_CREDENTIALS_REQUIRED'};
    runnerBusy=true;
    const results=[];
    try{
      if(orphans.length){
        const c=await cancelRefs(orphans.slice(0,10),creds);
        runnerState.orphans=[...c.failed,...orphans.slice(10)];
        results.push({symbol:'*',ok:true,action:'ORPHAN_CLEANUP',cancelled:c.done.length,failed:c.failed.length});
      }
      for(const row of active.slice(0,4)){
        try{results.push(await manageRunner(row,cfg,creds));}
        catch(e){row.lastError=String(e?.message||e).slice(0,200);results.push({symbol:row.symbol,ok:false,reason:row.lastError});}
      }
      // Kapanmış kayıtlar 24 saat sonra temizlenir.
      for(const [k,v] of Object.entries(runnerState.bySymbol||{})){
        if(v?.phase==='CLOSED'&&clock()-Number(v.closedAt||0)>86400000)delete runnerState.bySymbol[k];
      }
      writeRunnerState();
      runnerLast={at:new Date(clock()).toISOString(),results};
      return {ok:true,results};
    }finally{runnerBusy=false;}
  }

  // =====================================================================
  // CLAUDE_V112_SCALP_FAST_LANE + CLAUDE_V112_CONCURRENT_REVALIDATION (20 sn, Vision ile eşzamanlı)
  // 1) Worker'ın kapanmış-mum tetiği gördüğü planlar Vision bitmesini beklemeden yeniden doğrulanır → Jev.
  // 2) Legacy modda momentum fast-lane korunur. JEV SOVEREIGN modda ise bu timer yalnız
  //    radar attention hızlandırıcısıdır; 2/3 TF, hard-15m veto veya scanner yönü stratejik kapı değildir.
  //    JEV PASS-1 kanıtı seçer, PASS-2 LONG/SHORT/WAIT kararını verir.
  // =====================================================================
  function fastLaneRecord(kind,data){
    const ev={at:new Date(clock()).toISOString(),kind,...data};
    fastLaneState.history=[ev,...fastLaneState.history].slice(0,20);
    return ev;
  }
  function fastLaneSummary(){
    const cfg=claudeV111.readConfig();
    return {
      mode:cfg.scalpFastLane,
      busy:fastLaneBusy,
      lastTickAt:fastLaneState.lastTickAt,
      lastSignal:fastLaneState.lastSignal,
      lastResult:fastLaneState.lastResult,
      history:fastLaneState.history.slice(0,8),
      preMoveScan:fastLaneState.lastPreMoveScan||null,
      lossStreak:{count:lossStreak.count,symbols:lossStreak.symbols.slice(),pause:lossStreakPause()},
      reentryCooldown:[...reentryCooldown.entries()].filter(([,v])=>Number(v.until)>clock()).map(([symbol,v])=>({symbol,side:v.side,exitType:v.exitType,netPnl:v.netPnl,remainingMin:Math.ceil((Number(v.until)-clock())/60000)})).slice(0,8),
      chasePriority:[...fastLanePriority.entries()].map(([symbol,v])=>({symbol,reason:v.reason,untilMs:Number(v.until)||null,runs:Number(v.runs||0)})).slice(0,6)
    };
  }
  // CLAUDE_V112_POSITION_SLOTS_REST (kullanıcı kuralı): açık pozisyon sayısı panel max'a ulaştıysa
  // yeni giriş analizi yapılmaz — Vision, hızlı hat/Jev ve plan worker'lar dinlenir. Açık pozisyon
  // yönetimi (runner, pozisyon incelemesi, çıkış) sürer. Yer açılınca bir sonraki turda kendiliğinden
  // devam eder. Emir tarafı zaten risk kapısında OPEN_POSITION_CAP_REACHED ile kapalıdır; bu kapı boşa
  // Jev/Vision harcamasını ve dar boğaz gürültüsünü önler. Hesap okunamazsa dinlenmez (analiz sürer,
  // risk kapısı emirde yine korur).
  let slotRest={active:false,since:null,openPositions:null,maxOpenPositions:null,checkedAt:null,skips:0};
  function endRest(reason){
    if(!slotRest.active)return;
    leaderHealthEvent('POSITION_REST',{stage:'END',reason,openPositions:slotRest.openPositions,maxOpenPositions:slotRest.maxOpenPositions});
    try{store.journal('CLAUDE_V112_POSITION_REST',null,{stage:'END',reason,openPositions:slotRest.openPositions,maxOpenPositions:slotRest.maxOpenPositions,since:slotRest.since,skips:slotRest.skips});}catch{}
    slotRest={active:false,since:null,openPositions:slotRest.openPositions,maxOpenPositions:slotRest.maxOpenPositions,checkedAt:new Date(clock()).toISOString(),skips:0};
  }
  async function positionSlotsFull(maxOpenPositions){
    if(claudeV111.readConfig().restWhenPositionsFull!==true){endRest('RULE_OFF');return false;}
    const max=Number(maxOpenPositions);
    if(!Number.isInteger(max)||max<1){endRest('MAX_INVALID');return false;}
    // Ek Binance isteği yok: 30 sn'lik pozisyon defteri (CLAUDE_V113_POSITION_LEDGER) kullanılır; defter
    // 90 sn'den eskiyse dinlenilmez (analiz sürer; emirde risk kapısı yine korur).
    const ledgerAge=ledgerState.at?clock()-Date.parse(ledgerState.at):Infinity;
    if(!ledgerState.ok||!(ledgerAge>=0&&ledgerAge<=90000)){endRest('LEDGER_STALE');return false;}
    const slots=capacity({open:(ledgerState.open||[]).filter(p=>!activeTop3For(p.symbol)&&!activeAnlikFor(p.symbol)),pending:pendingOrders,max,now:clock()}); // R2544.57: İlk 3 lots have their own slots
    const open=slots.used;
    const at=new Date(clock()).toISOString();
    const full=open>=max;
    if(full&&!slotRest.active){
      slotRest={active:true,since:at,openPositions:open,maxOpenPositions:max,checkedAt:at,skips:0};
      leaderHealthEvent('POSITION_REST',{stage:'START',openPositions:open,maxOpenPositions:max});
      try{store.journal('CLAUDE_V112_POSITION_REST',null,{stage:'START',openPositions:open,maxOpenPositions:max});}catch{}
    }else if(!full&&slotRest.active){
      leaderHealthEvent('POSITION_REST',{stage:'END',openPositions:open,maxOpenPositions:max});
      try{store.journal('CLAUDE_V112_POSITION_REST',null,{stage:'END',openPositions:open,maxOpenPositions:max,since:slotRest.since,skips:slotRest.skips});}catch{}
      slotRest={active:false,since:null,openPositions:open,maxOpenPositions:max,checkedAt:at,skips:0};
    }else{
      slotRest={...slotRest,openPositions:open,maxOpenPositions:max,checkedAt:at};
    }
    if(full)slotRest.skips++;
    return full;
  }
  function positionRestStatus(){
    return {enabled:claudeV111.readConfig().restWhenPositionsFull===true,...slotRest};
  }
  async function scalpFastLaneTick(){
    if(yalnizFibo())return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'}; // R2544.374
    if(positionReviewBusy||hasPendingUrgentReview())return {ok:true,skipped:true,reason:'URGENT_POSITION_REVIEW_PRIORITY'};
    const cfg=claudeV111.readConfig();
    // SHADOW/OFF: Jev çağrılmaz, emir yok. BINDING: Vision'ı beklemeden Jev'e.
    if(cfg.scalpFastLane==='OFF')return {ok:true,skipped:true,reason:'FAST_LANE_OFF'};
    if(fastLaneBusy)return {ok:true,skipped:true,reason:'FAST_LANE_BUSY'};
    fastLaneBusy=true;
    try{
      const la=readLeaderAutoConfig();
      if(!la.ok||la.config?.enabled!==true)return {ok:true,skipped:true,reason:'LEADER_AUTO_DISABLED'};
      if(await positionSlotsFull(la.config.maxOpenPositions))return {ok:true,skipped:true,reason:'FAST_LANE_REST_POSITIONS_FULL',openPositions:slotRest.openPositions,maxOpenPositions:slotRest.maxOpenPositions};
      if(lossStreakPause())return {ok:true,skipped:true,reason:'FAST_LANE_REST_LOSS_STREAK',lossStreak:lossStreakPause()};
      const generation=armGeneration;
      const now=clock();
      fastLaneState.lastTickAt=Number.isFinite(now)?new Date(now).toISOString():null;
      for(const [k,v] of fastLaneSeen)if(now-Number(v||0)>6*3600000)fastLaneSeen.delete(k);
      fastLaneJevCalls=fastLaneJevCalls.filter(t=>now-t<3600000);
      const binding=cfg.scalpFastLane==='BINDING';
      const jevBudgetOk=fastLaneJevCalls.length<cfg.fastLaneMaxJevPerHour;
      const body={
        requestedMarginQuote:la.config.marginQuote,
        requestedLeverage:la.config.leverage,
        requestedMaxOpenPositions:la.config.maxOpenPositions,
        allowLong:la.config.allowLong,
        allowShort:la.config.allowShort,
        analysisOnly:!armedNow()
      };
      const sideAllowed=side=>(side==='LONG'&&la.config.allowLong)||(side==='SHORT'&&la.config.allowShort);
      const run=async(kind,sym,side,extra)=>{
        fastLaneSymbol=sym;
        fastLaneJevCalls.push(now);
        try{return await executeLeaderExclusive({...body,claudeFastLane:{kind,symbol:sym,side,...extra}},generation);}
        finally{fastLaneSymbol=null;}
      };
      if(pipeline?.sovereignFlow===true){
        // JEV SOVEREIGN fast attention: no 2/3 TF gate, no 15m strategic veto,
        // no scanner-side qualification. Radar only selects which symbol reaches
        // JEV sooner; JEV PASS-1 decides which evidence workers fetch.
        if(!jevBudgetOk)return {ok:true,skipped:true,reason:'JEV_SOVEREIGN_FAST_ATTENTION_HOURLY_CAP'};
        let scan;
        try{scan=await scanner.scan();}catch{return {ok:false,reason:'SCANNER_UNAVAILABLE'};}
        const candidates=selectDeepCandidates(scan,24)
          .filter(c=>/^[A-Z0-9]{1,28}USDT$/.test(String(c?.symbol||'').toUpperCase()))
          .filter(c=>!reentryBlock(c?.symbol))
          .filter(c=>String(leaderAnalysisState.bySymbol?.[String(c?.symbol||'').toUpperCase()]?.state||'').toUpperCase()!=='ACTIVE');
        const cooldownMs=60000;
        const symOf=c=>String(c?.symbol||'').toUpperCase();
        const eligible=candidates.filter(c=>{
          const sym=symOf(c);
          if(!sym||sym===leaderVisionSymbol)return false;
          const last=Number(fastLaneSeen.get('JEVATTN|'+sym)||0);
          return !last||now-last>=cooldownMs;
        });
        const fresh=freshAttention(eligible,{history:leaderAnalysisState.bySymbol,attempts:attentionAttempts,seen:fastLaneSeen,now,cooldownMs});
        eligible.splice(0,eligible.length,...fresh.map(x=>x.candidate));
        fastAttentionTurns++;
        const fairnessTurn=fastAttentionTurns%3===0;
        let chosen=fairnessTurn?(eligible[0]||null):null,selection=fairnessTurn?'LEAST_RECENT_ATTENTION':'SCANNER_ORDER',preMove=null;
        // (a) CLAUDE_R2544_CHASE_REQUEUE: fiyatı kaçan sembol 20 sn sonra taze veriyle (soğuma beklemeden) yeniden.
        for(const [psym,pv] of (chosen?[]:[...fastLanePriority.entries()])){
          if(!(Number(pv?.until)>now)){fastLanePriority.delete(psym);continue;}
          const hit=candidates.find(c=>symOf(c)===psym&&psym!==leaderVisionSymbol);
          if(hit&&now-Number(pv.lastRunAt||0)>=20000){chosen=hit;selection='CHASE_REQUEUE';pv.lastRunAt=now;pv.runs=Number(pv.runs||0)+1;if(pv.runs>=3)fastLanePriority.delete(psym);break;}
        }
        // (b) CLAUDE_R2544_PREMOVE: ilk 8 aday arasında hareket BAŞLAMADAN imza verenler öne alınır.
        if(!chosen&&eligible.length&&market&&typeof market.preMoveProbe==='function'){
          // Kapsama: 24 adayın tamamı 3 turda taranır (her tur 8, dönen pencere); top24/erken ilgi de görülür.
          const start=eligible.length>8?(fastLanePreMoveOffset%eligible.length):0;
          const pool=[...eligible.slice(start),...eligible.slice(0,start)].slice(0,8);
          fastLanePreMoveOffset+=8;
          const timeout=(pr,ms)=>Promise.race([pr,new Promise(r=>setTimeout(()=>r(null),ms))]);
          // R2544.27e: reuse the scanner's already-computed 1m/3m closed-candle preMove evidence
          // while the scan is fresh; only fall back to a new REST probe if the scan is stale.
          const scanFresh=Number(scan?.cacheAgeMs||0)<=SCAN_PREMOVE_REUSE_MS;
          const probes=await Promise.all(pool.map(c=>{
            if(scanFresh){
              const p=c?.preMove||null;
              return Promise.resolve({combined:p?{available:true,...p}:{available:false,state:'NONE'},source:'SCANNER_PREMOVE'});
            }
            return timeout(market.preMoveProbe(symOf(c)),5000).catch(()=>null);
          }));
          const ranked=pool.map((c,i)=>({c,p:probes[i]?.combined||null,i}))
            .filter(x=>x.p&&x.p.available&&['IGNITION','PRE_MOVE'].includes(x.p.state))
            .sort((a,b)=>b.p.priority-a.p.priority||a.i-b.i);
          fastLaneState.lastPreMoveScan={at:new Date(now).toISOString(),checked:pool.length,
            hits:ranked.slice(0,5).map(x=>({symbol:symOf(x.c),state:x.p.state,direction:x.p.direction,priority:x.p.priority,frame:x.p.frame}))};
          if(ranked.length){chosen=ranked[0].c;preMove=ranked[0].p;selection='PRE_MOVE_'+ranked[0].p.state;}
          // CLAUDE_R2544_16_NEAR_EXPLOSION: hızlı hattın bulduğu ön-hareket imzaları tarayıcının 'patlamaya yakın' havuzuna yazılır.
          try{if(ranked.length&&typeof scanner?.recordPreMoveHits==='function')scanner.recordPreMoveHits(ranked.slice(0,5).map(x=>({symbol:symOf(x.c),state:x.p.state,direction:x.p.direction,priority:x.p.priority,frame:x.p.frame})),'FAST_LANE');}catch{}
        }
        if(!chosen)chosen=eligible[0]||null;
        if(!chosen)return {ok:true,skipped:true,reason:'JEV_SOVEREIGN_FAST_ATTENTION_NO_SYMBOL',checked:candidates.length};
        const sym=symOf(chosen);
        fastLaneSeen.set('JEVATTN|'+sym,now);
        fastLaneState.lastSignal=fastLaneRecord('JEV_ATTENTION',{symbol:sym,selection,preMove:preMove?{state:preMove.state,direction:preMove.direction,priority:preMove.priority,frame:preMove.frame,reasons:preMove.reasons}:null,source:chosen.deepScanReason||null,targetSources:Array.isArray(chosen.targetSources)?chosen.targetSources.slice(0,8):[]});
        if(preMove){try{store.journal('CLAUDE_R2544_PREMOVE_ATTENTION',sym,{selection,state:preMove.state,direction:preMove.direction,priority:preMove.priority,frame:preMove.frame,triggers:preMove.triggers,reasons:preMove.reasons});}catch{}}
        leaderHealthEvent('FAST_LANE',{fastKind:'JEV_ATTENTION',symbol:sym,applied:true});
        const out=await run('JEV_ATTENTION',sym,null,{selection,preMove});
        fastLaneState.lastResult=fastLaneRecord('RESULT',{symbol:sym,kind:'JEV_ATTENTION',execution:out?.execution||null,orderPlaced:out?.orderPlaced===true,planStatus:out?.plan?.status||null,jevAction:out?.jevDecision?.action||null,reasons:(out?.reasons||[]).slice(0,4)});
        return {ok:true,kind:'JEV_ATTENTION',symbol:sym,result:out};
      }
      const vetoed=out=>String(out?.plan?.reason||'').startsWith('JEV_')||(Array.isArray(out?.reasons)&&out.reasons.some(r=>String(r).startsWith('JEV_')));
      // (1) Tetiği görülmüş Vision planları: Vision'ı beklemeden Jev'e (yalnız BINDING).
      if(binding&&jevBudgetOk&&claudeV109.readConfig().deterministicTriggerMode==='BINDING'){
        for(const row of Object.values(leaderAnalysisState.bySymbol||{})){
          const sym=String(row?.symbol||'').toUpperCase();
          if(!sym||sym===leaderVisionSymbol||!sideAllowed(String(row?.side||'').toUpperCase()))continue;
          const ri=claudeV111.revalidationIntent(row,{now});
          if(!ri)continue;
          const key='REVAL|'+sym+'|'+String(row.workerEscalatedAt||'');
          if(fastLaneSeen.has(key))continue;
          let stored=null;
          try{stored=typeof store?.latestJournal==='function'?store.latestJournal('PLAN',sym):null;}catch{stored=null;}
          if(claudeV111.revalidationPrecheck({stored,intent:ri,now}).ok!==true)continue;
          fastLaneSeen.set(key,now);
          fastLaneState.lastSignal=fastLaneRecord('REVALIDATION',{symbol:sym,side:ri.side,triggerTF:ri.triggerTF,triggerPrice:ri.triggerPrice});
          leaderHealthEvent('FAST_LANE',{fastKind:'REVALIDATION',symbol:sym,side:ri.side,tf:ri.triggerTF});
          const out=await run('REVALIDATION',sym,ri.side,{revalIntent:ri});
          fastLaneState.lastResult=fastLaneRecord('RESULT',{symbol:sym,kind:'REVALIDATION',execution:out?.execution||null,orderPlaced:out?.orderPlaced===true,planStatus:out?.plan?.status||null,reasons:(out?.reasons||[]).slice(0,4)});
          return {ok:true,kind:'REVALIDATION',symbol:sym,result:out};
        }
      }
      // (2) Momentum scalp sinyali.
      let scan;
      try{scan=await scanner.scan();}catch{return {ok:false,reason:'SCANNER_UNAVAILABLE'};}
      const candidates=selectDeepCandidates(scan,16)
        .filter(executionEligible)
        .filter(c=>sideAllowed(String(c?.side||'').toUpperCase()))
        .filter(c=>claudeV111.isMomentumCandidate(c).momentum);
      let checked=0;
      const maxDev=readPolicy(root)?.maxEntryDeviationPct??0.5;
      for(const c of candidates){
        if(checked>=cfg.fastLaneMaxSymbolsPerTick)break;
        const sym=String(c?.symbol||'').toUpperCase();
        if(!sym||sym===leaderVisionSymbol)continue;
        const lastSym=Number(fastLaneSeen.get('SYM|'+sym)||0);
        if(lastSym&&now-lastSym<cfg.fastLaneSymbolCooldownMin*60000)continue;
        const vetoUntil=Number(fastLaneSeen.get('VETO|'+sym)||0);
        if(vetoUntil&&now<vetoUntil)continue;
        if(String(leaderAnalysisState.bySymbol?.[sym]?.state||'').toUpperCase()==='ACTIVE')continue;
        checked++;
        let unified=null;
        try{unified=await workerUnifiedContext(c);}catch{unified=null;}
        if(!unified)continue;
        const sig=claudeV112.scalpFastLaneSignal({candidate:c,unified,maxEntryDeviationPct:maxDev});
        if(!sig.ok)continue;
        // Aynı kırılım (sembol+yön+TF+kapanmış mum) bir kez işlenir; seviye her mumda değiştiği için anahtar mum zamanıdır.
        const key='SIG|'+sym+'|'+sig.side+'|'+sig.tf+'|'+String(sig.asOf||'');
        if(fastLaneSeen.has(key))continue;
        fastLaneSeen.set(key,now);
        fastLaneSeen.set('SYM|'+sym,now);
        const apply=binding&&jevBudgetOk;
        fastLaneState.lastSignal=fastLaneRecord('SCALP_SIGNAL',{symbol:sym,side:sig.side,tf:sig.tf,level:sig.level,livePrice:sig.livePrice,lane:sig.lane?.stage||null,momentum:sig.momentum?.tags||[],mode:cfg.scalpFastLane,jevBudgetOk});
        try{store.journal('CLAUDE_V112_FAST_LANE_SIGNAL',sym,{mode:cfg.scalpFastLane,applied:apply,jevBudgetOk,side:sig.side,tf:sig.tf,ownerTF:sig.ownerTF,level:sig.level,invalidation:sig.invalidation,livePrice:sig.livePrice,closedClose:sig.closedClose,lane:sig.lane,momentum:sig.momentum?.tags||[],chase:sig.chase||null});}catch{}
        leaderHealthEvent('FAST_LANE',{fastKind:'SCALP_SIGNAL',symbol:sym,side:sig.side,tf:sig.tf,applied:apply});
        if(!apply)return {ok:true,kind:'SCALP_SIGNAL',symbol:sym,applied:false,signal:sig,reason:binding?'FAST_LANE_JEV_HOURLY_CAP':'FAST_LANE_SHADOW'};
        const out=await run('SCALP',sym,sig.side,{signal:{...sig,maxEntryDeviationPct:maxDev}});
        if(vetoed(out))fastLaneSeen.set('VETO|'+sym,now+cfg.fastLaneVetoCooldownMin*60000);
        fastLaneState.lastResult=fastLaneRecord('RESULT',{symbol:sym,kind:'SCALP',execution:out?.execution||null,orderPlaced:out?.orderPlaced===true,planStatus:out?.plan?.status||null,reasons:(out?.reasons||[]).slice(0,4)});
        return {ok:true,kind:'SCALP',symbol:sym,result:out};
      }
      return {ok:true,skipped:true,reason:'FAST_LANE_NO_SIGNAL',checked};
    }catch(e){
      fastLaneState.lastResult=fastLaneRecord('ERROR',{reason:String(e?.message||e).slice(0,160)});
      return {ok:false,reason:String(e?.message||e).slice(0,160)};
    }finally{fastLaneBusy=false;}
  }

  // R2544.146 (kullanıcı 10.11: "IP değişirse Binance'te API girip uygulamadan / Office'ten PC'ye vereyim"): a key saved through
  // updateCredentials is used at once (no restart); the next start reads the same DPAPI files.
  let credentialsOverride = null;
  function currentCredentials() {
    return credentialsOverride || resolveCredentials(root, credentials);
  }
  async function updateCredentials({ apiKey, apiSecret, source } = {}) {
    const k = String(apiKey || '').trim(), s = String(apiSecret || '').trim();
    if (!/^[A-Za-z0-9]{16,128}$/.test(k) || !/^[A-Za-z0-9]{16,128}$/.test(s)) return { ok:false, reasons:['CREDENTIALS_FORMAT_INVALID'] };
    // never swap the key under a running LIVE (its stop / target management uses it); TEST may keep running
    if (!testModeNow() && armedNow()) return { ok:false, reasons:['LIVE_RUNNING_RETURN_TO_TEST_FIRST'] };
    const fresh = { apiKey:k, apiSecret:s };
    let acc;
    try {
      await transport._syncServerTime();
      acc = await transport._fetchJsonReal('GET', '/fapi/v3/account', { credentials:fresh, signed:true });
    } catch (e) {
      return { ok:false, reasons:['BINANCE_REJECTED_NEW_KEY'], detail:{ status:e?.status ?? null, code:e?.body?.code ?? null, msg:String(e?.body?.msg || e?.message || '').slice(0,120) } };
    }
    const walletBalance = finite(acc?.totalWalletBalance), availableBalance = finite(acc?.availableBalance);
    if (walletBalance === null || availableBalance === null) return { ok:false, reasons:['BINANCE_ACCOUNT_SUMMARY_INVALID'] };
    try {
      saveDpapi(path.join(root, 'config', 'binance-api-key.dpapi'), k);
      saveDpapi(path.join(root, 'config', 'binance-api-secret.dpapi'), s);
    } catch (e) { return { ok:false, reasons:['CREDENTIALS_SAVE_FAILED'], detail:{ error:String(e?.message || e).slice(0,60) } }; }
    credentialsOverride = fresh;
    accountSummaryCache = { at:0, value:null }; realWalletCache = { at:0, value:null };
    try { store.journal('BINANCE_CREDENTIALS_UPDATED', null, { keyTail:k.slice(-4), source:String(source || 'API').slice(0,20), walletBalance, availableBalance }); } catch {}
    return { ok:true, keyTail:k.slice(-4), walletBalance, availableBalance };
  }

  function armedNow() {
    if (!armState.armed) return false;
    const now = clock();
    if (!Number.isFinite(now) || now >= armState.expiresAt) {
      registry.revokeAll();
      armState = { armed:false, armedAt:null, expiresAt:null };
      armSource = null;
      lastDisarmReason = 'ARM_EXPIRED';
      return false;
    }
    return true;
  }

  function normalizeLeaderAuto(raw, policy) {
    const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const enabled = current.enabled === true;
    const marginQuote = finite(current.marginQuote);
    const leverage = finite(current.leverage);
    const maxOpenPositions = finite(current.maxOpenPositions);
    const burstMarginQuote = finite(current.burstMarginQuote) ?? marginQuote;
    const burstFreeMarginFraction = finite(current.burstFreeMarginFraction) ?? 0.50;
    const burstMaxLeverage = finite(current.burstMaxLeverage) ?? 25; // R2544.46: sizing never exceeds 25x
    const allowLong = current.allowLong === true;
    const allowShort = current.allowShort === true;
    const reasons = [];
    if (enabled) {
      if (marginQuote === null || marginQuote <= 0) reasons.push('LEADER_AUTO_MARGIN_INVALID');
      if (leverage === null || !Number.isInteger(leverage) || leverage < 1 || leverage > 125) reasons.push('LEADER_AUTO_LEVERAGE_INVALID');
      if (maxOpenPositions === null || !Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 5) reasons.push('LEADER_AUTO_MAX_POSITIONS_INVALID');
      if (burstMarginQuote === null || burstMarginQuote <= 0) reasons.push('BURST_MARGIN_INVALID');
      if (burstFreeMarginFraction === null || burstFreeMarginFraction < 0.10 || burstFreeMarginFraction > 0.50) reasons.push('BURST_FREE_MARGIN_FRACTION_INVALID');
      if (burstMaxLeverage === null || !Number.isInteger(burstMaxLeverage) || burstMaxLeverage < 1 || burstMaxLeverage > 125) reasons.push('BURST_MAX_LEVERAGE_INVALID');
      if (!allowLong && !allowShort) reasons.push('LEADER_AUTO_DIRECTION_DISABLED');
    }
    return {
      ok:reasons.length === 0,
      config:{
        enabled,
        marginQuote,
        leverage,
        maxOpenPositions,
        burstMarginQuote,
        burstFreeMarginFraction,
        burstMaxLeverage,
        burstLiveEnabled:current.burstLiveEnabled===true, // R2544.51: real-money burst is opt-in
        allowLong,
        allowShort,
        intervalSec:30
      },
      reasons:[...new Set(reasons)]
    };
  }

  function readLeaderAutoConfig() {
    let raw = {};
    try {
      if (fs.existsSync(leaderAutoFile)) raw = JSON.parse(fs.readFileSync(leaderAutoFile, 'utf8'));
    } catch {
      return { ok:false, config:{ enabled:false, marginQuote:null, leverage:null, maxOpenPositions:null, burstMarginQuote:null, burstFreeMarginFraction:0.50, burstMaxLeverage:25, allowLong:false, allowShort:false, intervalSec:30 }, reasons:['LEADER_AUTO_CONFIG_INVALID'] };
    }
    const n=userSizing.readSizing(root,'normal',{marginQuote:raw.marginQuote,leverage:raw.leverage});
    const b=userSizing.readSizing(root,'burst',{marginQuote:raw.burstMarginQuote??raw.marginQuote,leverage:raw.burstMaxLeverage??25});
    return normalizeLeaderAuto({...raw,marginQuote:n.marginQuote,leverage:n.leverage,burstMarginQuote:b.marginQuote,burstMaxLeverage:b.leverage}, readPolicy(root));
  }

  function writeLeaderAutoConfig(config) {
    fs.mkdirSync(path.dirname(leaderAutoFile), { recursive:true });
    const tmp = leaderAutoFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { encoding:'utf8', mode:0o600 });
    fs.renameSync(tmp, leaderAutoFile);
  }

  function userSizingStatus(){
    const la=readLeaderAutoConfig().config||{},t=top3Lib.readTop3Config(root),z=z5Lib.readConfig(root),k=readSozConfig();
    const fallback={normal:{marginQuote:la.marginQuote,leverage:la.leverage},burst:{marginQuote:la.burstMarginQuote,leverage:la.burstMaxLeverage},
      top3:{marginQuote:t.marginQuote,leverage:t.leverage},zirve5:{marginQuote:z.marginQuote,leverage:z.leverage??t.leverage},kesif:{marginQuote:k.marginQuote,leverage:k.leverage}};
    return Object.fromEntries(userSizing.LANES.map(l=>[l,userSizing.readSizing(root,l,fallback[l])]));
  }
  function sizingUnchanged(lane,revision){
    try{const current=userSizingStatus()[lane];return current.revision===revision?{ok:true}:{ok:false,reasons:['SIZING_CHANGED_DURING_PREPARATION'],current};}
    catch{return {ok:false,reasons:['SIZING_STORE_UNREADABLE']};}
  }
  function top3EntryDispatchGuard(sig,lane,revision){
    if(sig?.soz&&!sozGate(readSozConfig()).ok)return {ok:false,reasons:['KESIF_ENTRY_PERMISSION_REVOKED']};
    return sizingUnchanged(lane,revision);
  }
  function normalSizingGuard(settings,expectedRevision){
    const current=userSizingStatus().normal;
    if(expectedRevision!==undefined&&current.revision!==expectedRevision)return {ok:false,reasons:['SIZING_CHANGED_DURING_PREPARATION'],current};
    if(!current.revision.startsWith('0-')&&(!settings.dynamic||settings.marginQuote!==current.marginQuote))
      return {ok:false,reasons:['SIZING_MARGIN_MISMATCH'],current};
    return {ok:true,revision:current.revision};
  }
  function configureUserSizing(body={}){
    const before=userSizingStatus(),lane=body.lane;
    if(!before[lane])return {ok:false,reasons:['SIZING_LANE_INVALID']};
    const allowed=['lane','marginQuote','leverage','expectedRevision','source'];
    if(Object.keys(body).some(k=>!allowed.includes(k)))return {ok:false,reasons:['SIZING_ONLY']};
    const result=userSizing.writeSizing(root,body,before[lane],before);
    if(result.ok){try{store.journal('USER_SIZING_ACCEPTED',null,{...result,source:body.source,mode:testModeNow()?'TEST':'LIVE'});}catch{}}
    return result;
  }
  function configureLeaderAuto(body = {}) {
    const policy = readPolicy(root);
    if (!policy.ok) return { ok:false, reasons:policy.reasons || ['LIVE_POLICY_REQUIRED'] };
    const existing = readLeaderAutoConfig().config || {};
    const merged = {
      ...existing,
      ...(body && typeof body === 'object' ? body : {})
    };
    const normalized = normalizeLeaderAuto(merged, policy);
    if (!normalized.ok) return normalized;
    try { writeLeaderAutoConfig(normalized.config); }
    catch { return { ok:false, reasons:['LEADER_AUTO_CONFIG_WRITE_FAILED'] }; }
    return { ok:true, ...normalized.config };
  }

  function leaderAutoStatus() {
    const cfg = readLeaderAutoConfig();
    const c = cfg.config || {};
    const policy=readPolicy(root);
    const effective=(cfg.ok&&policy.ok&&c.marginQuote&&c.leverage&&c.maxOpenPositions)
      ? requestedExecutionSettings({
          requestedMarginQuote:c.marginQuote,
          requestedLeverage:c.leverage,
          requestedMaxOpenPositions:c.maxOpenPositions
        },policy)
      : null;
    const lastExecutionRaw=String(lastLeaderAutoResult?.execution || '');
    // LEADER_STATUS_STALE_SUPPRESSION: Android may re-enable Leader AUTO immediately
    // after a PC restart. Do not present the pre-sync DISABLED tick as the current state.
    const suppressStaleDisabled=c.enabled === true && lastExecutionRaw === 'LEADER_AUTO_DISABLED';
    const activeBlock=armedNow()&&c.enabled&&lastExecutionRaw==='LEADER_AUTO_BLOCKED'&&clock()-Date.parse(leaderAutoLastTickAt||'')<60000&&(lastLeaderAutoResult?.reasons||[]).length>0;
    return {
      ok:cfg.ok,
      configured:Boolean(c.marginQuote && c.leverage && c.maxOpenPositions),
      enabled:c.enabled === true,
      marginQuote:c.marginQuote,
      leverage:c.leverage,
      maxOpenPositions:c.maxOpenPositions,
      burstMarginQuote:c.burstMarginQuote,
      burstFreeMarginFraction:c.burstFreeMarginFraction,
      burstMaxLeverage:c.burstMaxLeverage,
      burstSlots:1,
      effectiveLeverage:effective?.leverage ?? c.leverage ?? null,
      effectiveMaxOpenPositions:effective?.maxOpenPositions ?? c.maxOpenPositions ?? null,
      capacity:{...capacity({open:(ledgerState.open||[]).filter(p=>!activeTop3For(p.symbol)&&!activeAnlikFor(p.symbol)),pending:pendingOrders,max:c.maxOpenPositions||2,now:clock()}),known:ledgerState.ok&&clock()-Date.parse(ledgerState.at)<=90000},
      sizingAuthority:effective?.sizingAuthority || 'USER_PANEL_EXACT',
      sizingAdjustments:[],
      allowLong:c.allowLong === true,
      allowShort:c.allowShort === true,
      intervalSec:30,
      busy:leaderAutoBusy,
      activeBlocker:activeBlock?{reasons:lastLeaderAutoResult.reasons,at:leaderAutoLastTickAt}:null,
      lastExecution:suppressStaleDisabled ? null : (lastExecutionRaw || null),
      lastSymbol:lastLeaderAutoResult?.symbol || lastLeaderAutoResult?.leaderIntent?.symbol || null,
      lastOrderPlaced:lastLeaderAutoResult?.orderPlaced === true,
      lastReasons:suppressStaleDisabled ? [] : (Array.isArray(lastLeaderAutoResult?.reasons) ? lastLeaderAutoResult.reasons.slice(0,8) : []),
      lastTickAt:suppressStaleDisabled ? null : leaderAutoLastTickAt,
      lastHealthyAt:leaderAutoLastHealthyAt,
      consecutiveBlocked:suppressStaleDisabled ? 0 : leaderAutoConsecutiveBlocked,
      candidateCursor:leaderAutoCandidateCursor,
      diagnostics:leaderAutoLastDiagnostics,
      pipelinePolicy:{gpuMainline:false,mainline:'DETERMINISTIC_CPU_PACKET',visionMode:'AUDIT_ON_DEMAND',finalAuthority:'JEV'},
      analysisLifecycle:leaderLifecycleSummary(),
      health:leaderAutoHealthSnapshot(),
      planWorkers:{
        enabled:Boolean(market&&typeof pipeline?.buildUnifiedContext==='function'),
        busy:planWorkerBusy,
        cadenceSec:30,
        parallelWithVision:false,
        visionMode:'AUDIT_ON_DEMAND',
        routineRouter:'9ROUTER_FREE_TEXT',
        secondOpinion:freeWorker&&typeof freeWorker.status==='function'?freeWorker.status():{configured:false,model:'openrouter/free',freeOnly:true},
        lastReview:planWorkerState.lastReview,
        history:planWorkerState.history.slice(0,6)
      },
      reasons:cfg.reasons || []
    };
  }

  function recordLeaderAutoResult(result) {
    const nowIso = new Date(clock()).toISOString();
    leaderAutoLastTickAt = nowIso;
    lastLeaderAutoResult = result;
    leaderHealthEvent('TICK_RESULT',{
      execution:String(result?.execution || ''),
      symbol:String(result?.symbol || result?.leaderIntent?.symbol || ''),
      orderPlaced:result?.orderPlaced === true,
      reasons:Array.isArray(result?.reasons)?result.reasons.slice(0,8):[]
    });
    const execution = String(result?.execution || '');
    const blocked = execution === 'LEADER_AUTO_BLOCKED' || execution === 'LEADER_AUTO_TICK_FAILED' || execution === 'LEADER_AUTO_CONFIG_INVALID';
    if (blocked) leaderAutoConsecutiveBlocked += 1;
    else leaderAutoConsecutiveBlocked = 0;
    if (!blocked && execution !== 'LEADER_AUTO_BUSY' && execution !== 'LEADER_AUTO_DISABLED' && execution !== 'LEADER_AUTO_WAIT_ARM') {
      leaderAutoLastHealthyAt = nowIso;
    }
    return result;
  }

  async function shadowOutcomeTick() {
    const now=clock();
    const rows=Object.values(leaderAnalysisState.bySymbol||{})
      .filter(x=>x&&Number(x.shadowTriggeredAt||0)>0&&finite(x.shadowEntryPrice)!==null)
      .filter(x=>{
        const age=now-Number(x.shadowTriggeredAt||0);
        return (age>=15*60*1000&&finite(x.shadowOutcome15mPct)===null) ||
          (age>=60*60*1000&&finite(x.shadowOutcome60mPct)===null);
      })
      .sort((a,b)=>Number(a.shadowTriggeredAt||0)-Number(b.shadowTriggeredAt||0));
    if(!rows.length)return {ok:true,skipped:true,reason:'NO_SHADOW_OUTCOME_DUE'};
    const row=rows[0];
    try{
      const ticker=await transport._fetchJson('GET','/fapi/v1/ticker/price',{params:{symbol:row.symbol}});
      const price=finite(ticker?.price),entry=finite(row.shadowEntryPrice);
      if(price===null||entry===null||entry<=0)return {ok:false,reason:'SHADOW_PRICE_UNAVAILABLE'};
      const side=String(row.side||'').toUpperCase();
      const outcomePct=(side==='SHORT'?(entry-price)/entry:(price-entry)/entry)*100;
      const age=now-Number(row.shadowTriggeredAt||0);
      let changed=false;
      if(age>=15*60*1000&&finite(row.shadowOutcome15mPct)===null){
        row.shadowOutcome15mPct=Number(outcomePct.toFixed(4));row.shadowOutcome15mAt=now;changed=true;
        try{store.journal('SHADOW_OUTCOME_15M',row.symbol,{side,entryPrice:entry,markPrice:price,outcomePct:row.shadowOutcome15mPct,triggerTF:row.triggerTF,triggerLevelId:row.triggerLevelId});}catch{}
      }
      if(age>=60*60*1000&&finite(row.shadowOutcome60mPct)===null){
        row.shadowOutcome60mPct=Number(outcomePct.toFixed(4));row.shadowOutcome60mAt=now;changed=true;
        try{store.journal('SHADOW_OUTCOME_60M',row.symbol,{side,entryPrice:entry,markPrice:price,outcomePct:row.shadowOutcome60mPct,triggerTF:row.triggerTF,triggerLevelId:row.triggerLevelId});}catch{}
      }
      if(changed){
        leaderAnalysisState.bySymbol[row.symbol]=row;writeLeaderAnalysisState();
        leaderHealthEvent('SHADOW_OUTCOME',{symbol:row.symbol,outcome15mPct:row.shadowOutcome15mPct,outcome60mPct:row.shadowOutcome60mPct});
      }
      return {ok:true,symbol:row.symbol,changed,outcome15mPct:row.shadowOutcome15mPct,outcome60mPct:row.shadowOutcome60mPct};
    }catch(e){
      return {ok:false,reason:'SHADOW_PRICE_UNAVAILABLE',detail:String(e?.message||e).slice(0,160)};
    }
  }

  // R2544.59_SCAN_ONLY_5M: with the normal lane (OTO) off nothing trades on this scan; it only keeps the market view
  // (radar/attention/ladder) alive. A full scan pulls ~36 coins' detail, so it runs once per 5 min instead of every minute.
  // OTO on (TEST or LIVE), burst and the fast lane keep calling scanner.scan() directly, unchanged.
  const SCAN_ONLY_MS=300000;let scanOnlyAt=0;
  async function scanOnlyTick(){
    if(clock()-scanOnlyAt<SCAN_ONLY_MS)return {ok:true,skipped:true,execution:'LEADER_AUTO_SCAN_ONLY',orderPlaced:false,liveAllowed:false,reasons:['SCAN_ONLY_WAIT']};
    scanOnlyAt=clock();
    let scan;try{scan=await scanner.scan();}catch{return {ok:true,skipped:true,execution:'LEADER_AUTO_SCAN_ONLY',orderPlaced:false,liveAllowed:false,reasons:['SCANNER_UNAVAILABLE']};}
    const d=setLeaderAutoDiagnostics(scan,selectDeepCandidates(scan,pipeline?.sovereignFlow===true?24:16),true,true);
    return {ok:true,orderPlaced:false,liveAllowed:false,execution:'LEADER_AUTO_SCAN_ONLY',reasons:['NORMAL_LANE_OFF_SCAN_ONLY'],universeCount:d.universeCount,shortlistCount:d.shortlistCount};
  }
  async function leaderAutoTick() {
    // R2544.374: Fibo + hacim tek strateji iken normal hat ve piyasa taraması çalışmaz
    if(yalnizFibo()){leaderAutoLastTickAt=new Date(clock()).toISOString();return lastLeaderAutoResult={ok:true,skipped:true,execution:'YALNIZ_FIBO_HACIM',orderPlaced:false,liveAllowed:false,reasons:['YALNIZ_FIBO_HACIM']};}
    if (leaderAutoBusy) { leaderHealthEvent('SKIP',{reason:'LEADER_AUTO_BUSY'}); return { ok:true, skipped:true, execution:'LEADER_AUTO_BUSY', orderPlaced:false }; }
    if (positionReviewBusy||hasPendingUrgentReview()) { leaderHealthEvent('SKIP',{reason:'LEADER_AUTO_BACKGROUND_BUSY'}); return { ok:true, skipped:true, execution:'LEADER_AUTO_BACKGROUND_BUSY', orderPlaced:false }; }
    if (typeof pipeline?.isBusy==='function' && pipeline.isBusy()) { leaderHealthEvent('SKIP',{reason:'LEADER_AUTO_PIPELINE_BUSY'}); return { ok:true, skipped:true, execution:'LEADER_AUTO_PIPELINE_BUSY', orderPlaced:false }; }
    const cfg = readLeaderAutoConfig();
    if (!cfg.ok) return recordLeaderAutoResult({ ok:false, skipped:true, execution:'LEADER_AUTO_CONFIG_INVALID', orderPlaced:false, reasons:cfg.reasons });
    if (!cfg.config.enabled) {
      // R2544.57 (14.10 user: "DÜZELT TARAMA YOK"): with the normal lane off a running system still scans the market
      // (deterministic Binance universe -> radar target -> attention list). No JEV call and no order: those stay the normal lane's.
      if (armedNow()) return recordLeaderAutoResult(await scanOnlyTick());
      return recordLeaderAutoResult({ ok:true, skipped:true, execution:'LEADER_AUTO_DISABLED', orderPlaced:false });
    }
    try{await shadowOutcomeTick();}catch{}
    if (await positionSlotsFull(cfg.config.maxOpenPositions)) {
      return recordLeaderAutoResult({ ok:true, skipped:true, execution:'LEADER_AUTO_REST_POSITIONS_FULL', orderPlaced:false, liveAllowed:false,
        reasons:['CLAUDE_V112_POSITION_SLOTS_FULL'], openPositions:slotRest.openPositions, maxOpenPositions:slotRest.maxOpenPositions });
    }
    { const lp=lossStreakPause();
      if(lp)return recordLeaderAutoResult({ ok:true, skipped:true, execution:'LEADER_AUTO_REST_LOSS_STREAK', orderPlaced:false, liveAllowed:false, reasons:['LOSS_STREAK_PAUSE'], lossStreak:lp }); }
    const analysisOnly = !armedNow();
    leaderAutoBusy = true;
    try {
      const result = await executeLeader({
        requestedMarginQuote:cfg.config.marginQuote,
        requestedLeverage:cfg.config.leverage,
        requestedMaxOpenPositions:cfg.config.maxOpenPositions,
        allowLong:cfg.config.allowLong,
        allowShort:cfg.config.allowShort,
        analysisOnly
      });
      return recordLeaderAutoResult(result);
    } catch (e) {
      const result = {
        ok:false,
        orderPlaced:false,
        liveAllowed:false,
        execution:'LEADER_AUTO_TICK_FAILED',
        reasons:[String(e?.message || 'LEADER_AUTO_TICK_FAILED').slice(0,160)]
      };
      return recordLeaderAutoResult(result);
    } finally {
      leaderAutoBusy = false;
    }
  }

  // R2544.51 TEST / LIVE mode. TEST: every order goes to the paper exchange (no real order can leave).
  // Switching needs: disarmed, no real or paper position, no active burst, explicit confirmation.
  const TEST_WINDOW_HOURS=24;
  // R2544.52: the 24 h TEST window starts at the first start (arm) in TEST mode, not at the mode switch
  // (06.10: the clock ran 19 h while OTO was off and nothing was scanned).
  function tradingModeStatus(){
    const m=readTradingMode(root,defaultTradingMode),test=m.mode==='TEST',started=test?finite(m.testStartedAt):null;
    const hours=started?Math.max(0,(clock()-started)/3600000):null;
    return {ok:true,mode:m.mode,defaulted:m.defaulted===true,changedAt:m.changedAt||null,run:runStatus(),testStarted:started!==null,testStartedAt:started?new Date(started).toISOString():null,
      testWindowHours:TEST_WINDOW_HOURS,testElapsedHours:hours===null?null:Number(hours.toFixed(2)),testWindowComplete:hours!==null&&hours>=TEST_WINDOW_HOURS,
      realOrdersPossible:!test,paper:test||paper.hasExposure()?paper.summary():null};
  }
  function markTestStarted(now){
    const m=readTradingMode(root,defaultTradingMode);
    if(m.mode!=='TEST'||finite(m.testStartedAt))return;
    const {defaulted,...file}=m;
    try{writeTradingMode(root,{...file,mode:'TEST',changedAt:file.changedAt||new Date(now).toISOString(),testStartedAt:now});}catch{}
  }
  async function setTradingMode({mode,startBalance=null,restart=false}={}){
    const want=String(mode||'').toUpperCase();
    if(!['LIVE','TEST'].includes(want))return {ok:false,reasons:['TRADING_MODE_INVALID']};
    const cur=readTradingMode(root,defaultTradingMode);
    // TEST -> TEST with restart: new paper balance and a new 24 h window (same safety checks as a switch)
    if(cur.mode===want&&!cur.defaulted&&!(want==='TEST'&&restart===true))return {ok:true,unchanged:true,...tradingModeStatus()};
    const reasons=[];
    if(armedNow())reasons.push('DISARM_FIRST');
    if(burst.active.size>0)reasons.push('BURST_ACTIVE');
    if(fiboInst?.bekleyenEmir?.())reasons.push('FITIL_EMRI_CEKILIYOR'); // R2544.382: borsada bekleyen emir varken kip değişmez; emir en geç 1 sn içinde çekilir
    if(paper.hasExposure())reasons.push('TEST_POSITION_OPEN');
    if(Array.isArray(ledgerState.open)&&ledgerState.open.length)reasons.push('POSITION_OPEN');
    // a close not yet written to the journal would be tagged with the new mode
    if(burstClosePending.length||Object.values(leaderAnalysisState.bySymbol||{}).some(r=>String(r?.state||'').toUpperCase()==='ACTIVE'))reasons.push('POSITION_CLOSE_PENDING');
    if(want==='TEST'||cur.mode==='TEST'){
      // the real account must also be flat before either switch (a real lot must never be left unmanaged)
      try{const creds=currentCredentials();if(credentialsReady(creds)){const rows=await transport._fetchJsonReal('GET','/fapi/v3/positionRisk',{credentials:creds,signed:true});if(Array.isArray(rows)&&rows.some(x=>Math.abs(finite(x?.positionAmt)||0)>0))reasons.push('REAL_POSITION_OPEN');}}catch{/* unreadable real account: switch allowed; after TEST->LIVE any real lot shows in the ledger as before */}
    }
    if(spartacusInst?.hasCommanderExposure?.())reasons.push('SPARTACUS_COMMANDER_ENTRY_OR_POSITION');
    if(reasons.length)return {ok:false,mode:cur.mode,reasons:[...new Set(reasons)]};
    const now=clock();
    writeTradingMode(root,{mode:want,changedAt:new Date(now).toISOString(),testStartedAt:null,testAutoRun:want==='TEST'});
    if(want==='TEST')paper.reset(finite(startBalance)>0?finite(startBalance):paperStartBalance);
    paper.invalidateMode();accountSummaryCache={at:0,value:null};
    try{store.journal('TRADING_MODE_CHANGED',null,{from:cur.mode,to:want,restart:cur.mode===want,at:new Date(now).toISOString()});}catch{}
    return {ok:true,...tradingModeStatus()};
  }

  // ---------------------------------------------------------------------------------------------------------------
  // R2544.52 run control (user 07.10.2026: "TEST runs as if I had deposited 200 USD; when I press OTO aç it goes live
  // with my Binance balance and margin"). One supervisor owns the start/stop sequences:
  //   TEST autorun  : in TEST mode with testAutoRun the supervisor keeps OTO on and the controller armed (paper only;
  //                   the transport refuses every real write in TEST). An external OTO-off (APK) counts as a stop.
  //   GO_LIVE       : user's "OTO aç". Preflight on the REAL account (credentials, available balance >= OTO margin,
  //                   no real position), then paper lots are closed and their closes journaled as TEST, then the
  //                   mode becomes LIVE, OTO on, armed against Binance. Any failure returns to TEST autorun.
  //   GO_TEST       : user's "OTO kapat". OTO off at once (no new real entries); an open real position stays
  //                   armed and JEV-managed until flat; then the mode returns to TEST autorun (paper account kept).
  //   STOP          : everything off (autorun, OTO, arm). START_TEST / RESET_TEST restart the paper run.
  // A TEST arm can never survive in LIVE: the supervisor disarms it.
  // ---------------------------------------------------------------------------------------------------------------
  const SWITCH_TIMEOUT_MS=5*60000, AUTORUN_ARM_RETRY_MS=60000, LIVE_RENEW_BEFORE_MS=60*60000, LIVE_RENEW_LOG_MS=30*60000;
  const runState={liveSwitch:null,lastError:null,autorunArmFailAt:0,sawOtoOn:false,lastTickAt:null,liveRenewFailAt:0,liveRenewLogAt:0};
  let supervisorBusy=false;
  const autoRunOn=m=>m.mode==='TEST'&&m.testAutoRun!==false;
  function setAutoRun(on){
    const m=readTradingMode(root,defaultTradingMode);if(m.mode!=='TEST')return;
    const {defaulted,...file}=m;writeTradingMode(root,{...file,mode:'TEST',testAutoRun:on===true});
  }
  // R2544.78 (user 23.10: "otomatik yenileme olacak canlıda, ben istediğimde kapat / durdur diyeceğim sadece"): a LIVE started by
  // the user keeps its arm. The supervisor renews it in the last hour of the 24 h (a fresh Binance account probe each time) and
  // re-arms it after a PC restart. Only the user ends it: Durdur (STOP), TEST'e dön (once the real lots are flat), LIVE-KAPAT or
  // any other disarm. A failed probe widens nothing: the arm runs out, new entries stop, and it is retried every minute.
  function patchMode(fields){
    const m=readTradingMode(root,defaultTradingMode);if(m.defaulted)return false;
    const {defaulted,...file}=m,next={...file};
    for(const [k,v] of Object.entries(fields)){if(v===null||v===undefined)delete next[k];else next[k]=v;}
    if(JSON.stringify(next)===JSON.stringify(file))return false;
    writeTradingMode(root,next);paper.invalidateMode();return true;
  }
  function setLiveAutoRun(on,reason){
    const m=readTradingMode(root,defaultTradingMode);
    if(on===true&&m.mode!=='LIVE')return;
    if((m.liveAutoRun===true)===(on===true))return;
    if(patchMode({liveAutoRun:on===true?true:null}))runJournal(on===true?'LIVE_AUTORENEW_ON':'LIVE_AUTORENEW_OFF',{reason:String(reason||'').slice(0,60)});
  }
  function liveRenewLog(kind,payload,now){
    if(now-runState.liveRenewLogAt<LIVE_RENEW_LOG_MS)return;
    runState.liveRenewLogAt=now;runJournal(kind,payload);
  }
  async function renewArm(){
    const policy=readPolicy(root),creds=currentCredentials();
    if(!policy.ok)return {ok:false,reasons:policy.reasons||['LIVE_POLICY_REQUIRED']};
    if(!credentialsReady(creds))return {ok:false,reasons:['BINANCE_CREDENTIALS_REQUIRED']};
    const generation=armGeneration;
    try{
      await transport._syncServerTime();
      const account=await transport._fetchJson('GET','/fapi/v3/account',{credentials:creds,signed:true});
      if(!account||typeof account!=='object')throw new Error('BINANCE_ACCOUNT_PREFLIGHT_INVALID');
      await transport._fetchJson('GET','/fapi/v1/positionSide/dual',{credentials:creds,signed:true});
    }catch{return {ok:false,reasons:['BINANCE_FUTURES_CREDENTIAL_PROBE_FAILED']};}
    // a disarm (Durdur / LIVE-KAPAT) while the probe was out wins
    if(generation!==armGeneration||!armedNow()||readTradingMode(root,defaultTradingMode).liveAutoRun!==true)return {ok:false,reasons:['LIVE_ARM_CANCELLED']};
    armState={...armState,expiresAt:clock()+policy.armMinutes*60000};
    return {ok:true,expiresAt:new Date(armState.expiresAt).toISOString()};
  }
  async function liveRenewTick(now,m){
    if(m.mode!=='LIVE'||m.liveAutoRun!==true)return null;
    const armed=armedNow();
    if(armed&&armState.expiresAt-now>LIVE_RENEW_BEFORE_MS)return null;
    if(now-runState.liveRenewFailAt<AUTORUN_ARM_RETRY_MS)return {ok:true,waiting:'LIVE_RENEW_RETRY'};
    if(armed){
      const r=await renewArm();
      if(!r.ok){runState.liveRenewFailAt=now;runState.lastError={at:now,reasons:r.reasons};liveRenewLog('LIVE_ARM_RENEW_FAILED',{reasons:r.reasons,expiresAt:new Date(armState.expiresAt).toISOString()},now);return {ok:false,reasons:r.reasons};}
      runState.liveRenewFailAt=0;runState.liveRenewLogAt=0;runState.lastError=null;runJournal('LIVE_ARM_RENEWED',{expiresAt:r.expiresAt});
      return {ok:true,action:'LIVE_ARM_RENEWED'};
    }
    // expired (renewals failed for an hour) or the PC restarted: arm again with the same Binance probe as the user's start
    const a=await arm({confirmed:true,source:'LIVE_AUTORENEW'});
    if(!a.ok){runState.liveRenewFailAt=now;runState.lastError={at:now,reasons:a.reasons};liveRenewLog('LIVE_REARM_FAILED',{reasons:a.reasons},now);return {ok:false,reasons:a.reasons};}
    if(readTradingMode(root,defaultTradingMode).liveAutoRun!==true){disarm('LIVE_AUTORENEW_CANCELLED');return {ok:false,reasons:['LIVE_ARM_CANCELLED']};}
    runState.liveRenewFailAt=0;runState.liveRenewLogAt=0;runState.lastError=null;runJournal('LIVE_REARMED',{expiresAt:a.expiresAt});
    return {ok:true,action:'LIVE_REARMED'};
  }
  function applyMode(want,{resetPaper=false,balance=null,autoRun=false}={}){
    const cur=readTradingMode(root,defaultTradingMode),now=clock();
    writeTradingMode(root,{mode:want,changedAt:new Date(now).toISOString(),testStartedAt:null,testAutoRun:want==='TEST'&&autoRun===true});
    if(want==='TEST'&&resetPaper)paper.reset(finite(balance)>0?finite(balance):paperStartBalance);
    paper.invalidateMode();accountSummaryCache={at:0,value:null};
    try{store.journal('TRADING_MODE_CHANGED',null,{from:cur.mode,to:want,via:'RUN_CONTROL',resetPaper,at:new Date(now).toISOString()});}catch{}
  }
  function runJournal(kind,payload){try{store.journal(kind,null,{...payload,at:new Date(clock()).toISOString()});}catch{}}
  function switchWaitReasons(){
    const w=[];
    if(spartacusInst?.hasCommanderExposure?.())w.push('SPARTACUS_COMMANDER_ENTRY_OR_POSITION');
    if(testModeNow()&&paper.hasExposure())w.push('TEST_POSITION_OPEN');
    if(Array.isArray(ledgerState.open)&&ledgerState.open.length)w.push(testModeNow()?'TEST_POSITION_OPEN':'POSITION_OPEN');
    if(burst.active.size>0)w.push('BURST_ACTIVE');
    if(fiboInst?.bekleyenEmir?.())w.push('FITIL_EMRI_CEKILIYOR'); // R2544.382
    if(burstClosePending.length||Object.values(leaderAnalysisState.bySymbol||{}).some(r=>String(r?.state||'').toUpperCase()==='ACTIVE'))w.push('POSITION_CLOSE_PENDING');
    if(Object.keys(top3State.active||{}).length||(top3State.pendingCloses||[]).length)w.push('TOP3_CLOSE_PENDING'); // R2544.57: booked in their own mode
    return [...new Set(w)];
  }
  function stopEntries(reason){
    const o=configureLeaderAuto({enabled:false});
    for(const symbol of [...burst.armed.keys()]){burst.disarm(symbol,reason);candidateStream.localL2?.releaseReservation?.(symbol);}
    return o;
  }
  function failSwitch(reason,detail){
    const sw=runState.liveSwitch||{};
    if(sw.state==='CLOSING_TEST'||sw.state==='RESETTING_TEST'){
      if(readTradingMode(root,defaultTradingMode).mode!=='TEST')applyMode('TEST',{autoRun:true});else setAutoRun(true);
      runState.sawOtoOn=false;
    }
    runState.liveSwitch={state:'FAILED',target:sw.target||null,reason,detail:detail||null,at:clock()};
    runJournal('RUN_CONTROL_FAILED',{reason,detail:detail||null,target:sw.target||null});
    return {ok:false,reasons:[reason],detail:detail||null};
  }
  async function liveAccountPreflight(){
    const creds=currentCredentials();
    if(!credentialsReady(creds))return {ok:false,reasons:['BINANCE_CREDENTIALS_REQUIRED']};
    const la=readLeaderAutoConfig();

    // R2544.57: the selected lanes decide what goes live and how much free balance is needed (the larger lane margin).
    const lanes=readLanes(),t3=top3Lib.readTop3Config(root);
    // R2544.60: the normal system counts only with at least one of its sub-lanes chosen (burst alone stays TEST-only)
    // R2544.142 (kullanıcı 10.11: "hangi işlemi aktif etmek istiyorsam o aktif çalışmalı"): a selected vur-kaç is a lane like the others
    const normalLive=lanes.normal===true&&(lanes.scalp5m||lanes.trade15m||lanes.burst);
    if(normalLive&&(!la.ok||finite(la.config?.marginQuote)===null))return {ok:false,reasons:la.reasons?.length?la.reasons:['LEADER_AUTO_CONFIG_INVALID']};
    // R2544.67.2 (self-audit): İlk 3 counts only with a sub-strategy on; ZİRVE-5 is a lane of its own (alone it may go LIVE)
    const t3Live=t3.enabled===true&&(t3.rulesVersion!==2||t3.early?.enabled===true||t3.top?.enabled===true),z5=z5Lib.readConfig(root),z5Live=z5.enabled===true&&(z5.longEnabled===true||z5.shortEnabled===true);
    const sozC=readSozConfig(),sozLive=sozC.enabled===true&&sozWired(); // R2544.158 KEŞİF-SÖZ is a lane of its own (both CANLI buttons carry it)
    // R2544.211 (kullanıcı 01.12: sağ tarafı yalnız başına CANLI'ya alabilmek): ANLIK'ın CANLI anahtarı açıksa ANLIK de bir hattır; gereken bakiye ANLIK marjından
    let anlikLive=false,anlikMargin=null;try{const ac=anlikLib.readConfig(root);anlikLive=ac.enabled===true&&ac.exec?.live===true;anlikMargin=finite(ac.exec?.marginQuote);}catch{}
    let spLive=false,spMargin=null;try{const sc=spartacusLib.readConfig(root);if(sc.enabled===true&&sc.live===true){spLive=true;anlikLive=true;spMargin=finite(sc.marginQuote);}}catch{}
    // R2544.278 (08.12 19:41 SEPET CANLI düğmesi GO_LIVE'da LANES_NONE_SELECTED aldı; benim R277 eksiğim): SEPET'in CANLI anahtarı açıksa SEPET de bir hattır;
    // iki bacak (1 AL + 1 SAT) aynı anda açıldığı için gereken bakiye iki bacağın marjıdır
    let sepetLive=false,sepetMargin=null;try{const se=sepetLib.readConfig(root);if(se.enabled===true&&se.exec?.live===true){sepetLive=true;sepetMargin=finite(se.exec?.marginQuote);}}catch{}
    // R2544.372: FİBO + HACİM'in CANLI anahtarı açıksa o da bir hattır; tek strateji iken gereken bakiye yalnız onun bir işleminin marjıdır
    const fiboCfg=fiboInst?.readConfig?.()||null,fiboLive=fiboCfg?.live===true,yalnizFibo=fiboCfg?.tek===true;
    const alfaCfg=alfaInst?.readConfig?.()||null,alfaLive=alfaCfg?.live===true; // R2544.385: Alfa stratejisi kendi CANLI anahtarıyla; ikisinden biri açıksa CANLI'ya geçilir, anahtarı kapalı olan CANLI'da işlem açmaz
    if(yalnizFibo&&!fiboLive&&!alfaLive)return {ok:false,reasons:['FIBO_HACIM_CANLI_ANAHTARI_KAPALI']};
    if(!fiboLive&&!alfaLive)
    if(!normalLive&&!t3Live&&!z5Live&&!sozLive&&!anlikLive&&!sepetLive)return {ok:false,reasons:['LANES_NONE_SELECTED']};
    const sizes=userSizingStatus(),selected=[...(normalLive?[sizes.normal]:[]),...(normalLive&&lanes.burst?[sizes.burst]:[]),...(t3Live?[sizes.top3]:[]),...(z5Live?[sizes.zirve5]:[]),...(sozLive?[sizes.kesif]:[]),...(anlikLive&&anlikMargin>0?[{marginQuote:anlikMargin}]:[])];
    if(spLive&&spMargin>0)selected.push({marginQuote:spMargin});
    if(sepetLive&&sepetMargin>0)selected.push({marginQuote:2*sepetMargin});
    if(yalnizFibo)selected.length=0;if(fiboLive)selected.push({marginQuote:fiboCfg.marginQuote});if(alfaLive)selected.push({marginQuote:alfaCfg.marginQuote});
    // Automatic lanes have no fixed margin; the entry still computes their actual size.
    const need=Math.max(0,...selected.filter(x=>finite(x.marginQuote)>0).map(x=>userSizing.balanceRequirement(x.marginQuote,0).requiredAvailable));
    let acc,rows;
    try{
      acc=await transport._fetchJsonReal('GET','/fapi/v3/account',{credentials:creds,signed:true});
      rows=await transport._fetchJsonReal('GET','/fapi/v3/positionRisk',{credentials:creds,signed:true});
    }catch(e){return {ok:false,reasons:['BINANCE_ACCOUNT_UNREADABLE'],detail:{error:String(e?.message||e).slice(0,120)}};}
    const available=finite(acc?.availableBalance),wallet=finite(acc?.totalWalletBalance);
    if(available===null||available<=0||available<need)return {ok:false,reasons:['BINANCE_BALANCE_TOO_LOW'],detail:{available,wallet,required:need}};
    if(Array.isArray(rows)&&rows.some(x=>Math.abs(finite(x?.positionAmt)||0)>0))return {ok:false,reasons:['REAL_POSITION_OPEN'],detail:{symbols:rows.filter(x=>Math.abs(finite(x?.positionAmt)||0)>0).map(x=>x.symbol)}};
    return {ok:true,available,wallet,required:need,lanes:{normal:lanes.normal===true,top3:t3Live,zirve5:z5Live,anlik:anlikLive}};
  }
  // R2544.57: what a LIVE start switches on: OTO = normal lane selection; İlk 3 live = its own selection (the user confirmed LIVE).
  function applyLiveLanes(){
    const lanes=readLanes(),t3=top3Lib.readTop3Config(root);
    // R2544.142: like İlk 3 / ZİRVE-5, a selected vur-kaç goes LIVE with the user's LIVE confirmation (TEST = CANLI); not selected = off
    const o=configureLeaderAuto({enabled:lanes.normal===true,burstLiveEnabled:lanes.normal===true&&lanes.burst===true});if(!o.ok)return o;
    top3Lib.writeTop3Switches(root,{liveEnabled:t3.enabled===true});
    // R2544.67.2 (self-audit): "CANLI'ya geç (seçili hatlar)" also takes a selected ZİRVE-5 live (the user confirmed LIVE)
    const z5=z5Lib.readConfig(root);z5Lib.writeConfig(root,{liveEnabled:z5.enabled===true});
    runJournal('LIVE_LANES',{normal:lanes.normal===true,top3:t3.enabled===true,zirve5:z5.enabled===true});
    return {ok:true};
  }
  async function top3Settle(){if(top3Busy)return;top3Busy=true;try{await top3Manage();await top3FinalizeCloses();}catch{}finally{top3Busy=false;}}
  async function progressSwitch(now){
    const sw=runState.liveSwitch;
    if(sw.state==='CLOSING_TEST'||sw.state==='RESETTING_TEST'){
      if(!testModeNow())return failSwitch('MODE_CHANGED_DURING_SWITCH');
      if(spartacusInst?.hasCommanderPending?.()){
        const waiting=['SPARTACUS_COMMANDER_ENTRY_OR_POSITION'];sw.waiting=waiting;
        return now>sw.deadline?failSwitch('TEST_CLOSE_NOT_CONFIRMED',{waiting}):{ok:true,waiting};
      }
      if(paper.hasExposure()){top3MarkSystemClose(sw.state==='CLOSING_TEST'?'SWITCH_TO_LIVE':'TEST_RESET');const c=await paper.closeAll(sw.state==='CLOSING_TEST'?'TOLIVE':'TESTRESET');sw.paperClosed=(sw.paperClosed||0)+c.closed;}
      try{await positionLedgerTick();}catch{}
      await top3Settle();
      const wait=switchWaitReasons();
      if(wait.length){sw.waiting=wait;if(now>sw.deadline)return failSwitch('TEST_CLOSE_NOT_CONFIRMED',{waiting:wait});return {ok:true,waiting:wait};}
      if(sw.state==='RESETTING_TEST'){
        applyMode('TEST',{resetPaper:true,balance:sw.balance,autoRun:true});
        if(top3Lib.readTop3Config(root).enabled===true)top3StartWindow('TEST_RESET'); // R2544.57: a fresh paper account starts a fresh İlk 3 window
        runState.sawOtoOn=false;runState.liveSwitch={state:'DONE',target:'TEST_RESET',at:now,balance:sw.balance};
        runJournal('TEST_RESET_DONE',{balance:sw.balance});
        return {ok:true,action:'TEST_RESET_DONE'};
      }
      const pre=await liveAccountPreflight(); // the account may have changed while paper lots were closing
      if(!pre.ok)return failSwitch(pre.reasons[0],pre.detail);
      const pending=switchWaitReasons();
      if(pending.length){sw.waiting=pending;return {ok:true,waiting:pending};}
      applyMode('LIVE',{autoRun:false});
      const o=applyLiveLanes();
      if(!o.ok)return failSwitch('LEADER_AUTO_CONFIG_INVALID',{reasons:o.reasons});
      const a=await arm({confirmed:true,source:'USER_GO_LIVE'});
      if(!a.ok){stopEntries('LIVE_ARM_FAILED');return failSwitch('LIVE_ARM_FAILED',{reasons:a.reasons});}
      runState.liveSwitch={state:'LIVE_ON',target:'LIVE',at:now,available:pre.available,wallet:pre.wallet,required:pre.required};
      runJournal('LIVE_STARTED',{available:pre.available,wallet:pre.wallet,marginQuote:pre.required,paperClosed:sw.paperClosed||0});
      setLiveAutoRun(true,'USER_GO_LIVE'); // R2544.78
      return {ok:true,action:'LIVE_STARTED'};
    }
    if(sw.state==='LIVE_WIND_DOWN'){
      try{await positionLedgerTick();}catch{}
      await top3Settle();
      const wait=switchWaitReasons();
      if(wait.length){sw.waiting=wait;return {ok:true,waiting:wait};} // a real lot is managed until it is flat; no deadline
      if(armedNow())disarm('LIVE_WIND_DOWN_DONE');
      applyMode('TEST',{autoRun:true});
      runState.sawOtoOn=false;runState.liveSwitch={state:'DONE',target:'TEST',at:now};
      runJournal('BACK_TO_TEST',{});
      return {ok:true,action:'BACK_TO_TEST'};
    }
    return {ok:true,idle:true};
  }
  async function testSupervisorTick(){
    if(supervisorBusy)return {ok:true,skipped:true,reason:'SUPERVISOR_BUSY'};
    supervisorBusy=true;
    try{
      const now=clock();runState.lastTickAt=now;
      let m=readTradingMode(root,defaultTradingMode);
      // pre-R52 TEST file (no testAutoRun): TEST runs by itself only if OTO was on (the user's TEST was running); a
      // stopped system stays stopped, so the deploy check "not armed after restart" holds. Fresh 24 h window.
      if(m.mode==='TEST'&&!m.defaulted&&m.testAutoRun===undefined){
        const wasOn=readLeaderAutoConfig().config?.enabled===true;
        const {defaulted,...file}=m;writeTradingMode(root,{...file,testAutoRun:wasOn,testStartedAt:null,r52MigratedAt:new Date(now).toISOString()});
        paper.invalidateMode();m=readTradingMode(root,defaultTradingMode);runJournal('TEST_AUTORUN_MIGRATED',{testAutoRun:wasOn});
      }
      // R2544.78: a "TEST'e dön" in progress survives a restart; the LIVE arm is renewed until the user ends it
      if(!runState.liveSwitch&&m.mode==='LIVE'&&m.liveWindDownAt){runState.liveSwitch={state:'LIVE_WIND_DOWN',target:'TEST',requestedAt:Date.parse(m.liveWindDownAt)||now,restored:true};runJournal('LIVE_WIND_DOWN_RESTORED',{since:m.liveWindDownAt});}
      const renew=await liveRenewTick(now,m);
      const sw=runState.liveSwitch;
      if(sw&&['CLOSING_TEST','RESETTING_TEST','LIVE_WIND_DOWN'].includes(sw.state)){const p=await progressSwitch(now);return renew?.action&&!p?.action?{...p,action:renew.action}:p;}
      if(renew)return renew;
      if(m.mode!=='TEST'&&armSource==='TEST_AUTORUN'&&armedNow()){disarm('TEST_AUTORUN_MODE_LEFT');return {ok:true,action:'DISARMED_TEST_ARM_IN_LIVE'};}
      if(!autoRunOn(m))return {ok:true,idle:true,mode:m.mode};
      // R2544.57: the TEST run arms the paper account; OTO follows the "Normal sistem" lane selection (an OTO change from
      // the APK/API is recorded as that selection by the route). İlk 3 runs on its own switch.
      {const want=readLanes().normal===true,la=readLeaderAutoConfig();
        if(armedNow()&&(la.config?.enabled===true)!==want){const o=configureLeaderAuto({enabled:want});if(!o.ok){runState.lastError={at:now,reasons:o.reasons};return {ok:false,reasons:o.reasons};}runJournal('LANE_NORMAL_APPLIED',{enabled:want,reason:'TEST_AUTORUN'});}}
      runState.sawOtoOn=true;
      if(!armedNow()){
        if(now-runState.autorunArmFailAt<AUTORUN_ARM_RETRY_MS)return {ok:true,waiting:'ARM_RETRY'};
        const a=await arm({confirmed:true,source:'TEST_AUTORUN'});
        if(!a.ok){runState.autorunArmFailAt=now;runState.lastError={at:now,reasons:a.reasons};return {ok:false,reasons:a.reasons};}
        runState.lastError=null;
        if(readLanes().normal===true&&readLeaderAutoConfig().config?.enabled!==true){const o=configureLeaderAuto({enabled:true});if(o.ok)runJournal('LANE_NORMAL_APPLIED',{enabled:true,reason:'TEST_ARMED'});}
        return {ok:true,action:'TEST_ARMED'};
      }
      return {ok:true,running:true};
    }finally{supervisorBusy=false;}
  }
  async function runControl({action,testBalance=null}={}){
    const act=String(action||'').toUpperCase(),now=clock(),m=readTradingMode(root,defaultTradingMode);
    const busy=['CLOSING_TEST','RESETTING_TEST','LIVE_WIND_DOWN'].includes(runState.liveSwitch?.state);
    const done=extra=>({ok:true,...extra,tradingMode:tradingModeStatus()});
    if(act==='STOP'){
      runState.liveSwitch=null;setAutoRun(false);runState.sawOtoOn=false;
      setLiveAutoRun(false,'USER_STOP');patchMode({liveWindDownAt:null}); // R2544.78: Durdur ends the LIVE auto-renew
      const o=stopEntries('USER_STOP');if(armedNow())disarm('USER_STOP');
      // R2544.133 TEST = CANLI (09.11: 6.11 16:37 "Durdur" closed ONE at +11,9R; left to its plan it made +28R): STOP never closes
      // positions in either mode. LIVE real lots and TEST virtual lots both keep their stop/TP on the exchange (paper exchange for
      // TEST); their state is written to the brain. A flat TEST is RESET_TEST ("TEST'i sıfırla"); the switch to LIVE closes them.
      let paperClosed=0,snap=[];
      if(m.mode==='TEST'){try{snap=await top3OpenSnapshot('USER_STOP');}catch{}}
      const keptOpen=m.mode==='TEST'?Object.keys(paper.state?.positions||{}):[];
      runJournal('RUN_CONTROL',{action:act,mode:m.mode,paperClosed,keptOpen,lotsToBrain:snap.length});
      return o.ok===false?{ok:false,reasons:o.reasons}:done({action:act,paperClosed,keptOpen,lotsToBrain:snap.length});
    }
    if(busy)return {ok:false,reasons:['SWITCH_IN_PROGRESS'],tradingMode:tradingModeStatus()};
    if(act==='PAUSE_TEST'){
      // R2544.71 (user 21.10: "açık olan pozları beyine yaz deploy sonrası kapanacağından garantiye alalım"): the TEST deploy
      // stops NEW entries only. Open virtual lots stay open with their stop/TP on the paper exchange and their manager (as a
      // real account keeps its positions through a PC restart); the restart gap is caught up from 1m candles. Their state
      // at this moment is written to the brain first. R2544.133: STOP (Office "Durdur") keeps them too (TEST = CANLI).
      if(m.mode!=='TEST')return {ok:false,reasons:['NOT_IN_TEST_MODE']};
      runState.liveSwitch=null;setAutoRun(false);runState.sawOtoOn=false;
      const o=stopEntries('TEST_PAUSE');if(armedNow())disarm('TEST_PAUSE');
      let snap=[];try{snap=await top3OpenSnapshot('TEST_PAUSE');}catch{}
      const paperOpen=Object.keys(paper.state?.positions||{});
      runJournal('RUN_CONTROL',{action:act,mode:m.mode,keptOpen:paperOpen,lotsToBrain:snap.length});
      return o.ok===false?{ok:false,reasons:o.reasons}:done({action:act,keptOpen:paperOpen,lotsToBrain:snap.length});
    }
    if(act==='START_TEST'){
      if(m.mode!=='TEST')return {ok:false,reasons:['NOT_IN_TEST_MODE']};
      setAutoRun(true);runState.sawOtoOn=false;runState.autorunArmFailAt=0;runState.liveSwitch=null;
      runJournal('RUN_CONTROL',{action:act});
      const r=await testSupervisorTick();
      return r.ok===false?{ok:false,reasons:r.reasons,tradingMode:tradingModeStatus()}:done({action:act});
    }
    if(act==='RESET_TEST'){
      if(m.mode!=='TEST')return {ok:false,reasons:['NOT_IN_TEST_MODE']};
      const balance=finite(testBalance)>0?finite(testBalance):paperStartBalance;
      setAutoRun(false);runState.sawOtoOn=false;stopEntries('TEST_RESET');if(armedNow())disarm('TEST_RESET');
      runState.liveSwitch={state:'RESETTING_TEST',target:'TEST_RESET',requestedAt:now,deadline:now+SWITCH_TIMEOUT_MS,balance};
      runJournal('RUN_CONTROL',{action:act,balance});
      const r=await testSupervisorTick();
      return r.ok===false?{ok:false,reasons:r.reasons,detail:r.detail||null,tradingMode:tradingModeStatus()}:done({action:act,progress:r});
    }
    if(act==='GO_LIVE'){
      if(spartacusInst?.hasCommanderPending?.())return {ok:false,reasons:['SPARTACUS_COMMANDER_ENTRY_OR_POSITION']};
      if(m.mode==='LIVE'&&armedNow()){setLiveAutoRun(true,'USER_GO_LIVE');return done({action:act,unchanged:true});}
      const pre=await liveAccountPreflight();
      if(!pre.ok){runJournal('RUN_CONTROL_REFUSED',{action:act,reasons:pre.reasons,detail:pre.detail||null});return {ok:false,reasons:pre.reasons,detail:pre.detail||null,tradingMode:tradingModeStatus()};}
      runJournal('RUN_CONTROL',{action:act,available:pre.available,wallet:pre.wallet,required:pre.required});
      let r;
      if(m.mode==='TEST'){
        setAutoRun(false);runState.sawOtoOn=false;stopEntries('GO_LIVE');if(armedNow())disarm('GO_LIVE');
        runState.liveSwitch={state:'CLOSING_TEST',target:'LIVE',requestedAt:now,deadline:now+SWITCH_TIMEOUT_MS,available:pre.available};
        r=await testSupervisorTick();
      }else r=await goLiveFromLive(now,pre); // LIVE but stopped: nothing paper to close
      return r.ok===false?{ok:false,reasons:r.reasons,detail:r.detail||null,tradingMode:tradingModeStatus()}:done({action:act,progress:r});
    }
    if(act==='GO_TEST'){
      if(m.mode==='TEST')return done({action:act,unchanged:true});
      stopEntries('GO_TEST');top3Lib.writeTop3Switches(root,{liveEnabled:false}); // R2544.57: no new real İlk 3 entry; open lots keep their exits
      z5Lib.writeConfig(root,{liveEnabled:false});z5State().armed={}; // R2544.67.2: the same for ZİRVE-5
      runState.liveSwitch={state:'LIVE_WIND_DOWN',target:'TEST',requestedAt:now};
      patchMode({liveWindDownAt:new Date(now).toISOString()}); // R2544.78: survives a restart; the arm keeps managing open lots until flat
      runJournal('RUN_CONTROL',{action:act});
      const r=await testSupervisorTick();
      return r.ok===false?{ok:false,reasons:r.reasons,tradingMode:tradingModeStatus()}:done({action:act,progress:r});
    }
    return {ok:false,reasons:['RUN_ACTION_INVALID']};
  }
  // LIVE mode, stopped: OTO aç arms directly (nothing paper to close).
  async function goLiveFromLive(now,pre){
    const o=applyLiveLanes();
    if(!o.ok){runState.liveSwitch={state:'FAILED',target:'LIVE',reason:'LEADER_AUTO_CONFIG_INVALID',at:now};return {ok:false,reasons:o.reasons};}
    const a=await arm({confirmed:true,source:'USER_GO_LIVE'});
    if(!a.ok){stopEntries('LIVE_ARM_FAILED');runState.liveSwitch={state:'FAILED',target:'LIVE',reason:'LIVE_ARM_FAILED',detail:{reasons:a.reasons},at:now};return {ok:false,reasons:['LIVE_ARM_FAILED'],detail:{reasons:a.reasons}};}
    runState.liveSwitch={state:'LIVE_ON',target:'LIVE',at:now,available:pre.available,wallet:pre.wallet,required:pre.required};
    runJournal('LIVE_STARTED',{available:pre.available,wallet:pre.wallet,marginQuote:pre.required,paperClosed:0});
    setLiveAutoRun(true,'USER_GO_LIVE'); // R2544.78
    return {ok:true,action:'LIVE_STARTED'};
  }
  function runStatus(){
    const m=readTradingMode(root,defaultTradingMode),armed=armedNow(),oto=readLeaderAutoConfig().config?.enabled===true;
    const sw=runState.liveSwitch,busy=['CLOSING_TEST','RESETTING_TEST','LIVE_WIND_DOWN'].includes(sw?.state);
    // R2544.57: the run is on when armed (İlk 3 alone is a running system); OTO is the normal lane
    const state=busy?sw.state:armed?(m.mode==='TEST'?'TEST_RUNNING':'LIVE_RUNNING'):oto?'HALF_ON':'STOPPED';
    // R2544.78: LIVE auto-renew state for Office / phone / deploy check
    const liveAutoRun=m.mode==='LIVE'&&m.liveAutoRun===true;
    return {state,lanes:laneStatus(),testAutoRun:autoRunOn(m),liveAutoRun,armExpiresAt:armed?new Date(armState.expiresAt).toISOString():null,
      nextRenewAt:liveAutoRun&&armed?new Date(armState.expiresAt-LIVE_RENEW_BEFORE_MS).toISOString():null,liveWindDown:m.mode==='LIVE'&&!!m.liveWindDownAt,
      armSource:armed?armSource:null,switch:sw?{...sw}:null,lastError:runState.lastError,supervisorAt:runState.lastTickAt?new Date(runState.lastTickAt).toISOString():null};
  }
  function status() {
    const policy = readPolicy(root);
    const creds = currentCredentials();
    const armed = armedNow();
    return {
      ok:true,
      tradingMode:tradingModeStatus(),
      liveConfigured:credentialsReady(creds) && policy.ok === true,
      credentialsConfigured:credentialsReady(creds),
      policy:publicPolicy(policy),
      armed,
      armedAt:armed ? armState.armedAt : null,
      expiresAt:armed ? new Date(armState.expiresAt).toISOString() : null,
      liveAllowed:false,
      execution:armed ? 'LIVE_ARMED_PER_ORDER_GRANT_REQUIRED' : 'LIVE_DISARMED',
      lastDisarmReason,
      leaderAuto:leaderAutoStatus(),
      positionManager:positionManagerStatus(),
      learning:typeof store?.learningContext==='function'?store.learningContext({}):null
    };
  }

  async function binanceRecoveryProbe() {
    try {
      const out = await transport.recoveryProbe();
      return { ok:true, requestSent:true, serverTime:out?.serverTime ?? null };
    } catch (e) {
      return {
        ok:false,
        requestSent:e?.requestSent === true,
        status:Number.isFinite(Number(e?.status)) ? Number(e.status) : null,
        exchangeError:e?.body || null,
        reasons:[String(e?.message || 'BINANCE_RECOVERY_PROBE_FAILED').slice(0,160)]
      };
    }
  }

  async function accountSummary({ maxAgeMs = 5000 } = {}) {
    const now = clock();
    if (accountSummaryCache.value && Number.isFinite(now) && now - accountSummaryCache.at >= 0 && now - accountSummaryCache.at <= maxAgeMs) {
      return { ...accountSummaryCache.value, cached:true };
    }
    const policy = readPolicy(root);
    const creds = currentCredentials();
    if (!policy.ok) return { ok:false, configured:false, reasons:policy.reasons || ['LIVE_POLICY_REQUIRED'] };
    if (!credentialsReady(creds)) return { ok:false, configured:false, reasons:['BINANCE_CREDENTIALS_REQUIRED'] };
    try {
      await transport._syncServerTime();
      const account = await transport._fetchJson('GET', '/fapi/v3/account', { credentials:creds, signed:true });
      if (!account || typeof account !== 'object') throw new Error('BINANCE_ACCOUNT_SUMMARY_INVALID');
      const walletBalance = finite(account?.totalWalletBalance);
      const equity = finite(account?.totalMarginBalance);
      const availableBalance = finite(account?.availableBalance);
      const unrealizedPnl = finite(account?.totalUnrealizedProfit);
      const positions = Array.isArray(account?.positions) ? account.positions : [];
      const openPositions = positions.filter(x => Math.abs(finite(x?.positionAmt) || 0) > 0).length;
      if (walletBalance === null || equity === null || availableBalance === null) {
        throw new Error('BINANCE_ACCOUNT_BALANCE_FIELDS_MISSING');
      }
      const value = {
        ok:true,
        configured:true,
        walletBalance,
        equity,
        availableBalance,
        unrealizedPnl:unrealizedPnl ?? 0,
        openPositions,
        asOf:new Date(now).toISOString()
      };
      accountSummaryCache = { at:now, value };
      return { ...value, cached:false };
    } catch (e) {
      return {
        ok:false,
        configured:true,
        exchangeError:e?.body || null,
        reasons:[String(e?.message || 'BINANCE_ACCOUNT_SUMMARY_FAILED').slice(0,160)]
      };
    }
  }

  // R2544.142 (kullanıcı 10.11: "Binance'in cüzdan durumu da olsun"): the REAL Binance wallet, one read-only GET, also in TEST.
  // In TEST every account call is answered by the paper exchange, so without this the user cannot see the deposit before LIVE.
  // It never sends an order and never feeds sizing or risk (those keep using accountSummary, which is the paper account in TEST).
  let realWalletCache = { at:0, value:null };
  async function realWalletSummary({ maxAgeMs = 30000 } = {}) {
    const now = clock();
    if (realWalletCache.value && Number.isFinite(now) && now - realWalletCache.at >= 0 && now - realWalletCache.at <= maxAgeMs) return { ...realWalletCache.value, cached:true };
    const creds = currentCredentials();
    if (!credentialsReady(creds)) return { ok:false, configured:false, reasons:['BINANCE_CREDENTIALS_REQUIRED'] };
    try {
      await transport._syncServerTime();
      const read = typeof transport._fetchJsonReal === 'function' ? transport._fetchJsonReal.bind(transport) : transport._fetchJson.bind(transport);
      const account = await read('GET', '/fapi/v3/account', { credentials:creds, signed:true });
      const walletBalance = finite(account?.totalWalletBalance), equity = finite(account?.totalMarginBalance), availableBalance = finite(account?.availableBalance);
      if (walletBalance === null || equity === null || availableBalance === null) throw new Error('BINANCE_ACCOUNT_BALANCE_FIELDS_MISSING');
      const positions = Array.isArray(account?.positions) ? account.positions : [];
      const value = { ok:true, real:true, walletBalance, equity, availableBalance, unrealizedPnl:finite(account?.totalUnrealizedProfit) ?? 0,
        openPositions:positions.filter(x => Math.abs(finite(x?.positionAmt) || 0) > 0).length, asOf:new Date(now).toISOString() };
      realWalletCache = { at:now, value };
      return { ...value, cached:false };
    } catch (e) {
      return { ok:false, configured:true, reasons:[String(e?.message || 'BINANCE_REAL_WALLET_FAILED').slice(0,160)], binance:{ code:e?.body?.code ?? null, msg:String(e?.body?.msg || '').slice(0,120) } };
    }
  }

  // CLAUDE_R2543_RISK_CAP_BINDING: equity × maxRiskPctPerTrade → işlem başına mutlak risk tavanı (USDT).
  // Equity okunamazsa tavan null döner; bu durumda hesap risk kapısı zaten fail-closed davranır.
  async function resolveRiskCapQuote(policy) {
    const capPct=finite(policy?.limits?.maxRiskPctPerTrade);
    const out={maxRiskPctPerTrade:capPct,equity:null,riskCapQuote:null,source:'ACCOUNT_SUMMARY',riskAuthority:policy?.riskAuthority==='STRICT_POLICY_CAP'?'STRICT_POLICY_CAP':'USER_PANEL_EXACT'};
    // CLAUDE_R2544_USER_PANEL_RISK_AUTHORITY: panel modunda tavan yok; equity yalnız telemetri için okunur.
    if(out.riskAuthority!=='STRICT_POLICY_CAP'){
      try{const acct=await accountSummary({maxAgeMs:15000});out.equity=finite(acct?.equity);}catch{}
      out.reason='USER_PANEL_EXACT_NO_RISK_CAP';
      return out;
    }
    if(capPct===null||capPct<=0){out.reason='MAX_RISK_LIMIT_MISSING';return out;}
    try{
      const acct=await accountSummary({maxAgeMs:15000});
      const eq=finite(acct?.equity);
      out.equity=eq;
      if(eq!==null&&eq>0)out.riskCapQuote=Number((eq*capPct/100).toFixed(8));
      else out.reason=Array.isArray(acct?.reasons)?String(acct.reasons[0]).slice(0,80):'ACCOUNT_EQUITY_UNAVAILABLE';
    }catch(e){out.reason=String(e?.message||e).slice(0,80);}
    return out;
  }

  async function liveReadiness({ symbol = '' } = {}) {
    const policy = readPolicy(root);
    const creds = currentCredentials();
    const armed = armedNow();
    const base = {
      ok:false,
      readyForUserArm:false,
      armed,
      liveAllowed:false,
      orderPlaced:false,
      orderRequestSent:false,
      execution:'LIVE_READINESS_CHECK',
      reasons:[]
    };

    // Readiness is intentionally evaluated only while disarmed. This endpoint
    // never arms LIVE, never acquires the live lease/claim and never submits an order.
    if (armed) return { ...base, reasons:['READINESS_REQUIRES_LIVE_DISARMED'] };
    if (!policy.ok) return { ...base, reasons:policy.reasons || ['LIVE_POLICY_REQUIRED'], policy:publicPolicy(policy) };
    if (!credentialsReady(creds)) return { ...base, reasons:['BINANCE_CREDENTIALS_REQUIRED'], policy:publicPolicy(policy) };

    const cfg = readLeaderAutoConfig();
    if (!cfg.ok) return { ...base, reasons:cfg.reasons || ['LEADER_AUTO_CONFIG_INVALID'], policy:publicPolicy(policy) };
    if (!cfg.config.enabled) return { ...base, reasons:['LEADER_AUTO_DISABLED'], policy:publicPolicy(policy) };

    const settings = requestedExecutionSettings({
      requestedMarginQuote:cfg.config.marginQuote,
      requestedLeverage:cfg.config.leverage,
      requestedMaxOpenPositions:cfg.config.maxOpenPositions
    }, policy);
    if (!settings.ok || !settings.dynamic) {
      return { ...base, reasons:settings.reasons?.length ? settings.reasons : ['LEADER_AUTO_DYNAMIC_SETTINGS_REQUIRED'], policy:publicPolicy(policy) };
    }

    let scan;
    try { scan = await scanner.scan(); }
    catch {
      return { ...base, reasons:['SCANNER_UNAVAILABLE'], policy:publicPolicy(policy) };
    }

    const rawCandidates = selectDeepCandidates(scan,16);
    const candidates = rawCandidates
      .filter(executionEligible)
      .filter(x => {
        const side=String(x?.side || '').toUpperCase();
        return (side === 'LONG' && cfg.config.allowLong) || (side === 'SHORT' && cfg.config.allowShort);
      });
    if (!candidates.length) {
      return {
        ...base,
        reasons:['NO_ALLOWED_EXECUTION_ELIGIBLE_LEADER'],
        policy:publicPolicy(policy),
        universeCount:Number(scan?.targetUniverseCount || scan?.universeCount || 0),
          lightweightUniverseCount:Number(scan?.lightweightUniverseCount || scan?.universeCount || 0),
        shortlistCount:rawCandidates.length
      };
    }

    const requestedSymbol=String(symbol || '').trim().toUpperCase();
    if (requestedSymbol && !/^[A-Z0-9]{1,28}USDT$/.test(requestedSymbol)) {
      return { ...base, reasons:['READINESS_SYMBOL_INVALID'], requestedSymbol, policy:publicPolicy(policy) };
    }

    let candidate=null;
    if (requestedSymbol) {
      candidate=candidates.find(x=>String(x?.symbol || '').toUpperCase()===requestedSymbol) || null;
      if (!candidate) {
        markLeaderEligibility(requestedSymbol,false,'READINESS_SYMBOL_NOT_EXECUTION_ELIGIBLE');
        return {
          ...base,
          symbol:requestedSymbol,
          requestedSymbol,
          planStatus:'REVIEW_REQUIRED',
          reasons:['READINESS_SYMBOL_NOT_EXECUTION_ELIGIBLE'],
          policy:publicPolicy(policy),
          universeCount:Number(scan?.targetUniverseCount || scan?.universeCount || 0),
          lightweightUniverseCount:Number(scan?.lightweightUniverseCount || scan?.universeCount || 0),
          shortlistCount:rawCandidates.length
        };
      }
    } else {
      // Prefer a currently tracked plan that has already reached ARMED/ENTERABLE,
      // but always re-run fresh 9TF analysis before declaring readiness.
      candidate=candidates.find(x=>{
        const row=leaderAnalysisState.bySymbol?.[String(x?.symbol || '').toUpperCase()];
        return row && ['ARMED','ENTERABLE'].includes(String(row.state || '').toUpperCase()) &&
          String(row.planStatus || '').toUpperCase()==='QUALIFIED';
      }) || candidates[0];
    }
    let advisory;
    try {
      advisory=await pipeline.run({
        scan,
        store,
        committee,
        executionIntent:{ symbol:candidate.symbol, side:candidate.side, analysisTracking:true }
      });
    } catch (e) {
      return { ...base, symbol:candidate.symbol, reasons:[String(e?.message || 'LEADER_PLAN_FAILED').slice(0,160)], policy:publicPolicy(policy) };
    }

    const plan=advisory?.plan || null;
    if (!advisory?.candidateFound || !plan || !advisory?.unifiedContext) {
      markLeaderEligibility(candidate.symbol,false,advisory?.reason || 'LEADER_PLAN_NOT_READY');
      return { ...base, symbol:candidate.symbol, reasons:[advisory?.reason || 'LEADER_PLAN_NOT_READY'], policy:publicPolicy(policy) };
    }
    markLeaderEligibility(candidate.symbol,true,'FRESH_READINESS_ANALYSIS');
    const readinessStatus=String(plan.status || 'REVIEW_REQUIRED').toUpperCase();
    const readinessDetail='READINESS_'+readinessStatus+(plan.reason?':'+String(plan.reason).slice(0,120):'');
    upsertLeaderLifecycle(candidate,advisory,readinessStatus==='QUALIFIED'?'ARMED':null,readinessDetail);
    if (plan.valid !== true || String(plan.status || '').toUpperCase() !== 'QUALIFIED') {
      return {
        ...base,
        symbol:candidate.symbol,
        planStatus:String(plan.status || 'REVIEW_REQUIRED'),
        reasons:[...new Set(['LEADER_PLAN_NOT_QUALIFIED', plan.reason].filter(Boolean))],
        chartEvidence:advisory?.chartEvidence||null,
        vision:{ attached:Number(advisory?.vision?.attached || 0), required:Number(advisory?.vision?.required || 0), mode:advisory?.vision?.mode||null, modelUsed:advisory?.vision?.modelUsed===true },
        policy:publicPolicy(policy)
      };
    }
    if (advisory?.jevSovereign === true) {
      if (advisory?.chartEvidence?.complete !== true) {
        const missing=Array.isArray(advisory?.chartEvidence?.missingFrames)?advisory.chartEvidence.missingFrames:[];
        return { ...base, symbol:candidate.symbol, planStatus:'QUALIFIED', chartEvidence:advisory?.chartEvidence||null,
          reasons:['DETERMINISTIC_CHART_EVIDENCE_INCOMPLETE',...missing.map(tf=>'CHART_'+String(tf).toUpperCase()+'_MISSING')], policy:publicPolicy(policy) };
      }
    } else if (Number(advisory?.vision?.attached || 0) < 9) {
      return { ...base, symbol:candidate.symbol, planStatus:'QUALIFIED', reasons:['VISION_9TF_INCOMPLETE'], policy:publicPolicy(policy) };
    }

    let commissionRate=null;
    let commissionMeta=null;
    if (['1m','3m','5m'].includes(String(plan.originTF || '').toLowerCase())) {
      commissionMeta=await takerCommissionRateFor(candidate.symbol,creds);
      if (!commissionMeta.ok) {
        return { ...base, symbol:candidate.symbol, planStatus:'QUALIFIED', reasons:[commissionMeta.reason || 'BINANCE_COMMISSION_RATE_UNAVAILABLE'], commission:commissionMeta, policy:publicPolicy(policy) };
      }
      commissionRate=commissionMeta.rate;
    }

    let exchangeInfo;
    let symbolInfo;
    let positionMode;
    try {
      await transport._syncServerTime();
      exchangeInfo=await transport._fetchJson('GET','/fapi/v1/exchangeInfo');
      symbolInfo=Array.isArray(exchangeInfo?.symbols)
        ? exchangeInfo.symbols.find(x=>String(x?.symbol || '').toUpperCase()===String(candidate.symbol).toUpperCase())
        : null;
      positionMode=await transport._fetchJson('GET','/fapi/v1/positionSide/dual',{ credentials:creds, signed:true });
    } catch (e) {
      return {
        ...base,
        symbol:candidate.symbol,
        planStatus:'QUALIFIED',
        reasons:['BINANCE_READONLY_PREFLIGHT_FAILED',String(e?.message || e).slice(0,160)],
        exchangeError:e?.body || null,
        policy:publicPolicy(policy)
      };
    }
    if (!symbolInfo) {
      return { ...base, symbol:candidate.symbol, planStatus:'QUALIFIED', reasons:['BINANCE_SYMBOL_FILTERS_UNAVAILABLE'], policy:publicPolicy(policy) };
    }

    const readinessRiskCap=await resolveRiskCapQuote(policy);
    const intent=buildLeaderLiveIntent({
      candidate,
      unified:advisory.unifiedContext,
      plan,
      marginQuote:settings.marginQuote,
      leverage:settings.leverage,
      filters:exchangeFiltersFor(symbolInfo),
      takerCommissionRate:commissionRate,
      riskCapQuote:readinessRiskCap.riskCapQuote
    });
    intent.riskCapContext=readinessRiskCap;
    if (!intent.ok) {
      return {
        ...base,
        symbol:candidate.symbol,
        planStatus:'QUALIFIED',
        reasons:intent.reasons || ['LEADER_INTENT_NOT_READY'],
        intent,
        policy:publicPolicy(policy)
      };
    }

    const now=clock();
    const bucket=Math.floor(now/60000);
    const lineageId=`READINESS:${intent.symbol}:${intent.side}:${bucket.toString(36)}`;
    const clientOrderId=`RD${intent.symbol.slice(0,8)}${intent.side[0]}${bucket.toString(36)}`.slice(0,36);
    const order={
      action:'OPEN',
      symbol:intent.symbol,
      side:intent.side,
      orderType:'MARKET',
      quantity:intent.quantity,
      entryPrice:intent.entryPrice,
      entryReferencePrice:intent.entryReferencePrice,
      stopPrice:intent.stopPrice,
      takeProfit1:intent.takeProfit1,
      takeProfit2:intent.takeProfit2,
      takeProfit3:intent.takeProfit3,
      managementStyle:intent.managementStyle||null,
      targetProfile:intent.targetProfile||null,
      partialProfile:intent.partialProfile||null,
      partialFractions:Array.isArray(intent.partialFractions)?intent.partialFractions.slice(0,3):null,
      breakevenRule:intent.breakevenRule||null,
      trailRule:intent.trailRule||null,
      clientOrderId,
      lineageId
    };

    let accountRisk;
    if(settings?.dynamic===true)await testTopUp(settings.marginQuote,'NORMAL'); // panel margin = fixed; PC default sizing follows the account
    try { accountRisk=await accountRiskFor(order,policy,creds); }
    catch (e) {
      return {
        ...base,
        symbol:candidate.symbol,
        planStatus:'QUALIFIED',
        order,
        reasons:['BINANCE_ACCOUNT_PREFLIGHT_FAILED',String(e?.message || e).slice(0,160)],
        exchangeError:e?.body || null,
        policy:publicPolicy(policy)
      };
    }

    const sizing=applyDynamicSizingGuards(accountRisk,settings,policy);
    if (!sizing.ok) {
      return { ...base, symbol:candidate.symbol, planStatus:'QUALIFIED', order, reasons:sizing.reasons || ['DYNAMIC_SIZING_GUARD_FAILED'], sizing:sizing.sizing || null, policy:publicPolicy(policy) };
    }
    accountRisk=sizing.accountRisk;

    const preflight=preflightRiskGate({ plan, unified:advisory.unifiedContext });
    const accountCaps=accountRiskCaps(accountRisk);
    const stopGate=structuralStopGate({
      side:intent.side,
      entryPrice:intent.entryPrice,
      stopPrice:intent.stopPrice,
      structuralInvalidationPrice:intent.structuralInvalidationPrice,
      bufferQuote:intent.buffer,
      initialStopPrice:intent.stopPrice
    });

    // The real lease/claim and kill switch are runtime controls after explicit arm.
    // For readiness we validate the same gate geometry with a synthetic non-persistent
    // claim. No store claim/lease is acquired here.
    const killGate=killSwitchGate({ control:{ available:true, tripped:false, dryRunEnabled:true } });
    const claimGate=executionClaimGate({ claim:{ claimed:true, lineageId } });
    let riskGate=combineReadinessRiskGate(preflight,accountCaps,stopGate,killGate,claimGate);
    riskGate=enforceReadinessLineage(riskGate,claimGate,order);

    const dryRun=buildDryRunOrder({
      intent:{ ...order, mode:'DRY_RUN', live:false },
      riskGate
    });
    const executionReadiness=combineReadiness(riskGate,dryRun);

    let livePrice=null;
    let transportRuleReasons=[];
    try {
      const ticker=await transport._fetchJson('GET','/fapi/v1/ticker/price',{ params:{ symbol:order.symbol } });
      livePrice=finite(ticker?.price);
      transportRuleReasons=transport._validateRules(order,symbolInfo,livePrice,{
        expectedLeverage:settings.leverage,
        maxEntryDeviationPct:policy.maxEntryDeviationPct
      });
    } catch (e) {
      transportRuleReasons=['BINANCE_LIVE_RULE_PREFLIGHT_FAILED',String(e?.message || e).slice(0,160)];
    }

    // Exercise the exact one-shot authorization/fingerprint logic in an isolated
    // temporary registry. The simulated grant can never reach Binance transport.
    const simulationRegistry=new LiveAuthorizationRegistry();
    const simulatedIssue=simulationRegistry.issue({
      executionReadiness,
      apiPolicy:policy.apiPolicy,
      userApproved:true,
      order,
      now
    });
    let simulatedConsume={ ok:false };
    let simulatedReplay={ ok:false };
    if (simulatedIssue.ok) {
      simulatedConsume=simulationRegistry.consume({ grantId:simulatedIssue.grant.grantId, order, now });
      simulatedReplay=simulationRegistry.consume({ grantId:simulatedIssue.grant.grantId, order, now });
    }
    const authorizationSimulationOk=simulatedIssue.ok === true &&
      simulatedConsume.ok === true &&
      simulatedReplay.ok === false;

    const reasons=[
      ...(executionReadiness?.reasons || []),
      ...transportRuleReasons,
      ...(authorizationSimulationOk?[]:['ONE_SHOT_AUTHORIZATION_SIMULATION_FAILED'])
    ];
    const uniqueReasons=[...new Set(reasons.filter(Boolean))];
    const ready=executionReadiness?.ok === true && transportRuleReasons.length===0 && authorizationSimulationOk;

    return {
      ok:true,
      readyForUserArm:ready,
      armed:false,
      liveAllowed:false,
      orderPlaced:false,
      orderRequestSent:false,
      execution:ready?'LIVE_READINESS_OK':'LIVE_READINESS_WAIT',
      symbol:order.symbol,
      side:order.side,
      jevDecision:plan.jevDecision||null,
      planStatus:String(plan.status || ''),
      originTF:String(plan.originTF || ''),
      ownerTF:String(plan.ownerTF || ''),
      chartEvidence:advisory?.chartEvidence||null,
      vision:{ attached:Number(advisory?.vision?.attached || 0), required:Number(advisory?.vision?.required || 0), mode:advisory?.vision?.mode||null, modelUsed:advisory?.vision?.modelUsed===true },
      settings:{
        marginQuote:settings.marginQuote,
        leverage:settings.leverage,
        maxOpenPositions:settings.maxOpenPositions
      },
      account:{
        equity:finite(accountRisk?.account?.equity),
        availableBalance:finite(accountRisk?.account?.availableBalance),
        dailyRealizedPnl:finite(accountRisk?.account?.dailyRealizedPnl),
        openPositions:finite(accountRisk?.account?.openPositions)
      },
      intent:{
        entryPrice:intent.entryPrice,
        stopPrice:intent.stopPrice,
        takeProfit1:intent.takeProfit1,
        takeProfit2:intent.takeProfit2,
        takeProfit3:intent.takeProfit3,
        quantity:intent.quantity,
        riskQuote:intent.riskQuote,
        notionalQuote:intent.notionalQuote,
        costModel:intent.costModel || null
      },
      dryRun:{
        ok:dryRun?.ok === true,
        simulated:dryRun?.simulated === true,
        submitted:dryRun?.submitted === true,
        requestSent:dryRun?.transport?.requestSent === true
      },
      exchangeRules:{
        ok:transportRuleReasons.length===0,
        livePrice,
        reasons:transportRuleReasons
      },
      authorizationSimulation:{
        issueOk:simulatedIssue.ok === true,
        consumeOnceOk:simulatedConsume.ok === true,
        replayBlocked:simulatedReplay.ok === false
      },
      apiPolicy:policy.apiPolicy,
      positionModeDual:positionMode?.dualSidePosition === true,
      remainingRuntimeControls:['EXPLICIT_USER_LIVE_ARM','REAL_LEASE_AND_LINEAGE_CLAIM','ONE_SHOT_GRANT_AT_EXECUTION'],
      reasons:uniqueReasons,
      policy:publicPolicy(policy)
    };
  }

  async function arm({ confirmed = false, source = 'USER' } = {}) {
    const generation = ++armGeneration;
    registry.revokeAll();
    armState = { armed:false, armedAt:null, expiresAt:null };
    const policy = readPolicy(root);
    const creds = currentCredentials();
    const reasons = [];
    if (confirmed !== true) reasons.push('LIVE_USER_APPROVAL_REQUIRED');
    if (!credentialsReady(creds)) reasons.push('BINANCE_CREDENTIALS_REQUIRED');
    if (!policy.ok) reasons.push(...(policy.reasons || ['LIVE_POLICY_REQUIRED']));
    if (reasons.length) return { ok:false, armed:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:[...new Set(reasons)] };

    try {
      await transport._syncServerTime();
      const account = await transport._fetchJson('GET', '/fapi/v3/account', { credentials:creds, signed:true });
      if (!account || typeof account !== 'object') throw new Error('BINANCE_ACCOUNT_PREFLIGHT_INVALID');
      await transport._fetchJson('GET', '/fapi/v1/positionSide/dual', { credentials:creds, signed:true });
    } catch (e) {
      return {
        ok:false,
        armed:false,
        liveAllowed:false,
        execution:'LIVE_BLOCKED',
        exchangeError:e?.body || null,
        reasons:['BINANCE_FUTURES_CREDENTIAL_PROBE_FAILED']
      };
    }

    if (generation !== armGeneration) return { ok:false, armed:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['LIVE_ARM_CANCELLED'] };
    const now = clock();
    armState = { armed:true, armedAt:now, expiresAt:now + policy.armMinutes * 60000 };
    lastDisarmReason = null;
    armSource = String(source || 'USER');
    if (testModeNow()) markTestStarted(now);
    return {
      ok:true,
      armed:true,
      liveAllowed:false,
      execution:'LIVE_ARMED_PER_ORDER_GRANT_REQUIRED',
      armedAt:new Date(now).toISOString(),
      expiresAt:new Date(armState.expiresAt).toISOString(),
      policy:publicPolicy(policy),
      reasons:[]
    };
  }

  function disarm(reason = 'USER_DISARM') {
    armGeneration++;
    try { setLiveAutoRun(false, reason); } catch {} // R2544.78: LIVE-KAPAT / any disarm ends the LIVE auto-renew
    const revoked = registry.revokeAll();
    armState = { armed:false, armedAt:null, expiresAt:null };
    armSource = null;
    lastDisarmReason = text(reason) || 'USER_DISARM';
    return { ok:true, armed:false, liveAllowed:false, execution:'LIVE_DISARMED', revokedGrants:revoked, reason:lastDisarmReason };
  }

  async function accountRiskFor(order, policy, creds) {
    await transport._syncServerTime();
    const snapshotAt=clock();
    const account = await transport._fetchJson('GET', '/fapi/v3/account', { credentials:creds, signed:true });
    const income = await transport._fetchJson('GET', '/fapi/v1/income', {
      params:{ incomeType:'REALIZED_PNL', startTime:utcDayStart(clock()), limit:1000 },
      credentials:creds,
      signed:true
    });
    if (!Array.isArray(income)) throw new Error('BINANCE_DAILY_INCOME_UNAVAILABLE');
    if (income.length >= 1000) throw new Error('BINANCE_DAILY_INCOME_WINDOW_INCOMPLETE');
    if (!Array.isArray(account?.positions)) throw new Error('BINANCE_POSITIONS_FIELD_MISSING');

    const equity = finite(account?.totalMarginBalance);
    const availableBalance = finite(account?.availableBalance);
    const positions = Array.isArray(account?.positions) ? account.positions : [];
    const active = positions.filter(x => Math.abs(finite(x?.positionAmt) || 0) > 0);
    await reconcilePending(active,creds,snapshotAt);
    const slots=capacity({open:active,pending:pendingOrders,max:policy.limits.maxOpenPositions,symbol:order?.symbol,now:clock()});
    if(['SYMBOL_POSITION_ALREADY_OPEN','SYMBOL_ORDER_PENDING','PENDING_STATE_UNAVAILABLE'].includes(slots.reason))throw new Error(slots.reason);
    // R2544.57: the core lane's position cap counts core lots only (İlk 3 has its own maxActive); same-symbol stays blocked above
    const coreSlots=capacity({open:active.filter(x=>!activeTop3For(x?.symbol)&&!activeAnlikFor(x?.symbol)),pending:pendingOrders,max:policy.limits.maxOpenPositions,now:clock()});
    const currentExposure = active.reduce((sum, x) => {
      const direct = finite(x?.notional);
      if (direct !== null) return sum + Math.abs(direct);
      const amt = finite(x?.positionAmt), mark = finite(x?.markPrice);
      return sum + (amt !== null && mark !== null ? Math.abs(amt * mark) : 0);
    }, 0);
    const dailyRealizedPnl = income.reduce((sum, x) => sum + (finite(x?.income) || 0), 0);
    const quantity = finite(order?.quantity), entryPrice = finite(order?.entryPrice), stopPrice = finite(order?.stopPrice);
    const notionalQuote = quantity !== null && entryPrice !== null ? Math.abs(quantity * entryPrice) : null;
    const riskQuote = quantity !== null && entryPrice !== null && stopPrice !== null ? Math.abs(quantity * (entryPrice - stopPrice)) : null;

    return {
      account:{
        available:equity !== null && equity > 0 && availableBalance !== null && availableBalance >= 0,
        equity,
        availableBalance,
        dailyRealizedPnl,
        openPositions:coreSlots.used,
        capacity:coreSlots
      },
      intent:{
        riskQuote,
        notionalQuote,
        family:'ALL_USDT_PERP',
        familyExposureAfterQuote:notionalQuote === null ? null : currentExposure + notionalQuote
      },
      limits:policy.limits
    };
  }

  async function takerCommissionRateFor(symbol, creds) {
    const key=String(symbol || '').toUpperCase();
    const now=clock();
    const cached=commissionRateCache.get(key);
    if (cached && Number.isFinite(now) && now-cached.at >= 0 && now-cached.at <= 10*60*1000) {
      return { ok:true, rate:cached.rate, cached:true, stale:false };
    }
    try {
      await transport._syncServerTime();
      const body=await transport._fetchJson('GET','/fapi/v1/commissionRate',{
        params:{ symbol:key },
        credentials:creds,
        signed:true
      });
      const rate=finite(body?.takerCommissionRate);
      if (rate === null || rate < 0 || rate > 0.01) throw new Error('BINANCE_TAKER_COMMISSION_RATE_INVALID');
      commissionRateCache.set(key,{ at:now, rate });
      return { ok:true, rate, cached:false, stale:false };
    } catch (e) {
      if (cached && Number.isFinite(now) && now-cached.at >= 0 && now-cached.at <= 60*60*1000) {
        return { ok:true, rate:cached.rate, cached:true, stale:true };
      }
      return {
        ok:false,
        rate:null,
        cached:false,
        stale:false,
        reason:'BINANCE_COMMISSION_RATE_UNAVAILABLE',
        detail:String(e?.message || e).slice(0,160)
      };
    }
  }

  async function maintenanceMarginRateFor(symbol,notionalQuote,creds) {
    const n=finite(notionalQuote);
    if(n===null||n<=0)return {ok:false,reason:'TRADE_NOTIONAL_INVALID'};
    try{
      await transport._syncServerTime();
      const body=await transport._fetchJson('GET','/fapi/v1/leverageBracket',{
        params:{symbol:String(symbol||'').toUpperCase()},
        credentials:creds,
        signed:true
      });
      const row=Array.isArray(body)?body.find(x=>String(x?.symbol||'').toUpperCase()===String(symbol||'').toUpperCase()):body;
      const brackets=Array.isArray(row?.brackets)?row.brackets:[];
      const bracket=brackets.find(x=>{
        const floor=finite(x?.notionalFloor)??0;
        const cap=finite(x?.notionalCap);
        return n>=floor&&(cap===null||n<=cap);
      }) || brackets.at(-1) || null;
      const rate=finite(bracket?.maintMarginRatio);
      if(rate===null||rate<0||rate>=1)throw new Error('BINANCE_MAINT_MARGIN_RATE_INVALID');
      return {
        ok:true,
        rate,
        bracket:Number(bracket?.bracket)||null,
        notionalFloor:finite(bracket?.notionalFloor),
        notionalCap:finite(bracket?.notionalCap),
        cum:finite(bracket?.cum)
      };
    }catch(e){
      return {ok:false,reason:'BINANCE_MAINT_MARGIN_UNAVAILABLE',detail:String(e?.message||e).slice(0,180)};
    }
  }

  function exchangeFiltersFor(symbolInfo) {
    const filters = Array.isArray(symbolInfo?.filters) ? symbolInfo.filters : [];
    const byType = type => filters.find(x => x?.filterType === type) || null;
    const lot = byType('MARKET_LOT_SIZE') || byType('LOT_SIZE');
    const price = byType('PRICE_FILTER');
    const minNotionalFilter = byType('MIN_NOTIONAL') || byType('NOTIONAL');
    return {
      tickSize:finite(price?.tickSize),
      lotStep:finite(lot?.stepSize),
      minQty:finite(lot?.minQty),
      maxQty:finite(lot?.maxQty),
      minNotional:finite(minNotionalFilter?.notional ?? minNotionalFilter?.minNotional)
    };
  }

  const LEADER_REASON_TR = {
    SIDE_NOT_LONG_OR_SHORT:'LONG/SHORT yönü belirlenemedi',
    SPREAD_ABOVE_8_BPS:'alış-satış farkı 8 bps sınırının üzerinde',
    TRADE_QUALITY_BELOW_58:'işlem kalitesi 58 eşiğinin altında',
    DIRECTION_SUPPORT_MISSING:'seçilen yön için yeterli zaman dilimi desteği yok',
    LONG_EXPANSION_BELOW_35:'LONG genişleme gücü 35 eşiğinin altında',
    SHORT_EXPANSION_BELOW_35:'SHORT genişleme gücü 35 eşiğinin altında',
    LONG_DISABLED_BY_USER:'LONG otomatik işlem kullanıcı tarafından kapalı',
    SHORT_DISABLED_BY_USER:'SHORT otomatik işlem kullanıcı tarafından kapalı',
    DIRECTION_DISABLED:'bu yön otomatik işlem için kapalı',
    COMMITTEE_UNAVAILABLE:'9Router analiz komitesi/model erişimi hazır değil',
    LEADER_PLAN_NOT_READY:'9 zaman dilimli analiz planı henüz hazır değil',
    LEADER_PLAN_NOT_QUALIFIED:'9 zaman dilimli plan henüz işlem açma niteliğine ulaşmadı',
    NO_FRESH_TIMEFRAME_CONTEXT:'taze zaman dilimi verisi yetersiz',
    NO_ALLOWED_EXECUTION_ELIGIBLE_LEADER:'ön kontrolden geçen izinli aday yok',
    SCANNER_UNAVAILABLE:'evren tarayıcısına ulaşılamadı',
    BINANCE_EXCHANGE_INFO_UNAVAILABLE:'Binance sembol/filtre bilgisi alınamadı',
    BINANCE_SYMBOL_FILTERS_UNAVAILABLE:'coin için Binance işlem filtreleri bulunamadı',
    BINANCE_COMMISSION_RATE_UNAVAILABLE:'kullanıcıya özel Binance taker komisyon oranı alınamadı; scalp maliyet hesabı yapılamadı',
    SCALP_COMMISSION_RATE_REQUIRED:'1m/3m/5m işlem için gerçek taker komisyon oranı gerekli',
    SCALP_SPREAD_COST_REQUIRED:'1m/3m/5m işlem için güncel spread maliyeti gerekli',
    SCALP_COST_EDGE_NOT_VIABLE:'TP1 mesafesi ücret + spread + slippage tahminine göre yeterli net avantaj bırakmıyor',
    BINANCE_CREDENTIALS_REQUIRED:'Binance Futures API kimliği PC tarafında hazır değil',
    LIVE_NOT_ARMED:'PC LIVE yetkisi açık değil',
    LIVE_ENTRY_PRICE_REFRESH_FAILED:'emir niyetinden hemen önce canlı fiyat yenilenemedi',
    BINANCE_MAINT_MARGIN_UNAVAILABLE:'Binance bakım marjı kademesi doğrulanamadı; likidasyon güvenliği hesaplanamadı',
    MAINTENANCE_MARGIN_RATE_REQUIRED:'bakım marjı oranı olmadan likidasyon güvenliği doğrulanamaz',
    STOP_BEYOND_LIQUIDATION:'yapısal stop tahmini likidasyon mesafesinin dışında; panel boyutu değiştirilmeden işlem reddedildi',
    RISK_CAP_BELOW_EXCHANGE_MINIMUM:'yapılandırılmış işlem başına risk tavanına uyan miktar, Binance minimum miktar/notional altında kaldı; limit aşılmadı, işlem açılmadı',
    LEADER_INTENT_NOT_READY:'giriş, stop veya miktar henüz güvenli emir niyetine dönüşmedi',
    EXECUTION_LINEAGE_MISMATCH:'sinyal ile emir soy zinciri eşleşmedi',
    DUPLICATE_EVENT:'aynı sinyal olayı daha önce işlendi',
    DUPLICATE_LINEAGE:'aynı işlem fikri daha önce işlendi',
    VISION_9TF_INCOMPLETE:'9 zaman diliminin grafik paketi eksik; grafik görmeden canlı karar verilmedi',
    VISION_COMMITTEE_INPUT_INCOMPLETE:'9Router komitesi 9 grafiğin tamamını alamadı; canlı karar bloke edildi',
    VISION_COMMITTEE_OUTPUT_INCOMPLETE:'Vision modeli 9TF analiz sözleşmesindeki zorunlu Türkçe alanların tamamını üretmedi; canlı karar bloke edildi',
    VISION_COMMITTEE_UNAVAILABLE:'Vision/9Router analiz komitesi erişilemiyor; grafik analizi tamamlanmadı',
    PLAN_WORKER_WAIT:'Plan worker bekleme koşulunu henüz tamamlanmış görmüyor',
    PLAN_WORKER_TRIGGERED:'Plan worker bekleme koşulunun tetiklenmiş olabileceğini gördü; tam 9TF yeniden doğrulama gerekli',
    PLAN_WORKER_REFRESH_REQUIRED:'Plan worker yapı/yön/veri değişimi nedeniyle tam 9TF yenileme istiyor',
    WORKER_9ROUTER_UNAVAILABLE:'9Router worker ajanları yanıt vermedi; plan güvenli WAIT durumunda tutuluyor',
    WORKER_OUTPUT_INVALID:'worker yanıt şeması geçersiz; kör 9TF yükseltme yapılmıyor',
    WORKER_DECISION_INVALID:'worker kararı geçersiz; plan WAIT durumunda tutuluyor',
    WORKER_ESCALATION_COOLDOWN:'aynı sembol için 15 dakikalık 9TF yükseltme bekleme süresi aktif',
    CLAUDE_V109_TRIGGER_CHASE_TOO_FAR:'fiyat tetik seviyesinden ATR ölçekli kovalama sınırından fazla uzaklaştı; geç giriş yapılmıyor',
    CLAUDE_V109_PRICE_BACK_INSIDE_TRIGGER:'fiyat tetik seviyesinin içine geri döndü; kırılım geçersiz',
    CLAUDE_V109_PRICE_RAN_AWAY_SINCE_ANALYSIS:'analizden bu yana fiyat giriş yönünde çok uzaklaştı; kovalama yapılmıyor',
    CLAUDE_V109_PRICE_MOVED_AGAINST_SINCE_ANALYSIS:'analizden bu yana fiyat ters yönde anlamlı hareket etti; plan yenilenmeli',
    CLAUDE_V109_CHASE_INPUT_INVALID:'kovalama kapısı için fiyat/tetik verisi eksik',
    LOCATION_CHASE_BLOCK:'kovalama yok: fiyat uzamış ve yanlış bölgede (LONG premium / SHORT discount) ya da kovalama riski yüksek; giriş kendi OTE/OB/FVG bölgesini bekler',
    CLAUDE_V109_DETERMINISTIC_TRIGGER:'kapanmış mumda kabul edilmiş kırılım (Claude v109 deterministik tetik, BINDING modu)',
    WORKER_NUMERIC_TRIGGER_WAIT:'sayısal kapanış tetiği henüz gerçekleşmedi; pahalı 9TF yeniden çalıştırılmıyor',
    WORKER_NUMERIC_TRIGGER_CLOSED:'sayısal kapanış tetiği gerçekleşti; gölge hızlı doğrulama ve sonraki 9TF slotu bekleniyor',
    WORKER_NUMERIC_TRIGGER_FRAME_NOT_FRESH:'sayısal tetik zaman dilimi taze değil; tetik uygulanmadı',
    WORKER_NUMERIC_INVALIDATION_BREACHED:'sayısal invalidation seviyesi kapanışla bozuldu; plan yenilenmeli',
    WORKER_SCALP_SECOND_CONFIRMATION_WAIT:'scalp hattında ikinci alt zaman dilimi teyidi veya 15m karşı-veto temizliği bekleniyor',
    WORKER_SCALP_MOMENTUM_EXHAUSTED:'scalp momentumu alt zaman dilimlerinde tükendi veya 15m sert karşı-yapı oluştu',
    SCALP_MULTI_TF_CONFIRMATION_REQUIRED:'1m/3m/5m tek başına final karar vermez; en az iki alt TF aynı yönde gerekli',
    SCALP_15M_HARD_OPPOSITION:'15m ana bağlamı scalp yönüne sert karşı-veto veriyor',
    MAIN_15M_CONFIRMATION_REQUIRED:'15m ana işlem hattı henüz kapanmış-mum/yapı teyidi üretmedi',
    TRADE_LANE_NOT_READY:'ana 15m veya çoklu-TF scalp hattı henüz hazır değil',
    WORKER_SPREAD_ABOVE_8_BPS:'spread 8 bps üstünde; worker işlem tetiklemiyor',
    UNSTRUCTURED_COMMITTEE_OUTPUT:'model çıktısı beklenen plan şemasına uymadı',
    NO_FRESH_TIMEFRAME_CONTEXT:'taze zaman dilimi bağlamı yetersiz'
  };

  const LEADER_STAGE_TR = {
    PREFILTER:'Ön tarama',
    PIPELINE_SELECTED:'Derin 9TF analiz için seçildi',
    PIPELINE_ERROR:'Derin analiz hattında hata',
    WORKER_WAIT:'Plan worker izliyor; 9TF yeniden çalıştırılmadı',
    WORKER_TRIGGER:'Plan worker tetik gördü; tam 9TF doğrulamaya yükseltildi',
    WORKER_REFRESH:'Plan worker plan yenilemesi istedi; tam 9TF doğrulamaya yükseltildi',
    PLAN_NOT_READY:'9TF planı hazırlanamadı',
    PLAN_NOT_QUALIFIED:'9TF planı henüz işlem için yeterli değil',
    PLAN_QUALIFIED:'9TF planı işlem adayı olarak nitelikli',
    INTENT_NOT_READY:'Emir niyeti henüz hazır değil',
    INTENT_READY:'Emir niyeti deterministik kontroller için hazır',
    ORDER_PLACED:'Canlı emir gönderildi',
    EXECUTION_RESULT:'Canlı yürütme sonucu alındı'
  };

  function leaderReasonTr(reason) {
    const key=String(reason || '').trim();
    if (!key) return '';
    if (LEADER_REASON_TR[key]) return LEADER_REASON_TR[key];
    if (/committee/i.test(key)) return '9Router analiz komitesi/model erişimi hazır değil';
    if (/spread/i.test(key)) return 'alış-satış farkı izin verilen sınırı aşıyor';
    if (/quality/i.test(key)) return 'işlem kalitesi gerekli eşiğe ulaşmadı';
    if (/expansion/i.test(key)) return 'seçilen yöndeki genişleme/momentum gücü henüz yeterli değil';
    if (/invalid USDT perpetual symbol/i.test(key)) return 'sembol Binance USDT perpetual evreniyle eşleşmedi';
    return key;
  }

  const LEADER_DIAG_FRAMES=['1m','3m','5m','15m','30m','45m','1h','4h','1d'];

  function shortPatternName(p) {
    if (!p) return '';
    if (typeof p === 'string') return p.slice(0,60);
    return String(p.name || p.type || p.pattern || p.state || '').slice(0,60);
  }

  function timeframeEvidence(unified) {
    const out={};
    for (const tf of LEADER_DIAG_FRAMES) {
      const f=unified?.frames?.[tf];
      if (!f?.available) {
        out[tf]={ available:false, summaryTr:'veri yok: '+String(f?.reason || 'UNAVAILABLE') };
        continue;
      }
      const opp=f.opportunity?.available === false ? null : f.opportunity;
      const patterns=(Array.isArray(f.patterns)?f.patterns:[]).map(shortPatternName).filter(Boolean).slice(-3);
      const smc=f.smcContext?.available === true ? f.smcContext : null;
      const dealing=smc?.dealingRange || null;
      const latestFvg=Array.isArray(f.liquidity?.fairValueGaps) && f.liquidity.fairValueGaps.length
        ? f.liquidity.fairValueGaps.at(-1) : null;
      const sweep=f.liquidity?.lastSweep;
      const sweepText=sweep
        ? String(sweep.side || sweep.type || sweep.state || sweep.direction || 'sweep')
        : '';
      const parts=[
        f.fresh ? 'taze' : 'eski',
        f.trend ? 'trend '+f.trend : '',
        finite(f.rsi14)!==null ? 'RSI '+finite(f.rsi14).toFixed(1) : '',
        f.breakOfStructure ? 'BOS '+f.breakOfStructure : '',
        smc?.swingEvent ? 'swing '+smc.swingEvent : '',
        dealing?.zone ? 'SMC '+dealing.zone+(finite(dealing.positionPct)!==null?' %'+finite(dealing.positionPct).toFixed(1):'') : '',
        latestFvg && finite(latestFvg.ce50)!==null ? 'FVG CE50 '+finite(latestFvg.ce50) : '',
        opp?.preferredSide ? 'fırsat '+opp.preferredSide : '',
        opp && finite(opp.longScore)!==null ? 'L '+finite(opp.longScore).toFixed(0) : '',
        opp && finite(opp.shortScore)!==null ? 'S '+finite(opp.shortScore).toFixed(0) : '',
        f.breakoutExecution?.status ? 'breakout '+f.breakoutExecution.status : '',
        sweepText ? 'sweep '+sweepText : '',
        patterns.length ? 'pattern '+patterns.join('/') : ''
      ].filter(Boolean);
      out[tf]={
        available:true,
        fresh:f.fresh === true,
        asOf:f.asOf || null,
        trend:f.trend || null,
        rsi14:finite(f.rsi14),
        breakOfStructure:f.breakOfStructure || null,
        longScore:opp ? finite(opp.longScore) : null,
        shortScore:opp ? finite(opp.shortScore) : null,
        preferredSide:opp?.preferredSide || null,
        breakoutStatus:f.breakoutExecution?.status || null,
        patterns,
        smc:smc ? {
          swingEvent:smc.swingEvent || null,
          swingState:smc.swingState || null,
          dealingRange:smc.dealingRange || null,
          oteReference:smc.oteReference || null,
          semantics:smc.semantics || 'SOFT_STRUCTURAL_CONTEXT_ONLY'
        } : { available:false },
        liquidity:{
          buySide:f.liquidity?.buySide || null,
          sellSide:f.liquidity?.sellSide || null,
          lastSweep:sweep || null,
          fairValueGaps:Array.isArray(f.liquidity?.fairValueGaps) ? f.liquidity.fairValueGaps.slice(-2) : []
        },
        summaryTr:parts.join(' • ')
      };
    }
    return out;
  }

  function visionDiagnosticExtras(advisory) {
    const plan=advisory?.plan || {};
    const vision=advisory?.vision || {};
    return {
      jevDecision:plan.jevDecision || null,
      planStatus:String(plan.status || ''),
      confidence:finite(plan.confidence),
      originTF:String(plan.originTF || ''),
      ownerTF:String(plan.ownerTF || ''),
      setup:String(plan.setup || ''),
      execPath:String(plan.execPath || ''),
      triggerLevelId:String(plan.triggerLevelId || ''),
      triggerTF:String(plan.triggerTF || ''),
      invalidationLevelId:String(plan.invalidationLevelId || ''),
      triggerSpec:plan.triggerSpec || null,
      tradeLane:plan.tradeLane || null,
      planWhy:String(plan.why || ''),
      planRisk:String(plan.riskNote || ''),
      waitFor:String(plan.waitFor || ''),
      supportTFs:Array.isArray(plan.supportTFs) ? plan.supportTFs.slice(0,9) : [],
      vetoTFs:Array.isArray(plan.vetoTFs) ? plan.vetoTFs.slice(0,9) : [],
      declaredSupportTFs:Array.isArray(plan.declaredSupportTFs) ? plan.declaredSupportTFs.slice(0,9) : [],
      declaredVetoTFs:Array.isArray(plan.declaredVetoTFs) ? plan.declaredVetoTFs.slice(0,9) : [],
      visionContractWarnings:Array.isArray(plan.visionContractWarnings) ? plan.visionContractWarnings.slice(0,12) : [],
      formingContext:String(plan.formingContext || ''),
      visionSummary:String(plan.visionSummary || ''),
      missingVisionFields:Array.isArray(plan.missingVisionFields) ? plan.missingVisionFields.slice(0,64) : [],
      timeframeNotes:plan.timeframeNotes && typeof plan.timeframeNotes === 'object' ? plan.timeframeNotes : {},
      timeframeDiagnostics:plan.timeframeDiagnostics && typeof plan.timeframeDiagnostics === 'object' ? plan.timeframeDiagnostics : {},
      timeframeEvidence:timeframeEvidence(advisory?.unifiedContext),
      vision:{
        ok:vision?.ok === true,
        attached:Number(vision?.attached || advisory?.committee?.vision?.attached || 0),
        required:Number(vision?.required || 9),
        barsRequested:Number(vision?.barsRequested || 128),
        mode:String(vision?.mode || 'annotated'),
        failures:Array.isArray(vision?.failures) ? vision.failures.slice(0,9) : []
      },
      committee:{
        ok:advisory?.committee?.ok === true,
        available:advisory?.committee?.available !== false && advisory?.committee?.mode !== 'unavailable',
        model:String(advisory?.committee?.model || ''),
        mode:String(advisory?.committee?.mode || ''),
        degraded:advisory?.committee?.degraded === true,
        error:String(advisory?.committee?.error || ''),
        detail:String(advisory?.committee?.detail || '').slice(0,1200),
        requiredAnalystReplies:Number(advisory?.committee?.requiredAnalystReplies || 0),
        receivedAnalystReplies:Number(advisory?.committee?.receivedAnalystReplies || 0),
        attemptedModels:Array.isArray(advisory?.committee?.attemptedModels) ? advisory.committee.attemptedModels.slice(0,12) : [],
        failed:Array.isArray(advisory?.committee?.failed) ? advisory.committee.failed.slice(0,8).map(x=>({model:String(x?.model||''),error:String(x?.error||'').slice(0,400)})) : []
      }
    };
  }

  function leaderCandidateExplanationTr(row) {
    const side=row?.side === 'LONG' ? 'LONG' : row?.side === 'SHORT' ? 'SHORT' : 'YÖNSÜZ';
    const rank=finite(row?.attackRank), projected=finite(row?.projectedRank);
    const quality=finite(row?.tradeQuality), spread=finite(row?.spreadBps);
    const support=finite(row?.directionSupport), expansion=finite(row?.directionalExpansion);
    const parts=[];
    parts.push(`${row?.symbol || 'COIN'} ${side}: ${LEADER_STAGE_TR[row?.stage] || row?.stage || 'Tarama'}.`);
    const metrics=[];
    if(rank!==null) metrics.push(`iç saldırı sırası ${rank}`);
    if(projected!==null) metrics.push(`projeksiyon ${projected}`);
    if(quality!==null) metrics.push(`kalite ${quality}`);
    if(expansion!==null) metrics.push(`${side} genişleme ${expansion}`);
    if(support!==null) metrics.push(`yön desteği ${support}`);
    if(spread!==null) metrics.push(`spread ${spread} bps`);
    if(metrics.length) parts.push('Ölçümler: '+metrics.join(', ')+'.');
    if(row?.leaderState) parts.push(`Erken fırsat durumu: ${row.leaderState}.`);
    if(row?.deepScanReason) parts.push(`Derin tarama nedeni: ${row.deepScanReason}.`);
    const activeReasons=[
      ...(Array.isArray(row?.lastReasons) ? row.lastReasons : []),
      ...(Array.isArray(row?.reasons) ? row.reasons : [])
    ].filter(Boolean);
    const warnings=Array.isArray(row?.warnings) ? row.warnings : [];
    const reasonText=[...new Set(activeReasons)].map(leaderReasonTr).filter(Boolean);
    const warningText=[...new Set(warnings)].map(leaderReasonTr).filter(Boolean);
    if(reasonText.length) parts.push('İşlem açmama nedeni: '+reasonText.join('; ')+'.');
    else if(row?.eligible) parts.push('Ön yürütme filtresi geçti; grafik, 9TF plan, risk ve canlı emir kontrolleri ayrıca geçmek zorunda.');
    if(warningText.length) parts.push('Uyarı: '+warningText.join('; ')+'.');
    if(row?.originTF || row?.ownerTF) parts.push(`Plan zaman dilimi: başlangıç ${row.originTF || '-'}, sahip ${row.ownerTF || '-'}.`);
    if(finite(row?.confidence)!==null) parts.push(`Model güveni: ${finite(row.confidence)}/100.`);
    if(row?.setup) parts.push(`Kurulum: ${row.setup}.`);
    if(row?.planWhy) parts.push(`Plan gerekçesi: ${row.planWhy}`);
    if(row?.waitFor && String(row.waitFor).toUpperCase()!=='NONE') parts.push(`Sinyal için beklenen: ${row.waitFor}`);
    if(Array.isArray(row?.supportTFs)) parts.push(`Destek TF: ${row.supportTFs.length?row.supportTFs.join(', '):'NONE'}.`);
    if(Array.isArray(row?.vetoTFs)) parts.push(`Veto TF: ${row.vetoTFs.length?row.vetoTFs.join(', '):'NONE'}.`);
    if(row?.formingContext) parts.push(`Forming bağlamı: ${row.formingContext}`);
    if(row?.visionSummary) parts.push(`9TF grafik özeti: ${row.visionSummary}`);
    if(row?.vision) parts.push(`Vision: ${Number(row.vision.attached||0)}/${Number(row.vision.required||9)} grafik, ${Number(row.vision.barsRequested||128)} mum, ${row.vision.mode||'annotated'}.`);
    if(row?.jevDecision?.summaryTr) parts.push(row.jevDecision.summaryTr);
    if(row?.planRisk) parts.push(`Risk notu: ${row.planRisk}`);
    if(row?.orderPlaced === true) parts.push('Sonuç: Binance Futures canlı emri gönderildi; koruma ve yürütme sonucu ayrıca izleniyor.');
    return parts.join(' ');
  }

  function setLeaderAutoDiagnostics(scan, rawCandidates, allowLong, allowShort) {
    const sovereignFlow=pipeline?.sovereignFlow===true;
    const rows = (Array.isArray(rawCandidates) ? rawCandidates : []).map(c => {
      const e = executionEligibility(c);
      const side = String(c?.side || '').toUpperCase();
      const directionAllowed = (side === 'LONG' && allowLong) || (side === 'SHORT' && allowShort);
      const symbolValid=/^[A-Z0-9]{1,28}USDT$/.test(String(c?.symbol||'').toUpperCase());
      const reasons = sovereignFlow ? (symbolValid?[]:['INVALID_USDT_PERPETUAL_SYMBOL']) : [...(e.reasons || [])];
      if (!sovereignFlow && !directionAllowed) reasons.push(side === 'LONG' ? 'LONG_DISABLED_BY_USER' : side === 'SHORT' ? 'SHORT_DISABLED_BY_USER' : 'DIRECTION_DISABLED');
      const row = {
        symbol:String(c?.symbol || ''),
        side:side || 'NONE',
        attackRank:finite(c?.attackRank),
        projectedRank:finite(c?.projectedRank),
        leaderState:String(c?.leaderState || ''),
        deepScanReason:String(c?.deepScanReason || ''),
        eligible:sovereignFlow ? symbolValid : (e.eligible && directionAllowed),
        reasons:[...new Set(reasons)],
        warnings:sovereignFlow ? ['SCANNER_ATTENTION_ONLY_JEV_DECIDES'] : [...(e.warnings || [])],
        reasonsTr:[...new Set(reasons)].map(leaderReasonTr),
        warningsTr:[...(e.warnings || [])].map(leaderReasonTr),
        tradeQuality:e.tradeQuality,
        directionSupport:e.directionSupport,
        spreadBps:e.spreadBps,
        directionalExpansion:e.directionalExpansion,
        selected:false,
        stage:'PREFILTER',
        stageTr:LEADER_STAGE_TR.PREFILTER
      };
      row.explanationTr=leaderCandidateExplanationTr(row);
      return row;
    });
    leaderAutoLastDiagnostics = {
      generatedAt:new Date(clock()).toISOString(),
      universeCount:Number(scan?.targetUniverseCount || scan?.universeCount || 0),
          lightweightUniverseCount:Number(scan?.lightweightUniverseCount || scan?.universeCount || 0),
      shortlistCount:rows.length,
      eligibleCount:rows.filter(x => x.eligible).length,
      priorityBuckets:scan?.priorityBuckets || null,
      attentionStatus:scan?.attentionStatus || null,
      candidates:rows.slice(0,16)
    };
    leaderHealthEvent('SCAN',{
      universeCount:leaderAutoLastDiagnostics.universeCount,
      shortlistCount:leaderAutoLastDiagnostics.shortlistCount,
      eligibleCount:leaderAutoLastDiagnostics.eligibleCount
    });
    return leaderAutoLastDiagnostics;
  }

  function annotateLeaderDiagnostic(symbol, stage, reasons = [], extra = {}) {
    const target = leaderAutoLastDiagnostics?.candidates?.find(x => x.symbol === String(symbol || '').toUpperCase());
    if (!target) return;
    // CLAUDE_R2544_SINGLE_SELECTED: aynı taramada tek seçili satır — Android/Office "SON ADAY" ile
    // "OTO" son tick'i aynı adaydan okur (karışık snapshot hatası, R2543 devir Bölüm 5).
    for (const row of leaderAutoLastDiagnostics?.candidates || []) if (row !== target) row.selected = false;
    target.selected = true;
    target.annotatedAt = new Date(clock()).toISOString();
    target.tickAt = leaderAutoLastTickAt || null;
    target.stage = String(stage || target.stage || '');
    target.stageTr = LEADER_STAGE_TR[target.stage] || target.stage;
    target.lastReasons = Array.isArray(reasons) ? reasons.slice(0,8) : [];
    target.lastReasonsTr = target.lastReasons.map(leaderReasonTr);
    Object.assign(target, extra || {});
    target.explanationTr=leaderCandidateExplanationTr(target);
  }

  async function executeLeader(body = {}) {
    if (executionBusy || leaderFlowBusy) {
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BUSY', reasons:['LIVE_EXECUTOR_BUSY'] };
    }
    leaderFlowBusy = true;
    const generation = armGeneration;
    try { return await executeLeaderExclusive(body, generation); }
    finally { leaderFlowBusy = false; leaderVisionSymbol = null; }
  }

  async function executeLeaderExclusive(body = {}, generation) {
    const policy = readPolicy(root);
    const analysisOnly = body?.analysisOnly === true;
    if (!analysisOnly && !armedNow()) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', reasons:['LIVE_NOT_ARMED'] };
    if (!analysisOnly && !policy.ok) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', reasons:policy.reasons || ['LIVE_POLICY_REQUIRED'] };

    const settings = analysisOnly
      ? { ok:true, dynamic:true, marginQuote:null, leverage:null, maxOpenPositions:null }
      : requestedExecutionSettings(body, policy);
    if (!settings.ok || !settings.dynamic) {
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', reasons:settings.reasons?.length ? settings.reasons : ['LEADER_AUTO_DYNAMIC_SETTINGS_REQUIRED'] };
    }

    const normalSize=analysisOnly?null:normalSizingGuard(settings);
    if(normalSize&&!normalSize.ok)return {ok:false,orderPlaced:false,execution:'LEADER_AUTO_BLOCKED',reasons:normalSize.reasons};
    const allowLong = body?.allowLong === true;
    const allowShort = body?.allowShort === true;
    if (!allowLong && !allowShort) {
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', reasons:['LEADER_AUTO_DIRECTION_DISABLED'] };
    }

    let scan;
    try { scan = await scanner.scan(); }
    catch (e) {
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BLOCKED', reasons:['SCANNER_UNAVAILABLE'] };
    }

    // CLAUDE_V112_SCALP_FAST_LANE / CONCURRENT_REVALIDATION: hızlı hat aynı akışı kullanır, ama
    // aday seçimi/worker/teşhis sayaçlarına dokunmaz ve tam Vision'a düşmez.
    const fastMode = body?.claudeFastLane && typeof body.claudeFastLane === 'object' ? body.claudeFastLane : null;
    const sovereignFlow=pipeline?.sovereignFlow===true;
    const rawCandidates = selectDeepCandidates(scan, sovereignFlow?24:16);
    if (!fastMode) setLeaderAutoDiagnostics(scan, rawCandidates, allowLong, allowShort);
    reconcileLeaderEligibility(rawCandidates, allowLong, allowShort);

    const candidates = rawCandidates
      .filter(x=>!reentryBlock(x?.symbol))
      .filter(x=>sovereignFlow
        ? /^[A-Z0-9]{1,28}USDT$/.test(String(x?.symbol||'').toUpperCase())
        : executionEligible(x))
      .filter(x => {
        if(sovereignFlow)return true; // scanner side is attention only; JEV may choose LONG or SHORT.
        const side = String(x?.side || '').toUpperCase();
        return (side === 'LONG' && allowLong) || (side === 'SHORT' && allowShort);
      })
      .filter(x => fastMode || String(x?.symbol || '').toUpperCase() !== fastLaneSymbol);
    if(!fastMode){
      currentCoverageCandidates=candidates;
      const symbols=new Set(candidates.map(x=>String(x?.symbol||'').toUpperCase()).filter(Boolean));
      for(const s of symbols)if(!coverageFirstSeen.has(s))coverageFirstSeen.set(s,clock());
      for(const s of coverageFirstSeen.keys())if(!symbols.has(s))coverageFirstSeen.delete(s);
    }
    if (fastMode && !candidates.some(c => String(c?.symbol || '').toUpperCase() === String(fastMode.symbol || '').toUpperCase() && (sovereignFlow || String(c?.side || '').toUpperCase() === String(fastMode.side || '').toUpperCase()))) {
      return { ok:true, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_WAIT', symbol:fastMode.symbol, reasons:[sovereignFlow?'JEV_ATTENTION_SYMBOL_NOT_FOUND':'CLAUDE_V112_FAST_LANE_CANDIDATE_NOT_ELIGIBLE'], fastLane:fastMode.kind };
    }
    if (!candidates.length) {
      leaderAutoCandidateCursor = 0;
      if(sovereignFlow){
        return { ok:true, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_WAIT', reasons:['NO_JEV_ATTENTION_CANDIDATE'], trackedRefresh:null };
      }
      const trackedRefresh = await refreshOneTrackedAnalysis(scan);
      if (trackedRefresh) leaderAutoLastDiagnostics.trackedRefresh=trackedRefresh;
      return { ok:true, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_WAIT', reasons:['NO_ALLOWED_EXECUTION_ELIGIBLE_LEADER'], trackedRefresh };
    }
    const pick = fastMode
      ? (() => { const i = candidates.findIndex(c => String(c?.symbol || '').toUpperCase() === String(fastMode.symbol || '').toUpperCase()); return { candidate:candidates[i], index:i, reason:'CLAUDE_V112_'+String(fastMode.kind || 'FAST') }; })()
      : pickLeaderCandidate(candidates);
    const selectedIndex = pick.index;
    const candidate = pick.candidate;
    if(!candidate)return {ok:true,orderPlaced:false,execution:'LEADER_AUTO_WAIT',reasons:[pick.reason]};
    attentionAttempts.set(String(candidate.symbol).toUpperCase(),clock());
    for(const [sym,at] of attentionAttempts)if(clock()-at>3600000)attentionAttempts.delete(sym);
    if (!fastMode) leaderAutoLastDiagnostics.selectionReason=pick.reason;

    // Primary scanner candidate has priority. When fresh candidates exist this tick
    // performs exactly one deep 9TF analysis; tracked-only refreshes are reserved for
    // the no-fresh-candidate path so Vision throughput is spent on opportunity coverage.
    let trackedRefresh = null;
    const existingLifecycle=leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()] || null;
    if (!existingLifecycle) upsertLeaderLifecycle(candidate,null,'DETECTED','FRESH_SCANNER_SELECTION');
    annotateLeaderDiagnostic(candidate.symbol, 'PIPELINE_SELECTED', [], { selectedIndex, lifecycle:existingLifecycle || leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()] || null });

    const trackedBeforeVision=leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()] || null;
    if(!sovereignFlow&&!fastMode&&workerEligible(trackedBeforeVision)){
      const worker=await reviewTrackedPlan(candidate,scan);
      if(worker?.handled&&worker.state==='WAIT'){
        annotateLeaderDiagnostic(candidate.symbol,'WORKER_WAIT',['PLAN_WORKER_WAIT'],{
          workerState:worker.state,workerSource:worker.source,workerReason:worker.reason,
          workerRecheckTFs:worker.recheckTFs,workerVisionAvoided:true
        });
        return {
          ok:true,orderPlaced:false,liveAllowed:false,execution:'LEADER_AUTO_WAIT',
          symbol:candidate.symbol,reasons:['PLAN_WORKER_WAIT'],worker,visionAvoided:true
        };
      }
      if(worker?.handled){
        const stage=worker.state==='TRIGGERED'?'WORKER_TRIGGER':'WORKER_REFRESH';
        const reason=worker.state==='TRIGGERED'?'PLAN_WORKER_TRIGGERED':'PLAN_WORKER_REFRESH_REQUIRED';
        annotateLeaderDiagnostic(candidate.symbol,stage,[reason],{
          workerState:worker.state,workerSource:worker.source,workerReason:worker.reason,
          workerRecheckTFs:worker.recheckTFs
        });
      }
    }

    let advisory;
    const analysisStartedAt=Number.isFinite(clock()) ? clock() : Date.now();
    // CLAUDE_V111_TRIGGER_REVALIDATION: worker sayısal kapanış tetiği gördüyse 8 dk'lık Vision yerine
    // saklanan planın hızlı yeniden doğrulaması denenir (geçmezse pipeline tam 9TF'ye döner).
    const revalIntent=fastMode
      ? (fastMode.kind==='REVALIDATION' ? fastMode.revalIntent : null)
      : claudeV111.revalidationIntent(leaderAnalysisState.bySymbol?.[String(candidate.symbol||'').toUpperCase()],{now:clock()});
    const fastIntent=fastMode?.kind==='SCALP'&&fastMode.signal?{...fastMode.signal,side:fastMode.side}:null;
    if(!fastMode)leaderVisionSymbol=String(candidate.symbol||'').toUpperCase();
    try {
      advisory = await pipeline.run({
        scan,
        store,
        committee,
        executionIntent:{
          symbol:candidate.symbol,
          ...(revalIntent?{triggerRevalidation:revalIntent}:{}),
          ...(fastIntent?{scalpFastLane:fastIntent}:{}),
          ...(fastMode?{revalidationOnly:true}:{})
        }
      });
      const analysisEndedAt=Number.isFinite(clock()) ? clock() : Date.now();
      if(advisory?.plan)advisory.plan.releaseContract='R2542_JEV_TRADER_OFFICE';
      const planStatus=String(advisory?.plan?.status || advisory?.status || 'REVIEW_REQUIRED').toUpperCase();
      const preJevStatus=String(advisory?.preJevPlan?.status || advisory?.plan?.previousStatus || planStatus).toUpperCase();
      const planReason=String(advisory?.plan?.reason || advisory?.reason || '');
      const jevDecision=advisory?.jevDecision || advisory?.plan?.jevDecision || null;
      const jevShadowDecision=advisory?.jevShadowDecision || advisory?.plan?.jevShadowDecision || null;
      const visionUnavailable=planReason==='VISION_COMMITTEE_UNAVAILABLE' || advisory?.committee?.available===false || advisory?.committee?.mode==='unavailable';
      leaderHealthEvent('ANALYSIS',{
        symbol:String(candidate.symbol || ''),
        preJevStatus,
        planStatus,
        tradeLaneName:String(advisory?.plan?.lane || advisory?.plan?.tradeLane?.name || advisory?.preJevPlan?.tradeLane?.name || ''),
        momentumStage:String(advisory?.plan?.tradeLane?.stage || advisory?.preJevPlan?.tradeLane?.stage || ''),
        scalpReady:advisory?.plan?.tradeLane?.scalpReady===true || advisory?.preJevPlan?.tradeLane?.scalpReady===true,
        main15Ready:advisory?.plan?.tradeLane?.main15Ready===true || advisory?.preJevPlan?.tradeLane?.main15Ready===true,
        jevSovereign:advisory?.jevSovereign===true,
        decisionOwner:jevDecision?.decisionOwner||'JEV',decisionRoute:jevDecision?.decisionRoute||null,
        analysisSkipped:advisory?.analysisSkipped===true,
        materialChangeReason:advisory?.jevDecision?.materialChangeReason||advisory?.materialChangeReason||null,
        jevPass1Called:advisory?.jevPass1?.called===true,
        jevLaneFocus:advisory?.jevPass1?.laneFocus||null,
        jevDirectionFocus:advisory?.jevPass1?.directionFocus||null,
        jevRequestedEvidence:Array.isArray(advisory?.jevPass1?.requestedEvidence)?advisory.jevPass1.requestedEvidence.slice(0,16):[],
        jevRequestedEvidenceCount:Array.isArray(advisory?.jevPass1?.requestedEvidence)?advisory.jevPass1.requestedEvidence.length:0,
        jevFinalAction:advisory?.jevDecision?.action||null,
        jevEntryTiming:advisory?.jevDecision?.entryTiming||advisory?.plan?.entryTiming||null,
        jevWaitReason:advisory?.jevDecision?.waitReason||advisory?.plan?.waitReason||null,
        jevSetupFamily:advisory?.jevDecision?.setupFamily||advisory?.plan?.setupFamily||null,
        jevCalled:jevDecision?.called===true,
        jevVeto:jevDecision?.veto===true,
        jevReasons:Array.isArray(jevDecision?.vetoReasons)?jevDecision.vetoReasons.slice(0,8):[],
        jevShadowCalled:jevShadowDecision?.called===true,
        jevShadowWouldVeto:jevShadowDecision?.veto===true,
        jevRoleWeightedVeto:jevDecision?.claudeRoleWeighted?.veto===true,
        jevShadowRoleWeightedVeto:jevShadowDecision?.claudeRoleWeighted?.veto===true,
        jevShadowRoleWeightedCalled:Boolean(jevShadowDecision?.claudeRoleWeighted),
        claudeDtWouldQualify:advisory?.plan?.claudeDeterministicTrigger?.wouldQualify===true||advisory?.plan?.claudeDeterministicTrigger?.applied===true,
        claudeDtLane:advisory?.plan?.claudeDeterministicTrigger?.laneName||null,
        claudeRevalidationAttempted:Boolean(revalIntent),
        claudeFastLane:fastMode?String(fastMode.kind||'FAST'):null,
        claudeFastLaneQualified:Boolean(fastMode)&&preJevStatus==='QUALIFIED',
        claudeRevalidated:advisory?.plan?.claudeTriggerRevalidation?.ok===true&&advisory?.committee?.mode==='claude_v111_trigger_revalidation',
        claudeRevalidationReasons:(Array.isArray(advisory?.plan?.claudeTriggerRevalidation?.reasons)&&advisory.plan.claudeTriggerRevalidation.reasons.length?advisory.plan.claudeTriggerRevalidation.reasons:(Array.isArray(advisory?.plan?.claudeTriggerRevalidationShadow?.reasons)?advisory.plan.claudeTriggerRevalidationShadow.reasons:[])).slice(0,8),
        claudeDtApplied:advisory?.plan?.claudeDeterministicTrigger?.applied===true,
        claudeTriggerAutoSelected:advisory?.plan?.triggerSpec?.autoSelected===true,
        claudeNumericWait:advisory?.plan?.waitForRepairedBy==='CLAUDE_V109_NUMERIC_WAIT_FALLBACK',
        jevShadowReasons:Array.isArray(jevShadowDecision?.vetoReasons)?jevShadowDecision.vetoReasons.slice(0,8):[],
        reason:planReason,
        reasons:[...new Set([planReason,...(Array.isArray(jevDecision?.vetoReasons)?jevDecision.vetoReasons:[])].filter(Boolean))],
        durationMs:Math.max(0,analysisEndedAt-analysisStartedAt),
        visionAttached:Number(advisory?.vision?.attached || 0),
        visionRequired:Number(advisory?.vision?.required ?? (advisory?.jevSovereign===true?0:9)),
        visionBatchSize:Number(advisory?.committee?.localVisionBatchSize || 0) || null,
        visionFreeQuotaFallback:advisory?.committee?.mode==='kiro_free_quota_fallback' || advisory?.committee?.visionKiroFreeQuota===true&&advisory?.committee?.localVisionFailed===true,
        visionUnavailable
      });
    } catch (e) {
      const analysisEndedAt=Number.isFinite(clock()) ? clock() : Date.now();
      const rs=[String(e?.message || 'LEADER_PLAN_FAILED').slice(0,160)];
      leaderHealthEvent('ANALYSIS',{
        symbol:String(candidate.symbol || ''),
        planStatus:'ERROR',
        reason:rs[0],
        reasons:rs,
        durationMs:Math.max(0,analysisEndedAt-analysisStartedAt),
        visionUnavailable:/VISION|COMMITTEE|MODEL/i.test(rs[0])
      });
      annotateLeaderDiagnostic(candidate.symbol, 'PIPELINE_ERROR', rs);
      return {
        ok:false,
        orderPlaced:false,
        liveAllowed:false,
        retryable:true,
        execution:'LEADER_AUTO_BLOCKED',
        symbol:candidate.symbol,
        reasons:rs
      };
    }

    if(advisory?.analysisSkipped)return {ok:true,orderPlaced:false,liveAllowed:false,execution:'LEADER_AUTO_WAIT',symbol:candidate.symbol,reasons:['UNCHANGED_EVIDENCE']};
    if (fastMode && (!advisory?.plan || String(advisory.plan.status || '').toUpperCase() !== 'QUALIFIED')) {
      // Hızlı hat: nitelikli değilse (sinyal kayboldu / Jev veto / hat kuralı) takip planı yazılmaz;
      // ana döngü coini normal 9TF akışıyla ele alır.
      const rs=[...new Set([fastMode.kind==='SCALP'?'CLAUDE_V112_FAST_LANE_NOT_QUALIFIED':fastMode.kind==='JEV_ATTENTION'?'JEV_ATTENTION_NOT_QUALIFIED':'CLAUDE_V112_REVALIDATION_NOT_QUALIFIED', advisory?.plan?.reason || advisory?.reason].filter(Boolean))];
      annotateLeaderDiagnostic(candidate.symbol, 'FAST_LANE_NOT_QUALIFIED', rs, visionDiagnosticExtras(advisory));
      // CLAUDE_R2544_STALE_LIFECYCLE_FIX: JEV_ATTENTION yeni kararı (WATCH) eski ARMED/MARKET_NOW satırını ezmeli;
      // aksi halde Office/Android dakikalar önceki MARKET_NOW'u güncel sanır (R2543 devir: BTWUSDT 17:15→17:52Z).
      if ((fastMode.kind==='REVALIDATION'||fastMode.kind==='JEV_ATTENTION') && advisory?.plan && advisory?.unifiedContext) {
        // Jev vetosundan sonra aynı plan tekrar hızlı yola girmesin: yaşam döngüsü güncellenir (latch temizlenir).
        upsertLeaderLifecycle(candidate,advisory,null,(fastMode.kind==='JEV_ATTENTION'?'JEV_ATTENTION_':'CLAUDE_V112_REVALIDATION_')+String(advisory.plan.status || 'REVIEW_REQUIRED').toUpperCase());
      }
      return { ok:true, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_WAIT', symbol:candidate.symbol, plan:advisory?.plan || null, reasons:rs, fastLane:fastMode.kind };
    }
    if (!advisory?.candidateFound || !advisory?.plan || !advisory?.unifiedContext) {
      markLeaderEligibility(candidate.symbol,false,advisory?.reason || 'LEADER_PLAN_NOT_READY');
      const rs=[advisory?.reason || 'LEADER_PLAN_NOT_READY'];
      annotateLeaderDiagnostic(candidate.symbol, 'PLAN_NOT_READY', rs, visionDiagnosticExtras(advisory));
      const existingTrack=leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()];
      if (existingTrack) {
        existingTrack.lastAnalyzedAt=clock();
        existingTrack.lastDetail=String(rs[0] || 'PLAN_NOT_READY').slice(0,240);
        leaderAnalysisState.bySymbol[String(candidate.symbol || '').toUpperCase()]=existingTrack;
        writeLeaderAnalysisState();
      }
      // A fresh eligible scanner candidate already consumed the 9TF slot for this tick.
      // Do not immediately launch a second tracked-refresh analysis: it reduces coverage
      // and can starve other fresh candidates. Tracked setups are refreshed when no fresh
      // execution candidate is available, or when they rotate back through the scanner.
      return {
        ok:true,
        orderPlaced:false,
        liveAllowed:false,
        execution:'LEADER_AUTO_WAIT',
        symbol:candidate.symbol,
        reasons:rs
      };
    }

    markLeaderEligibility(candidate.symbol,true,'FRESH_PIPELINE_ANALYSIS');

    if (String(advisory.plan.status || '').toUpperCase() !== 'QUALIFIED') {
      const rs=[...new Set(['LEADER_PLAN_NOT_QUALIFIED', advisory.plan.reason].filter(Boolean))];
      annotateLeaderDiagnostic(candidate.symbol, 'PLAN_NOT_QUALIFIED', rs, visionDiagnosticExtras(advisory));
      const lifecycle=upsertLeaderLifecycle(candidate,advisory,null,'PLAN_'+String(advisory.plan.status || 'REVIEW_REQUIRED').toUpperCase());
      const workerLifecycle=String(advisory.plan.status||'').toUpperCase()==='WATCH'
        ? activatePlanWorker(candidate.symbol,'VISION_WATCH_REGISTERED')
        : lifecycle;
      // CLAUDE_V109_DETERMINISTIC_TRIGGER_SHADOW: kod "QUALIFIED olurdu" dediyse ChatGPT'nin gölge
      // sonuç altyapısına (15m/60m) aynı anda giriş fiyatıyla kaydedilir → 24 saatte isabet ölçülür.
      try{
        const dtShadow=advisory?.plan?.claudeDeterministicTrigger;
        const dtRow=leaderAnalysisState.bySymbol?.[String(candidate.symbol||'').toUpperCase()];
        if(dtShadow?.wouldQualify===true&&dtRow){
          dtRow.claudeDtWouldQualifyAt=clock();
          dtRow.claudeDtWouldQualifyCount=Number(dtRow.claudeDtWouldQualifyCount||0)+1;
          dtRow.claudeDtTf=dtShadow.tf||null;
          dtRow.claudeDtLevel=finite(dtShadow.level);
          if(!Number(dtRow.shadowTriggeredAt||0)&&finite(dtShadow.livePrice)!==null){
            dtRow.shadowTriggeredAt=clock();
            dtRow.shadowEntryPrice=finite(dtShadow.livePrice);
            dtRow.shadowTriggerReason='CLAUDE_V109_DT_WOULD_QUALIFY';
            dtRow.shadowPlanAt=Number(dtRow.shadowPlanAt||0)||clock();
          }
          leaderAnalysisState.bySymbol[String(candidate.symbol||'').toUpperCase()]=dtRow;
          writeLeaderAnalysisState();
          leaderHealthEvent('CLAUDE_DT_SHADOW',{symbol:candidate.symbol,side:advisory.plan.side,tf:dtShadow.tf,level:dtShadow.level});
        }
      }catch{}
      annotateLeaderDiagnostic(candidate.symbol, 'PLAN_NOT_QUALIFIED', rs, { ...visionDiagnosticExtras(advisory), lifecycle:workerLifecycle });
      // Coverage-first: one deep 9TF analysis per Leader Auto tick when fresh candidates
      // exist. Persistent tracked setups are refreshed by the no-candidate path instead.
      return {
        ok:true,
        orderPlaced:false,
        liveAllowed:false,
        execution:'LEADER_AUTO_WAIT',
        symbol:candidate.symbol,
        plan:advisory.plan,
        reasons:rs
      };
    }
    // CLAUDE_V112: hızlı scalp planı, emir açılmadıkça Vision'ın WATCH takibini ezmez.
    const fastScalp=fastMode?.kind==='SCALP';
    const qualifiedLifecycle=fastScalp?(leaderAnalysisState.bySymbol?.[String(candidate.symbol||'').toUpperCase()]||null):upsertLeaderLifecycle(candidate,advisory,'ARMED','PLAN_QUALIFIED');
    const completedWorkerLifecycle=(fastScalp?null:finishPlanWorker(candidate.symbol,'PLAN_QUALIFIED_AFTER_FULL_9TF')) || qualifiedLifecycle;
    annotateLeaderDiagnostic(candidate.symbol, 'PLAN_QUALIFIED', [], { ...visionDiagnosticExtras(advisory), lifecycle:completedWorkerLifecycle });
    const bindingJev=advisory?.jevDecision || advisory?.plan?.jevDecision || null;
    const jevFinalAuthority=bindingJev?.called===true && bindingJev?.veto!==true;
    if(jevFinalAuthority){
      leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'APPROVED',symbol:candidate.symbol,side:advisory.plan.side});
    }

    if (analysisOnly) {
      // Analysis-only mode must not double-consume Vision on the same tick. The qualified
      // candidate is already fully analyzed; tracked refresh waits for a later idle/no-candidate turn.
      return {
        ok:true,
        orderPlaced:false,
        liveAllowed:false,
        analysisOnly:true,
        execution:'LEADER_AUTO_WAIT_ARM',
        symbol:candidate.symbol,
        plan:advisory.plan,
        reasons:['LIVE_NOT_ARMED'],
        trackedRefresh:null,
        analysisLifecycle:leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()] || null
      };
    }

    // Hard safety takes precedence over strategic approval: a disarm/re-arm while
    // analysis is in flight invalidates that generation before any JEV-final handoff.
    if (!armedNow() || generation !== armGeneration) {
      const rs=['LIVE_DISARMED_DURING_PREFLIGHT'];
      annotateLeaderDiagnostic(candidate.symbol,'EXECUTION_RESULT',rs,{execution:'LEADER_AUTO_BLOCKED',orderPlaced:false});
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BLOCKED', symbol:candidate.symbol, plan:advisory.plan, reasons:rs };
    }

    if (!jevFinalAuthority) {
      const rs=['JEV_FINAL_APPROVAL_REQUIRED'];
      annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{jevDecision:bindingJev});
      return {ok:true,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_WAIT',symbol:candidate.symbol,plan:advisory.plan,reasons:rs};
    }
    const jevSide=String(advisory?.plan?.side||'').toUpperCase();
    if((jevSide==='LONG'&&!allowLong)||(jevSide==='SHORT'&&!allowShort)){
      const rs=[jevSide==='LONG'?'LONG_DISABLED_BY_USER':'SHORT_DISABLED_BY_USER'];
      annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{jevDecision:bindingJev});
      return {ok:true,orderPlaced:false,liveAllowed:false,retryable:false,execution:'LEADER_AUTO_WAIT',symbol:candidate.symbol,plan:advisory.plan,reasons:rs};
    }

    const creds = currentCredentials();
    if (!credentialsReady(creds)) {
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', reasons:['BINANCE_CREDENTIALS_REQUIRED'] };
    }

    const scalpCostGate=['1m','3m','5m'].includes(String(advisory.plan.originTF || '').toLowerCase());
    const finalAuthoritySoftWarnings=[];
    let commissionRate=null;
    let commissionMeta=null;
    if (scalpCostGate) {
      commissionMeta=await takerCommissionRateFor(candidate.symbol,creds);
      if (!commissionMeta.ok) {
        const warning=commissionMeta.reason || 'BINANCE_COMMISSION_RATE_UNAVAILABLE';
        finalAuthoritySoftWarnings.push(warning);
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'SOFT_WARNING',symbol:candidate.symbol,reason:warning});
      } else {
        commissionRate=commissionMeta.rate;
      }
    }

    let symbolInfo;
    try {
      const ex = await transport._fetchJson('GET', '/fapi/v1/exchangeInfo');
      symbolInfo = Array.isArray(ex?.symbols) ? ex.symbols.find(x => String(x?.symbol || '').toUpperCase() === String(candidate.symbol).toUpperCase()) : null;
    } catch (e) {
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BLOCKED', symbol:candidate.symbol, reasons:['BINANCE_EXCHANGE_INFO_UNAVAILABLE'] };
    }
    if (!symbolInfo) {
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LEADER_AUTO_BLOCKED', symbol:candidate.symbol, reasons:['BINANCE_SYMBOL_FILTERS_UNAVAILABLE'] };
    }

    let freshEntryPrice=null;
    try{
      const ticker=await transport._fetchJson('GET','/fapi/v1/ticker/price',{params:{symbol:candidate.symbol}});
      freshEntryPrice=finite(ticker?.price);
    }catch{}
    if(freshEntryPrice===null||freshEntryPrice<=0){
      const rs=['LIVE_ENTRY_PRICE_REFRESH_FAILED'];
      annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs);
      leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs});
      leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs});
      return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs};
    }
    // CLAUDE_V109_TRIGGER_CHASE_GATE + CLAUDE_V109_ENTRY_REFERENCE_FRESH:
    // ChatGPT v109 transport sapmasını tetik seviyesine göre %0,5 ile ölçüyordu; kırılım mumu çoğu
    // altcoinde tetikten >%0,5 uzakta kapandığı için bu, girişi sistematik olarak kilitliyordu.
    // Tetikten uzaklık ATR ölçekli ayrı kapıda ölçülür; transport sapması taze fiyata göre ölçülür
    // (intent → gönderim arası kayma koruması).
    const chasePlan=advisory?.plan||{};
    const chaseTf=String(chasePlan?.triggerSpec?.valid===true?chasePlan.triggerSpec.tf:chasePlan.originTF||'').toLowerCase();
    const chase=claudeV109.chaseGate({
      side:chasePlan.side,
      freshPrice:freshEntryPrice,
      analyzedPrice:finite(advisory?.unifiedContext?.livePrice),
      triggerPrice:chasePlan?.triggerSpec?.valid===true?finite(chasePlan.triggerSpec.triggerPrice):null,
      atrPct:finite(advisory?.unifiedContext?.frames?.[chaseTf]?.atrPct),
      maxEntryDeviationPct:policy.maxEntryDeviationPct
    });
    if(!chase.ok){
      const warning=chase.reason||'CLAUDE_V109_CHASE_INPUT_INVALID';
      finalAuthoritySoftWarnings.push(warning);
      leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'SOFT_WARNING',symbol:candidate.symbol,reason:warning,chase});
    }
    // CLAUDE_R2544_REENTRY_COOLDOWN (bağlayıcı, her yol için son kapı: takip yenilemesi dahil)
    {
      const lsp=lossStreakPause();
      if(lsp){
        const rs=['LOSS_STREAK_PAUSE'];
        annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{lossStreak:lsp});
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs,lossStreak:lsp});
        leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs,lossStreak:lsp});
        return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,lossStreak:lsp};
      }
      const rb=reentryBlock(candidate.symbol);
      if(rb){
        const rs=['REENTRY_COOLDOWN_AFTER_LOSS'];
        annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{reentryCooldown:rb});
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs,reentryCooldown:rb});
        leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs,reentryCooldown:rb});
        return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,reentryCooldown:rb};
      }
    }
    // CLAUDE_R2544_CHASE_R_GUARD (bağlayıcı): risk tavanı kalktığı için kovalama stop mesafesini şişirir.
    // Analiz fiyatından giriş yönünde >chaseMaxRunR (varsayılan 0.5R) kaçtıysa veya stop zaten geçildiyse
    // piyasa emri AÇILMAZ; sembol hızlı hatta öncelik alır → 20 sn içinde taze veriyle yeniden JEV.
    {
      const gcfg=positionGuard.readConfig(root);
      // Referans: JEV planının giriş fiyatı (yoksa analiz anındaki canlı fiyat).
      const aPrice=finite(chasePlan?.entryPrice)??finite(advisory?.unifiedContext?.livePrice);
      const pStop=finite(chasePlan?.stopPrice)??finite(chasePlan?.invalidationPrice);
      const cSide=String(chasePlan?.side||'').toUpperCase();
      if(aPrice!==null&&aPrice>0&&pStop!==null&&['LONG','SHORT'].includes(cSide)&&Math.abs(aPrice-pStop)>0){
        const dir=cSide==='LONG'?1:-1;
        const R0=Math.abs(aPrice-pStop);
        const runR=dir*(freshEntryPrice-aPrice)/R0;
        const stopBreached=dir===1?freshEntryPrice<=pStop:freshEntryPrice>=pStop;
        if(stopBreached||runR>gcfg.chaseMaxRunR){
          const rs=[stopBreached?'CHASE_STOP_ALREADY_BREACHED':'CHASE_EXCEEDS_R_LIMIT'];
          const chaseR={analysisPrice:aPrice,freshPrice:freshEntryPrice,stopPrice:pStop,runR:Number(runR.toFixed(3)),limitR:gcfg.chaseMaxRunR};
          const symU=String(candidate.symbol||'').toUpperCase();
          if(!stopBreached)fastLanePriority.set(symU,{until:clock()+gcfg.chasePriorityMin*60000,reason:rs[0],at:clock(),lastRunAt:clock(),runs:0});
          annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{chaseR});
          leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs,chaseR});
          leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs,chaseR});
          return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,chaseR,requeued:!stopBreached};
        }
      }
    }
    // R2544.60_SUB_LANE_GATE: the user's sub-lane choice (5M scalp / 15M main); a deselected lane opens nothing.
    {
      const lg=subLaneGate(chasePlan,!!body?.claudeFastLane);
      if(!lg.ok){
        const rs=[lg.reason];
        try{store.journal('LANE_NOT_SELECTED',candidate.symbol,{reason:lg.reason,desk:lg.desk||null,lane:chasePlan?.lane||null,side:chasePlan?.side||null});}catch{}
        annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{subLane:lg});
        leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs});
        return {ok:false,orderPlaced:false,liveAllowed:false,retryable:false,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs};
      }
    }
    // R45 LOCATION_CHASE_GUARD (binding, user rule 05.10.2026): no chasing, LONG or SHORT. A stretched owner-TF
    // leg with price in the wrong zone (confirmed by the other TF) or HIGH chase risk is not entered at market
    // unless price is inside the side's own OTE/OB/FVG; the plan waits for its zone. Live 05.10: BR SHORT was
    // opened at 5m/15m DISCOUNT EXTENDED/EXTREME, SHORT_HIGH, ~2.5% below its 5m short OTE and lost 11.44 USDT.
    {
      const gate=locationChaseGate({side:chasePlan?.side,lane:chasePlan?.lane||chasePlan?.tradeLaneName,ownerTF:chasePlan?.ownerTF,frames:advisory?.unifiedContext?.frames||{},price:freshEntryPrice});
      if(!gate.ok){
        const rs=['LOCATION_CHASE_BLOCK'];
        try{store.journal('LOCATION_CHASE_BLOCK',candidate.symbol,{...gate,price:freshEntryPrice,lane:chasePlan?.lane||null,setupFamily:chasePlan?.setupFamily||null,entryTiming:chasePlan?.entryTiming||null});}catch{}
        annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{locationChase:gate});
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs,locationChase:gate});
        leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs,locationChase:gate});
        return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,locationChase:gate};
      }
    }
    // R2544.55 JEV_EDGE_GATE (user 07.10.2026; measured: 44.5% of entries reached +1R before the stop, fees 41% of the
    // loss). JEV answers "+1R before the stop within 4 h?" per plan; code enters only when EV after fees >= evMinR and
    // JEV's plan choice is not a coin flip. Only removes an entry; a missing answer never blocks (journaled).
    {
      const edge=advisory?.plan?.jevDecision?.jevEdge||advisory?.jevDecision?.jevEdge||null;
      const eg=jevEdgeLib.edgeGate({edge,side:chasePlan?.side,entryPrice:freshEntryPrice,stopPrice:finite(chasePlan?.stopPrice),config:jevEdgeLib.readEdgeConfig(root)});
      advisory.jevEdgeGate=eg;
      try{store.journal('JEV_EDGE_GATE',candidate.symbol,{...eg,side:chasePlan?.side||null,lane:chasePlan?.lane||null,entryPrice:freshEntryPrice,stopPrice:finite(chasePlan?.stopPrice),takeProfit1:finite(chasePlan?.takeProfit1),planId:edge?.selected?.planId||null,setupFamily:chasePlan?.setupFamily||null,fastLane:Boolean(body?.claudeFastLane)});}catch{}
      if(!eg.ok){
        const rs=eg.reasons||[eg.reason||'JEV_EDGE_BLOCK'];
        annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{jevEdge:eg});
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs,jevEdge:eg});
        leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs,jevEdge:eg});
        return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,jevEdge:eg};
      }
    }
    const requestedNotional=Number(settings.marginQuote)*Number(settings.leverage);
    const maintenance=await maintenanceMarginRateFor(candidate.symbol,requestedNotional,creds);
    if(!maintenance.ok){
      const rs=[maintenance.reason||'BINANCE_MAINT_MARGIN_UNAVAILABLE'];
      annotateLeaderDiagnostic(candidate.symbol,'INTENT_NOT_READY',rs,{maintenanceMargin:maintenance});
      leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:rs});
      leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0],reasons:rs});
      return {ok:false,orderPlaced:false,liveAllowed:false,retryable:true,execution:'LEADER_AUTO_BLOCKED',symbol:candidate.symbol,plan:advisory.plan,reasons:rs,maintenanceMargin:maintenance};
    }
    const freshUnified={...advisory.unifiedContext,livePrice:freshEntryPrice};
    const entryReferencePrice=freshEntryPrice;
    // CLAUDE_R2543_RISK_CAP_BINDING: yapılandırılmış risk tavanı (live-policy limits.maxRiskPctPerTrade)
    // × güncel equity → mutlak USDT tavanı. Config DEĞERİ değiştirilmez; yalnız gerçekten uygulanır.
    const riskCapContext=await resolveRiskCapQuote(policy);
    const intent = buildLeaderLiveIntent({
      candidate,
      unified:freshUnified,
      plan:advisory.plan,
      marginQuote:settings.marginQuote,
      leverage:settings.leverage,
      filters:exchangeFiltersFor(symbolInfo),
      takerCommissionRate:commissionRate,
      entryReferencePrice,
      maintenanceMarginRate:maintenance.rate,
      maintenanceAmount:maintenance.cum||0,
      jevFinalAuthority:true,
      riskCapQuote:riskCapContext.riskCapQuote
    });
    intent.riskCapContext=riskCapContext;
    intent.analysisEntryPrice=finite(advisory?.unifiedContext?.livePrice);
    intent.freshEntryPrice=freshEntryPrice;
    intent.chase=chase;
    intent.maintenanceMargin=maintenance;
    intent.finalAuthoritySoftWarnings=[...new Set([...(intent.softWarnings||[]),...finalAuthoritySoftWarnings])];
    if (!intent.ok) {
      // CLAUDE_R2543_OBS_RISK_NUMBERS: blok nedeni yalnız kod değil, onu doğuran sayılarla kaydedilir
      // (Office/journal ve fast-lane logu). Salt gözlem; karar/boyut mantığı değişmez.
      const riskContext=intentRiskContext(intent,riskCapContext,settings);
      leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'HARD_BLOCK',symbol:candidate.symbol,reasons:intent.reasons||[],riskContext});
      const rs=intent.reasons || ['LEADER_INTENT_NOT_READY'];
      leaderHealthEvent('EXECUTION_STAGE',{stage:'HARD_BLOCK',symbol:candidate.symbol,reason:rs[0]||null,reasons:rs,riskContext});
      annotateLeaderDiagnostic(candidate.symbol, 'INTENT_NOT_READY', rs, {
        costModel:intent.costModel || null,
        commission:commissionMeta
      });
      return {
        ok:false,
        orderPlaced:false,
        liveAllowed:false,
        retryable:false,
        riskContext,
        execution:'LEADER_AUTO_BLOCKED',
        symbol:candidate.symbol,
        plan:advisory.plan,
        intent,
        reasons:rs
      };
    }
    const enterableLifecycle=fastScalp?qualifiedLifecycle:upsertLeaderLifecycle(candidate,advisory,'ENTERABLE','LIVE_INTENT_READY');
    annotateLeaderDiagnostic(candidate.symbol, 'INTENT_READY', [], {
      lifecycle:enterableLifecycle,
      costModel:intent.costModel || null,
      riskQuote:intent.riskQuote,
      stopDistancePct:intent.stopDistancePct,
      estimatedLiquidationDistancePct:intent.estimatedLiquidationDistancePct,
      entryPrice:intent.entryPrice,
      entryReferencePrice:intent.entryReferencePrice,
      analysisEntryPrice:intent.analysisEntryPrice,
      commission:commissionMeta,
      jevFinalAuthority:true,
      finalAuthoritySoftWarnings:intent.finalAuthoritySoftWarnings
    });
    leaderHealthEvent('JEV_FINAL_AUTHORITY',{stage:'INTENT_BUILT',symbol:candidate.symbol,warnings:intent.finalAuthoritySoftWarnings});

    const now = clock();
    const eventBucket = Math.floor(now / 60000);
    const lineageBucket = Math.floor(now / (5 * 60000));
    const side = intent.side;
    const eventId = `LH:${intent.symbol}:${side}:${eventBucket}`;
    const lineageId = `LH:${intent.symbol}:${side}:${intent.originTF}:${lineageBucket}`;
    const clientOrderId = `LH${intent.symbol.slice(0,8)}${side[0]}${eventBucket.toString(36)}`.slice(0,36);
    const order = {
      action:'OPEN',
      symbol:intent.symbol,
      side,
      orderType:'MARKET',
      quantity:intent.quantity,
      entryPrice:intent.entryPrice,
      stopPrice:intent.stopPrice,
      takeProfit1:intent.takeProfit1,
      takeProfit2:intent.takeProfit2,
      takeProfit3:intent.takeProfit3,
      managementStyle:intent.managementStyle||null,
      targetProfile:intent.targetProfile||null,
      partialProfile:intent.partialProfile||null,
      partialFractions:Array.isArray(intent.partialFractions)?intent.partialFractions.slice(0,3):null,
      breakevenRule:intent.breakevenRule||null,
      trailRule:intent.trailRule||null,
      clientOrderId,
      lineageId
    };

    leaderHealthEvent('EXECUTION_STAGE',{
      stage:'INTENT_READY',
      symbol:intent.symbol,
      reason:null
    });
    // CLAUDE_V111_TRAILING_RUNNER: giriş anındaki runner modu (BINDING → TP3 yerine iz süren stop).
    const runnerCfgAtEntry=claudeV111.readConfig();
    const runnerModeAtEntry=runnerCfgAtEntry.runnerMode;
    // CLAUDE_V112: emir kilidi kısa sürer (tek emir gönderimi); Jev onaylı işlem düşürülmez, 20 sn beklenir.
    for (let waited=0; executionBusy && waited<20000; waited+=250) await new Promise(r=>setTimeout(r,250));
    if (!armedNow() || generation !== armGeneration) {
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BLOCKED', symbol:candidate.symbol, plan:advisory.plan, reasons:['LIVE_DISARMED_DURING_PREFLIGHT'] };
    }
    if (executionBusy) {
      annotateLeaderDiagnostic(candidate.symbol,'EXECUTION_RESULT',['LIVE_EXECUTOR_BUSY'],{execution:'LEADER_AUTO_BUSY',orderPlaced:false});
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LEADER_AUTO_BUSY', symbol:candidate.symbol, plan:advisory.plan, reasons:['LIVE_EXECUTOR_BUSY'] };
    }
    executionBusy = true;
    let result;
    const entryOrderAt = clock();
    try {
    result = await executeExclusive({
      eventId,
      order,
      structuralInvalidationPrice:intent.structuralInvalidationPrice,
      bufferQuote:intent.buffer,
      initialStopPrice:intent.stopPrice,
      requestedMarginQuote:settings.marginQuote,
      requestedLeverage:settings.leverage,
      requestedMaxOpenPositions:settings.maxOpenPositions,
      approvedAnalysis:{
        source:'LEADER_AUTO_9TF_JEV_APPROVED',
        approvedAt:clock(),
        symbol:intent.symbol,
        side:intent.side,
        plan:advisory.plan,
        unifiedContext:advisory.unifiedContext,
        jevDecision:advisory.jevDecision || advisory.plan?.jevDecision || null,
        finalAuthority:true,
        softWarnings:intent.finalAuthoritySoftWarnings
      }
    }, generation, { normalSizingRevision:normalSize?.revision, claudeRunnerMode:runnerModeAtEntry, claudeRunnerShare:runnerCfgAtEntry.runnerShare });
    } finally { executionBusy = false; }
    leaderHealthEvent('EXECUTION_STAGE',{
      stage:result?.orderPlaced===true?'ORDER_PLACED':'EXECUTION_RESULT',
      symbol:intent.symbol,
      tradeLaneName:String(advisory?.plan?.lane || advisory?.plan?.tradeLane?.name || ''),
      orderPlaced:result?.orderPlaced===true,
      reason:Array.isArray(result?.reasons)&&result.reasons.length?String(result.reasons[0]):null
    });
    leaderHealthEvent('JEV_FINAL_AUTHORITY',{
      stage:result?.orderPlaced===true?'ORDER_PLACED':'HARD_BLOCK',
      symbol:intent.symbol,
      reasons:Array.isArray(result?.reasons)?result.reasons:[]
    });

    const executionLifecycle=result?.orderPlaced === true
      ? upsertLeaderLifecycle(candidate,advisory,'ACTIVE','LIVE_ORDER_PLACED')
      : (fastScalp ? qualifiedLifecycle : upsertLeaderLifecycle(candidate,advisory,'ENTERABLE','LIVE_EXECUTION_NO_ORDER:'+String(result?.execution || '')));
    if(result?.orderPlaced===true&&executionLifecycle){
      executionLifecycle.entryPrice=intent.entryPrice;
      executionLifecycle.quantity=intent.quantity;
      executionLifecycle.stopPrice=intent.stopPrice;
      // CLAUDE_R2543_IMMUTABLE_ENTRY: ilk miktar/giriş/stop ve planlanan risk bir daha ASLA
      // kalan miktarla (remainingQty) ezilmez. Kapanış muhasebesi ve exit JEV bunları kullanır.
      if(finite(executionLifecycle.initialQuantity)===null)executionLifecycle.initialQuantity=finite(intent.quantity);
      if(finite(executionLifecycle.initialEntryPrice)===null)executionLifecycle.initialEntryPrice=finite(intent.entryPrice);
      if(finite(executionLifecycle.initialStopPrice)===null)executionLifecycle.initialStopPrice=finite(intent.stopPrice);
      if(finite(executionLifecycle.originalStopPrice)===null)executionLifecycle.originalStopPrice=finite(intent.stopPrice);
      if(finite(executionLifecycle.initialInvalidationPrice)===null)executionLifecycle.initialInvalidationPrice=finite(advisory?.plan?.invalidationPrice);
      if(finite(executionLifecycle.initialNotional)===null&&finite(intent.entryPrice)!==null&&finite(intent.quantity)!==null)
        executionLifecycle.initialNotional=Math.abs(finite(intent.entryPrice)*finite(intent.quantity));
      if(finite(executionLifecycle.plannedRiskQuote)===null&&finite(intent.entryPrice)!==null&&finite(intent.stopPrice)!==null&&finite(intent.quantity)!==null)
        executionLifecycle.plannedRiskQuote=Math.abs(finite(intent.entryPrice)-finite(intent.stopPrice))*Math.abs(finite(intent.quantity));
      if(finite(executionLifecycle.stopDistancePct)===null&&finite(intent.entryPrice)&&finite(intent.stopPrice)!==null)
        executionLifecycle.stopDistancePct=Number((Math.abs(finite(intent.entryPrice)-finite(intent.stopPrice))/Math.abs(finite(intent.entryPrice))*100).toFixed(4));
      executionLifecycle.takeProfit1=intent.takeProfit1;
      executionLifecycle.takeProfit2=intent.takeProfit2;
      executionLifecycle.takeProfit3=intent.takeProfit3;
      executionLifecycle.activeAt=clock();
      executionLifecycle.entryOrderAt=entryOrderAt;
      executionLifecycle.eventId=eventId;
      executionLifecycle.entryPlan=JSON.parse(JSON.stringify(advisory?.plan||{}));
      executionLifecycle.entryPlanSource='LIVE_EXECUTION_ENTRY';
      executionLifecycle.closeMissCount=0;
      executionLifecycle.closeDetectedAt=null;
      // CLAUDE_V113_OUTCOME_LEDGER: neden girildi — kapanışta sonuçla birlikte beyne yazılır.
      try{
        const pl=advisory?.plan||{};
        const jd=advisory?.jevDecision||pl.jevDecision||null;
        const fl=pl.claudeFastLane||null;
        executionLifecycle.entryContext={
          why:String(pl.why||'').slice(0,400),waitFor:String(pl.waitFor||'').slice(0,200),setup:pl.setup||null,
          setupFamily:pl.setupFamily||jd?.setupFamily||null,entryTiming:pl.entryTiming||jd?.entryTiming||null,edgeBasis:pl.edgeBasis||jd?.edgeBasis||null,
          contractVersion:pl.contractVersion||null,
          strategyVersion:claudeV112.featureVersion||null,
          releaseContract:'R2542_JEV_TRADER_OFFICE',
          mirrorContract:'R2542_JEV_TRADER_OFFICE_MIRROR',
          lane:(pl.tradeLane&&typeof pl.tradeLane==='object'?pl.tradeLane.name:pl.tradeLane)||pl.lane||null,
          originTF:pl.originTF||null,ownerTF:pl.ownerTF||null,supportTFs:Array.isArray(pl.supportTFs)?pl.supportTFs.slice(0,9):[],
          source:fl?'FAST_LANE':'VISION_9TF',
          momentum:Array.isArray(fl?.momentum?.tags)?fl.momentum.tags.slice(0,8):null,
          extension:fl?.extension||null,riskGeometry:fl?.riskGeometry||null,
          jev:jd?{veto:jd.veto===true,summaryTr:String(jd.summaryTr||'').slice(0,200),probabilities:jd.probabilities||null,edge:jd.jevEdge||null,edgeGate:advisory?.jevEdgeGate||null}:null,
          riskPctOfEquity:finite(result?.sizing?.riskPctOfEquity),
          marketSignature:marketSignatureFromAdvisory(advisory),
          // CLAUDE_R2544_16_TRADE_LESSONS: işlem hangi dikkat katmanından geldi (ilk 10 adayı / 4–10 / 11–24 / erken ilgi /
          // patlamaya yakın / ilk 3). Kapanışta ders kartı ve katman istatistiği buna göre öğrenilir.
          attention:tradeLessonsLib.attentionFromCandidate(candidate),
          // R2544.19: entry-time numeric truth is frozen once. Later chart changes never rewrite this case.
          entryCase:caseMemoryLib.buildEntryCase({
            unified:advisory?.unifiedContext,candidate,plan:pl,jevDecision:jd,sizing:result?.sizing,
            entryPrice:intent.entryPrice,stopPrice:intent.stopPrice,takeProfit1:intent.takeProfit1,now:entryOrderAt
          })
        };
      }catch{}
      leaderAnalysisState.bySymbol[String(candidate.symbol||'').toUpperCase()]=executionLifecycle;
      writeLeaderAnalysisState();
      // CLAUDE_R2544_POSITION_GUARD: runner modu OFF olsa bile açık pozisyon guard takibine kaydedilir.
      if(result?.stopProtected===true&&(runnerModeAtEntry!=='OFF'||positionGuard.readConfig(root).mode!=='OFF')){
        try{registerRunner({intent,result,mode:runnerModeAtEntry,lane:advisory?.plan?.lane||null});}catch{}
      }
      try{store.recordLearning?.('POSITION_OPENED',intent.symbol,{side:intent.side,setup:advisory?.plan?.setup,originTF:intent.originTF,ownerTF:advisory?.plan?.ownerTF,decision:'ACTIVE',entryPrice:intent.entryPrice,quantity:intent.quantity});}catch{}
    }
    annotateLeaderDiagnostic(candidate.symbol, result?.orderPlaced === true ? 'ORDER_PLACED' : 'EXECUTION_RESULT', result?.reasons || [], {
      execution:String(result?.execution || ''),
      orderPlaced:result?.orderPlaced === true,
      lifecycle:executionLifecycle
    });

    try {
      store.journal('LEADER_AUTO_ATTEMPT', intent.symbol, {
        eventId,
        lineageId,
        candidate,
        plan:advisory.plan,
        intent:{
          symbol:intent.symbol,
          side:intent.side,
          originTF:intent.originTF,
          entryPrice:intent.entryPrice,
          stopPrice:intent.stopPrice,
          takeProfit1:intent.takeProfit1,
          takeProfit2:intent.takeProfit2,
          takeProfit3:intent.takeProfit3,
          managementStyle:intent.managementStyle||null,targetProfile:intent.targetProfile||null,partialProfile:intent.partialProfile||null,partialFractions:intent.partialFractions||null,breakevenRule:intent.breakevenRule||null,trailRule:intent.trailRule||null,
          quantity:intent.quantity,
          riskQuote:intent.riskQuote,
          notionalQuote:intent.notionalQuote,
          costModel:intent.costModel || null
        },
        commission:commissionMeta,
        result
      });
    } catch {}

    return {
      ...result,
      leaderAuto:true,
      leaderCandidate:candidate,
      leaderPlan:advisory.plan,
      leaderIntent:intent,
      trackedRefresh,
      analysisLifecycle:leaderAnalysisState.bySymbol?.[String(candidate.symbol || '').toUpperCase()] || null
    };
  }

  async function execute(body = {}) {
    // Mobile and Leader AUTO share this gate. Reject concurrent requests rather
    // than queueing stale market intents behind a potentially slow Vision call.
    if (executionBusy || leaderFlowBusy) return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LIVE_BLOCKED', reasons:['LIVE_EXECUTOR_BUSY'] };
    executionBusy = true;
    const generation = armGeneration;
    try { return await executeExclusive(body, generation); }
    finally { executionBusy = false; }
  }

  async function executeExclusive(body = {}, generation, internal = {}) {
    if (generation !== armGeneration) {
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LIVE_BLOCKED', reasons:['LIVE_ARM_GENERATION_CHANGED'] };
    }
    const policy = readPolicy(root);
    const creds = currentCredentials();
    if (!armedNow()) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['LIVE_NOT_ARMED'] };
    if (!policy.ok) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:policy.reasons || ['LIVE_POLICY_REQUIRED'] };
    if (!credentialsReady(creds)) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['BINANCE_CREDENTIALS_REQUIRED'] };

    const eventId = text(body?.eventId) || '';
    const order = body?.order || {};
    const lineageId = text(order?.lineageId) || '';
    if (!ID_RE.test(eventId) || !ID_RE.test(lineageId)) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['EVENT_OR_LINEAGE_INVALID'] };

    const settings = requestedExecutionSettings(body, policy);
    if (!settings.ok) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:settings.reasons };
    const normalSize=normalSizingGuard(settings,internal.normalSizingRevision);
    if(!normalSize.ok)return {ok:false,orderPlaced:false,liveAllowed:false,execution:'LIVE_BLOCKED',reasons:normalSize.reasons};

    let accountRisk;
    if(settings?.dynamic===true)await testTopUp(settings.marginQuote,'NORMAL'); // panel margin = fixed; PC default sizing follows the account
    try { accountRisk = await accountRiskFor(order, policy, creds); }
    catch (e) {
      return {
        ok:false,
        orderPlaced:false,
        liveAllowed:false,
        execution:'LIVE_PREFLIGHT_BLOCKED',
        exchangeError:e?.body || null,
        reasons:[String(e.message || 'BINANCE_ACCOUNT_PREFLIGHT_FAILED').slice(0,160)]
      };
    }

    const sizingGuard = applyDynamicSizingGuards(accountRisk, settings, policy);
    if (!sizingGuard.ok) {
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_PREFLIGHT_BLOCKED', reasons:sizingGuard.reasons };
    }
    accountRisk = sizingGuard.accountRisk;

    let lease;
    try { lease = store.lease('acquire', LIVE_RESOURCE, LIVE_OWNER, leaseToken, 120000); }
    catch { return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['LIVE_EXECUTOR_LEASE_FAILED'] }; }
    if (!lease?.acquired) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['LIVE_EXECUTOR_LEASE_UNAVAILABLE'] };

    const approved=body?.approvedAnalysis && typeof body.approvedAnalysis==='object' ? body.approvedAnalysis : null;
    let scan=null;
    let freshSelection=null;
    if (approved?.finalAuthority!==true) {
      try { scan = await scanner.scan(); }
      catch { return { ok:false, orderPlaced:false, liveAllowed:false, retryable:true, execution:'LIVE_BLOCKED', reasons:['SCANNER_UNAVAILABLE'] }; }
      if (typeof pipeline.resolveExecutionCandidate === 'function') {
        freshSelection = pipeline.resolveExecutionCandidate(scan, order);
        if (!freshSelection?.candidate) {
          return {
            ok:false,
            orderPlaced:false,
            liveAllowed:false,
            execution:'LIVE_PREFLIGHT_BLOCKED',
            retryable:true,
            requestedSymbol:freshSelection?.requestedSymbol || String(order?.symbol || '').toUpperCase(),
            reasons:[freshSelection?.reason || 'REQUESTED_SYMBOL_NOT_EXECUTION_ELIGIBLE']
          };
        }
        const currentSide=String(freshSelection.candidate?.side || '').toUpperCase();
        const requestedSide=String(order?.side || '').toUpperCase();
        if (currentSide && requestedSide && currentSide!==requestedSide) {
          return {
            ok:false,
            orderPlaced:false,
            liveAllowed:false,
            execution:'LIVE_PREFLIGHT_BLOCKED',
            retryable:true,
            requestedSymbol:freshSelection?.requestedSymbol || String(order?.symbol || '').toUpperCase(),
            reasons:['REQUESTED_SIDE_NO_LONGER_EXECUTION_ELIGIBLE']
          };
        }
      }
    }

    let claim;
    try { claim = store.claim(eventId, LIVE_OWNER, LIVE_RESOURCE, leaseToken, lineageId); }
    catch { return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', reasons:['EXECUTION_CLAIM_FAILED'] }; }
    if (!claim?.claimed) return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', claim, reasons:[claim?.reason || 'EXECUTION_CLAIM_REJECTED'] };

    const releaseClaim = () => {
      try { return store.releaseClaim?.(eventId, LIVE_OWNER, LIVE_RESOURCE, leaseToken, lineageId) || { released:false, reason:'RELEASE_UNAVAILABLE' }; }
      catch { return { released:false, reason:'RELEASE_FAILED' }; }
    };

    const stopRisk = {
      entryPrice:order?.entryPrice,
      stopPrice:order?.stopPrice,
      structuralInvalidationPrice:body?.structuralInvalidationPrice,
      bufferQuote:body?.bufferQuote,
      initialStopPrice:body?.initialStopPrice
    };
    const killSwitch = { control:{ available:true, tripped:!armedNow(), dryRunEnabled:true } };

    let planResult;
    if (approved) {
      const approvedAt=finite(approved.approvedAt);
      const approvalAgeMs=approvedAt===null ? null : Math.max(0,clock()-approvedAt);
      const approvedPlan=approved.plan || null;
      const approvedUnified=approved.unifiedContext || null;
      const approvedSymbol=String(approved.symbol || '').toUpperCase();
      const approvedSide=String(approved.side || '').toUpperCase();
      const orderSymbol=String(order?.symbol || '').toUpperCase();
      const orderSide=String(order?.side || '').toUpperCase();
      const reuseReasons=[];
      if (approved.source!=='LEADER_AUTO_9TF_JEV_APPROVED') reuseReasons.push('LEADER_APPROVAL_SOURCE_INVALID');
      const approvedJev=approved.jevDecision || approvedPlan?.jevDecision || null;
      if (approved?.finalAuthority===true && !(approvedJev?.called===true && approvedJev?.veto!==true)) reuseReasons.push('JEV_FINAL_APPROVAL_INVALID');
      if (approvedAt===null || approvalAgeMs>60000) reuseReasons.push('LEADER_APPROVAL_STALE');
      if (!approvedPlan || approvedPlan.valid!==true || String(approvedPlan.status||'').toUpperCase()!=='QUALIFIED') reuseReasons.push('LEADER_APPROVAL_NOT_QUALIFIED');
      if (!approvedUnified?.dataQuality?.advisoryUsable) reuseReasons.push('LEADER_APPROVAL_CONTEXT_NOT_USABLE');
      if (approvedSymbol!==orderSymbol || approvedSide!==orderSide || String(approvedPlan?.side||'').toUpperCase()!==orderSide) reuseReasons.push('LEADER_APPROVAL_ORDER_MISMATCH');
      if (approved?.finalAuthority!==true && freshSelection?.candidate) {
        const currentSymbol=String(freshSelection.candidate.symbol || '').toUpperCase();
        const currentSide=String(freshSelection.candidate.side || '').toUpperCase();
        if (currentSymbol!==orderSymbol || currentSide!==orderSide) reuseReasons.push('LEADER_APPROVAL_FRESH_SCAN_MISMATCH');
      }
      if (reuseReasons.length) {
        const claimRelease=releaseClaim();
        return {
          ok:false,
          orderPlaced:false,
          liveAllowed:false,
          retryable:claimRelease?.released===true,
          execution:'LIVE_PREFLIGHT_BLOCKED',
          claim,
          claimRelease,
          reasons:[...new Set(reuseReasons)],
          approvalAgeMs
        };
      }

      const preflight=approved?.finalAuthority===true
        ? jevFinalAuthorityPreflight({plan:approvedPlan,unified:approvedUnified})
        : preflightRiskGate({plan:approvedPlan,unified:approvedUnified});
      const accountCaps=accountRiskCaps(accountRisk || {});
      const structuralStop=structuralStopGate({...(stopRisk || {}),side:approvedPlan.side});
      const killSwitchState=killSwitchGate(killSwitch || {});
      const executionClaimState=executionClaimGate({claim});
      const riskGateBase=combineReadinessRiskGate(preflight,accountCaps,structuralStop,killSwitchState,executionClaimState);
      const riskGate=enforceReadinessLineage(riskGateBase,executionClaimState,order);
      const dryRunExecutor=buildDryRunOrder({
        intent:{...order,mode:'DRY_RUN',live:false,side:approvedPlan.side},
        riskGate
      });
      const executionReadiness=combineReadiness(riskGate,dryRunExecutor);
      if(approved?.finalAuthority===true){
        const hardReasons=[...new Set([...(riskGate?.reasons||[]),...(executionReadiness?.reasons||[])])];
        try{store.journal('JEV_FINAL_AUTHORITY',String(order?.symbol||'').toUpperCase(),{
          stage:executionReadiness?.ok===true?'HARD_SAFETY_READY':'HARD_BLOCK',
          side:String(order?.side||'').toUpperCase(),
          hardSafetyOnly:true,
          softWarnings:Array.isArray(approved?.softWarnings)?approved.softWarnings:[],
          reasons:hardReasons
        });}catch{}
        leaderHealthEvent('JEV_FINAL_AUTHORITY',{
          stage:executionReadiness?.ok===true?'HARD_SAFETY_READY':'HARD_BLOCK',
          symbol:String(order?.symbol||'').toUpperCase(),
          reasons:hardReasons
        });
      }
      planResult={
        ok:true,
        candidateFound:true,
        reusedApprovedLeaderAnalysis:true,
        approvalAgeMs,
        plan:approvedPlan,
        unifiedContext:approvedUnified,
        jevDecision:approved.jevDecision || approvedPlan.jevDecision || null,
        riskGate,
        dryRunExecutor,
        executionReadiness,
        execution:'ADVISORY_ONLY',
        orderPlaced:false
      };
    } else {
      try {
        planResult = await pipeline.run({
          scan,
          store,
          committee,
          accountRisk,
          stopRisk,
          killSwitch,
          executionClaim:claim,
          executionIntent:order
        });
      } catch (e) {
        const claimRelease = releaseClaim();
        return { ok:false, orderPlaced:false, liveAllowed:false, retryable:claimRelease?.released === true, execution:'LIVE_BLOCKED', claim, claimRelease, reasons:[String(e.message || 'PIPELINE_FAILED').slice(0,160)] };
      }
    }

    if (!armedNow() || generation !== armGeneration) {
      const claimRelease = releaseClaim();
      return { ok:false, orderPlaced:false, liveAllowed:false, execution:'LIVE_BLOCKED', claim, claimRelease, plan:planResult?.plan || null, reasons:['LIVE_DISARMED_DURING_PREFLIGHT'] };
    }

    let renewed;
    try { renewed = store.lease('renew', LIVE_RESOURCE, LIVE_OWNER, leaseToken, 120000); }
    catch { renewed = { acquired:false, reason:'LEASE_RENEW_FAILED' }; }
    if (!renewed?.acquired) {
      const claimRelease = releaseClaim();
      return { ok:false, orderPlaced:false, liveAllowed:false, retryable:claimRelease?.released === true, execution:'LIVE_BLOCKED', claim, claimRelease, reasons:['LIVE_EXECUTOR_LEASE_LOST'] };
    }

    const grant = registry.issue({
      executionReadiness:planResult?.executionReadiness,
      apiPolicy:policy.apiPolicy,
      userApproved:true,
      order,
      // Use the controller clock consistently. The registry defaults to Date.now(),
      // but tests and controlled runtimes may inject a clock; mixing the two can
      // make a freshly issued one-shot grant appear to be from the future/expired.
      now:clock()
    });
    if (!grant.ok) {
      const claimRelease = releaseClaim();
      return {
        ok:false,
        orderPlaced:false,
        liveAllowed:false,
        execution:'LIVE_BLOCKED',
        retryable:claimRelease?.released === true,
        claim,
        claimRelease,
        plan:planResult?.plan || null,
        riskGate:planResult?.riskGate || null,
        executionReadiness:planResult?.executionReadiness || null,
        // CLAUDE_R2544_14_ROOT_REASON: kök neden (ör. OPEN_POSITION_CAP_REACHED) önce gelir; Office "son yürütme engeli"
        // 29.09 0GUSDT'de yalnız türev nedenleri (DRY_RUN_*) gösterdiği için asıl sebep (pozisyon sınırı) okunamıyordu.
        reasons:[...new Set([...(Array.isArray(planResult?.riskGate?.reasons)?planResult.riskGate.reasons:[]),...(grant.reasons || ['LIVE_GRANT_REJECTED'])])]
      };
    }

    const currentSize=sizingUnchanged('normal',normalSize.revision);
    if(!currentSize.ok){releaseClaim();return {ok:false,orderPlaced:false,execution:'LIVE_BLOCKED',reasons:currentSize.reasons};}
    const reservation={symbol:String(order.symbol).toUpperCase(),clientOrderId:order.clientOrderId,state:'SUBMITTING',at:clock()};
    pendingOrders.push(reservation); savePending();
    let result;
    try { result = await transport.submit({
      grantId:grant.grant.grantId,
      validateSizing:()=>sizingUnchanged('normal',normalSize.revision),
      order,
      credentials:creds,
      livePolicy:{
        expectedLeverage:settings.leverage,
        requestedMarginQuote:settings.marginQuote,
        maxEntryDeviationPct:policy.maxEntryDeviationPct,
        // CLAUDE_V111_TRAILING_RUNNER: yalnız Leader AUTO girişlerinde; mobil manuel emir TP3'lü kalır.
        // İç argüman: HTTP gövdesinden gelemez (inceleme bulgusu #9).
        runnerMode:body?.approvedAnalysis?.source==='LEADER_AUTO_9TF_JEV_APPROVED'?String(internal?.claudeRunnerMode||'OFF'):'OFF',
        runnerShare:String(internal?.claudeRunnerShare||'ONE_THIRD')
      }
    });

    }catch(error){reservation.state='UNKNOWN';savePending();throw error;}
    const uncertainSubmit = result?.manualReviewRequired === true ||
      result?.execution === 'LIVE_ENTRY_REVIEW_REQUIRED' ||
      result?.execution === 'LIVE_STOP_FAILED_MANUAL_INTERVENTION_REQUIRED';
    if(result?.orderPlaced===true||uncertainSubmit){reservation.state=result?.orderPlaced===true?'SUBMITTED':'UNKNOWN';}
    else pendingOrders=pendingOrders.filter(x=>x!==reservation);
    savePending();
    let claimRelease = null;
    if (result?.orderPlaced !== true && !uncertainSubmit) claimRelease = releaseClaim();

    try {
      store.journal('LIVE_EXECUTION', String(order?.symbol || '').toUpperCase(), {
        eventId,
        lineageId,
        plan:planResult?.plan || null,
        riskGate:planResult?.riskGate || null,
        sizing:sizingGuard.sizing || null,
        result
      });
    } catch {}

    return {
      ...result,
      retryable:claimRelease?.released === true && result?.orderPlaced !== true && !uncertainSubmit,
      claim,
      claimRelease,
      plan:planResult?.plan || null,
      riskGate:planResult?.riskGate || null,
      executionReadiness:planResult?.executionReadiness || null,
      sizing:sizingGuard.sizing || null
    };
  }

  // =====================================================================
  // R2544.29 BURST_SCALP — JEV-preauthorized, PC-only, WebSocket-triggered fast lane.
  // Normal maxOpenPositions is intentionally separate; burstSlots=1 is the independent cap.
  // 2-loss/30m pause remains binding except one VERY-STRICT JEV-preauthorized ignition per pause.
  // =====================================================================
  const BURST_LEVERAGE_CEILING=25;
  // R2544.46: a JEV DO_NOT_ARM for the same symbol and pre-move phase is not re-asked for 5 min (it was re-asked
  // after 2 min: 216 of 924 burst calls on 05.10 repeated a symbol inside 5 min). A changed phase/direction may be
  // re-asked after 30 s; an armed symbol keeps the old 2 min.
  const burstReviewCooldownMs=prior=>prior?.armed===true?120000:300000;
  function burstFloor(v,step){const n=finite(v),s=finite(step);if(n===null||s===null||s<=0)return null;return Number((Math.floor((n/s)+1e-10)*s).toPrecision(15));}
  function burstTickPrice(v,tick,mode='round'){const n=finite(v),t=finite(tick);if(n===null||t===null||t<=0)return null;const q=mode==='down'?Math.floor(n/t+1e-10):mode==='up'?Math.ceil(n/t-1e-10):Math.round(n/t);return Number((q*t).toPrecision(15));}
  function burstCurrentPosition(symbol){const s=String(symbol||'').toUpperCase();return (ledgerState.open||[]).find(x=>String(x?.symbol||'').toUpperCase()===s)||null;}
  function burstCandidatePool(scan){
    const out=[],seen=new Set(),push=(x,side=null,reason=null,preMove=null)=>{const symbol=String(x?.symbol||'').toUpperCase();if(!symbol||seen.has(symbol))return;seen.add(symbol);out.push({...x,symbol,burstSideHint:side,burstReason:reason,burstPreMove:preMove||x?.preMove||null});};
    for(const x of scan?.nearExplosionCandidates||[])push(x,String(x?.preMove?.direction||x?.nearExplosion?.direction||'').toUpperCase()||null,'NEAR_EXPLOSION',x?.preMove||x?.nearExplosion||null);
    for(const x of scan?.nearExplosion||[])push(x,String(x?.direction||'').toUpperCase()||null,'NEAR_EXPLOSION_LIGHT',x?.source?{state:String(x.source).includes('IGNITION')?'IGNITION':'PRE_MOVE',direction:x.direction,priority:x.priority||55,frame:x.frame||'1m',reasons:[x.source]}:null);
    for(const x of scan?.gainerLadder?.approach||[])push(x,'LONG','GAINER_APPROACH',null);
    for(const x of scan?.loserLadder?.approach||[])push(x,'SHORT','LOSER_APPROACH',null);
    for(const x of (scan?.loserLadder?.rows||[]).slice(0,6))push(x,'SHORT','LOSER_TOP',null);
    for(const x of (scan?.gainerLadder?.rows||[]).slice(0,6))push(x,'LONG','GAINER_TOP',null);
    return out.slice(0,24);
  }
  async function burstArmTick(){
    if(burstArmBusy)return {ok:true,skipped:true,reason:'BURST_ARM_BUSY'};burstArmBusy=true;
    const skipped=(reason,ok=true)=>{burstArmReview={at:new Date(clock()).toISOString(),checked:0,results:[],reason};return {ok,skipped:true,reason};};
    try{
      if(yalnizFibo()){for(const symbol of [...burstPreparation.pending.keys()])releaseBurstPreparation(symbol);return skipped('YALNIZ_FIBO_HACIM');} // R2544.374
      if(typeof burstJudge!=='function')return skipped('BURST_JEV_PREAUTH_UNAVAILABLE');
      const la=readLeaderAutoConfig();if(!la.ok||la.config?.enabled!==true){for(const symbol of [...burstPreparation.pending.keys()])releaseBurstPreparation(symbol);return skipped('LEADER_AUTO_DISABLED');}
      // R2544.49: no burst pre-authorization (no JEV credit) while the burst-only loss pause is active.
      {const blp=burstLossPause();if(blp)return skipped(blp.reason);}
      // R2544.51 (user 06.10: apply the recommendation): no burst with real money until it shows an edge after fees;
      // TEST mode keeps it running so JEV-filtered bursts are measured without money. LIVE needs burstLiveEnabled:true.
      if(!burstAllowedNow())return skipped('BURST_LIVE_DISABLED');
      if(!readLanes().burst){for(const symbol of [...burstPreparation.pending.keys()])releaseBurstPreparation(symbol);return skipped('BURST_LANE_NOT_SELECTED');} // R2544.60
      let scan;try{scan=await scanner.scan();}catch{return skipped('SCANNER_UNAVAILABLE',false);}
      const pool=burstCandidatePool(scan);if(!pool.length)return skipped('BURST_NO_CANDIDATES');
      const vacancies=Math.max(0,4-burst.status(lossStreakPause()).armed.length);if(!vacancies)return skipped('BURST_ARM_FULL');
      const chosen=burstPreparation.pick(pool,{armed:[...burst.armed.keys()],blocked:pool.filter(c=>{const p=burstReviewAt.get(c.symbol);if(!p)return false;const age=clock()-p.at;if(age<30000)return true;if(age>=burstReviewCooldownMs(p))return false;const ph=c.burstPreMove||c.preMove;return !ph||`${String(ph.state||'').toUpperCase()}:${String(ph.direction||'').toUpperCase()}`===p.phaseKey;}).map(c=>c.symbol),slots:vacancies});
      const results=[];
      for(const c of chosen){
        // Keep at most two persistent preparation feeds; grant no authority
        // until actual readiness is measured. Position feeds retain priority.
        candidateStream.ensureSymbol?.(c.symbol);
        const leased=candidateStream.ensureLocalL2?.(c.symbol,{priority:'BURST',leaseMs:120000});
        if(leased===null){const reason='BURST_L2_CAPACITY_WAIT';results.push({symbol:c.symbol,armed:false,reason});traceBurst('BURST_PREPARATION',c.symbol,{reason});continue;}
        const prior=burstReviewAt.get(c.symbol);
        const phase=c.burstPreMove||c.preMove;
        const phaseKey=phase?`${String(phase.state||'').toUpperCase()}:${String(phase.direction||'').toUpperCase()}`:null;
        if(prior&&clock()-prior.at<burstReviewCooldownMs(prior)&&(clock()-prior.at<30000||!phaseKey||phaseKey===prior.phaseKey)){results.push({symbol:c.symbol,armed:false,reason:'JEV_PREAUTH_RECHECK_COOLDOWN',nextReviewAt:prior.at+burstReviewCooldownMs(prior)});continue;}
        let pm=c.burstPreMove||c.preMove||null;
        if(!pm&&market&&typeof market.preMoveProbe==='function'){
          // Only a few JEV burst candidates use this closed-candle probe; normal 1s watcher remains pure WebSocket.
          try{const pr=await Promise.race([market.preMoveProbe(c.symbol),new Promise(r=>setTimeout(()=>r(null),3500))]);pm=pr?.combined||null;}catch{}
        }
        if(!pm||!['PRE_MOVE','IGNITION'].includes(String(pm.state||'').toUpperCase())){results.push({symbol:c.symbol,armed:false,reason:'NO_PREMOVE'});releaseBurstPreparation(c.symbol);continue;}
        const readiness=burstPreparationReadiness(candidateStream.snapshot(c.symbol,clock()));
        if(!readiness.ready){const reason=readiness.reasons[0];results.push({symbol:c.symbol,armed:false,reason,readiness});traceBurst('BURST_PREPARATION',c.symbol,{reason,...readiness});continue;}
        const pos=burstCurrentPosition(c.symbol);
        let chartContext=market?.cachedChartContext?.(c.symbol,clock())||{available:false,reason:'CHART_CACHE_MISSING'};
        if(chartContext.available!==true){
          let warm;try{warm=await market?.warmChartContext?.(c.symbol);}catch{warm=null;}
          chartContext=market?.cachedChartContext?.(c.symbol,clock())||chartContext;
          if(chartContext.available!==true){results.push({symbol:c.symbol,armed:false,reason:chartContext.reason||'CHART_CACHE_MISSING',chartAgeMs:chartContext.ageMs??null,warmReason:warm?.reason||null});continue;}
        }
        const stream=candidateStream.snapshot(c.symbol,clock());
        const requestReadiness=burstPreparationReadiness(stream);
        if(!requestReadiness.ready){results.push({symbol:c.symbol,armed:false,reason:requestReadiness.reasons[0],readiness:requestReadiness});traceBurst('BURST_PREPARATION',c.symbol,{reason:requestReadiness.reasons[0],...requestReadiness});continue;}
        const requestedAt=clock();
        const reviewRow={at:clock(),phaseKey:`${String(pm.state||'').toUpperCase()}:${String(pm.direction||'').toUpperCase()}`,armed:false};
        burstReviewAt.set(c.symbol,reviewRow);
        if(burstReviewAt.size>200){for(const [symbol,review] of burstReviewAt)if(clock()-review.at>=burstReviewCooldownMs(review))burstReviewAt.delete(symbol);}
        let j;try{j=await burstJudge({candidate:c,preMove:pm,stream,chartContext,position:pos,pause:lossStreakPause(),learning:store.learningContext?.({symbol:c.symbol})});}catch(e){j={ok:false,decision:'DO_NOT_ARM',reason:String(e?.message||e)}}
        const reviewEvidence={decision:j?.decision||'DO_NOT_ARM',decisionOwner:j?.decisionOwner||'JEV',decisionRoute:j?.decisionRoute||null,called:j?.called===true,ok:j?.ok===true,reason:j?.reason||'JEV_REASON_NOT_PROVIDED',dataGap:j?.dataGap||'NOT_REPORTED',side:j?.side||null,preMove:{state:pm.state,direction:pm.direction},streamAvailable:stream?.available===true,streamAgeMs:stream?.ageMs??null,l2Ready:stream?.localL2?.available===true,l2Confidence:stream?.localL2?.confidence??null,chartAsOf:chartContext.asOf,chartAgeMs:chartContext.ageMs,requestSize:j?.requestSize||null,requestReadiness,responseReadiness:burstPreparationReadiness(candidateStream.snapshot(c.symbol,clock())),durationMs:clock()-requestedAt};
        try{store.journal('BURST_PREAUTH_REVIEW',c.symbol,reviewEvidence);store.recordLearning?.('BURST_PREAUTH_REVIEW',c.symbol,{...reviewEvidence,authority:'SOFT_CONTEXT_ONLY',measurement:'DECISION_TRACE_NOT_TRADE_OUTCOME'});}catch{}
        if(j?.ok&&['LONG','SHORT'].includes(j.side)){
          // Existing opposite position is never hedged by burst v1.
          if(pos&&String(pos.side||'').toUpperCase()!==j.side){results.push({symbol:c.symbol,armed:false,reason:'OPPOSITE_CORE_POSITION'});releaseBurstPreparation(c.symbol);continue;}
          const a=burst.arm({symbol:c.symbol,side:j.side,ttlMs:j.ttlMs,triggerThreshold:j.triggerThreshold,leverageMode:j.leverageMode,pauseExceptionAllowed:j.pauseExceptionAllowed,preMove:pm,jevReason:`${c.burstReason||''}|${j.mode||''}`});
          reviewRow.armed=a.ok===true;
          try{store.journal('BURST_ARM',c.symbol,{candidate:{reason:c.burstReason||null,sideHint:c.burstSideHint||null},preMove:pm,jev:j,authorization:a.authorization||null});}catch{}
          results.push({symbol:c.symbol,armed:a.ok===true,side:j.side,decision:j.decision,jevCalled:j.called===true,authorizationId:a.authorization?.authorizationId||null,reason:a.ok?null:a.reason});
        } else results.push({symbol:c.symbol,armed:false,jevCalled:j?.called===true,decision:j?.decision||null,reason:j?.reason||j?.decision||'JEV_DO_NOT_ARM'});
        releaseBurstPreparation(c.symbol);
      }
      burstArmReview={at:new Date(clock()).toISOString(),checked:chosen.length,results,reason:results.some(x=>x.armed)?'JEV_PREAUTHORIZED':'NO_AUTHORIZATION'};
      return {ok:true,checked:chosen.length,results};
    }finally{burstArmBusy=false;}
  }
  async function burstLeverageAndSizing(symbol,side,mode,price,stopPct,flat,currentPosition=null){
    const sizeAtStart=userSizingStatus().burst;
    const creds=currentCredentials(),policy=readPolicy(root),la=readLeaderAutoConfig();
    if(!credentialsReady(creds)||!policy.ok||!la.ok)return {ok:false,reason:'BURST_CONFIG_OR_CREDENTIALS_UNAVAILABLE'};
    await testTopUp(la.config.burstMarginQuote,'BURST');
    const acct=await accountSummary({maxAgeMs:3000});if(!acct?.ok||!(finite(acct.availableBalance)>0))return {...userSizing.balanceRequirement(la.config.burstMarginQuote,finite(acct.availableBalance)),ok:false,reason:'BURST_ACCOUNT_UNAVAILABLE'};
    // R2544.172: fixed user collateral is independent of account balance and the normal lane.
    const margin=la.config.burstMarginQuote,check=userSizing.balanceRequirement(margin,finite(acct.availableBalance));
    if(!check.ok)return {ok:false,...check,reason:'BURST_MARGIN_ABOVE_FREE_BALANCE'};
    const rule={ok:true,marginQuote:margin,rule:'USER_BURST_MARGIN'},burstMargin=margin,freeFraction=null;
    // R2544.46 (user rule 05.10.2026): burst leverage never above 25x (fees scale with notional); a lower user cap wins.
    const userCap=Math.max(1,Math.min(BURST_LEVERAGE_CEILING,Math.floor(finite(la.config.burstMaxLeverage)??BURST_LEVERAGE_CEILING)));
    let exchangeMax=null,brackets=[];
    try{const b=await transport._fetchJson('GET','/fapi/v1/leverageBracket',{params:{symbol},credentials:creds,signed:true});const row=Array.isArray(b)?b.find(x=>String(x?.symbol||'').toUpperCase()===symbol):b;brackets=Array.isArray(row?.brackets)?row.brackets:[];exchangeMax=Math.max(0,...brackets.map(x=>Number(x?.initialLeverage)||0));}catch{return {ok:false,reason:'BURST_LEVERAGE_BRACKET_UNAVAILABLE'};}
    if(!(exchangeMax>=1))return {ok:false,reason:'BURST_EXCHANGE_MAX_LEVERAGE_INVALID'};
    const stopDec=stopPct/100,safeMax=Math.max(1,Math.floor(1/Math.max(0.008,2*stopDec+0.005)));
    const sameSymbolCore=!!currentPosition;
    let leverage,changeLeverage=true;
    if(sameSymbolCore){
      // Binance leverage is symbol-wide in one-way mode. Never raise/lower the core trade's leverage just for a synthetic addon.
      const coreLev=Math.floor(finite(currentPosition?.leverage)??finite(la.config.leverage)??1);
      if(!(coreLev>=1))return {ok:false,reason:'BURST_CORE_LEVERAGE_UNKNOWN'};
      if(coreLev>safeMax)return {ok:false,reason:'BURST_CORE_LEVERAGE_EXCEEDS_SAFE_MAX',coreLeverage:coreLev,safeMaxLeverage:safeMax};
      if(coreLev>userCap)return {ok:false,reason:'BURST_CORE_LEVERAGE_EXCEEDS_USER_CAP',coreLeverage:coreLev,userBurstMaxLeverage:userCap};
      leverage=Math.min(exchangeMax,coreLev);changeLeverage=false;
    }else{
      leverage=exchangeMax; // user mandate: maximum safe, subject to caps below
      leverage=Math.max(1,Math.min(125,userCap,exchangeMax,safeMax,leverage));
      // Reconcile with notional bracket at chosen size.
      for(let i=0;i<2;i++){const notional=margin*leverage;const br=brackets.find(x=>notional>=(finite(x?.notionalFloor)||0)&&(finite(x?.notionalCap)===null||notional<=finite(x.notionalCap)))||brackets.at(-1);const cap=Number(br?.initialLeverage)||exchangeMax;leverage=Math.max(1,Math.min(leverage,cap,safeMax,userCap));}
    }
    return {ok:true,marginQuote:margin,leverage,exchangeMaxLeverage:exchangeMax,userBurstMaxLeverage:userCap,safeMaxLeverage:safeMax,availableBalance:acct.availableBalance,freeMarginFraction:freeFraction,burstMarginQuote:burstMargin,marginRule:rule.rule,sizingRevision:sizeAtStart.revision,changeLeverage,sameSymbolCore};
  }
  async function burstReduceExact(active,reason){
    const creds=currentCredentials();if(!credentialsReady(creds))return {ok:false,reason:'BINANCE_CREDENTIALS_REQUIRED'};
    try{return await createBurstReduction({transport,persist:a=>{try{store.journal('BURST_EXIT_STATE',a.symbol,{burstId:a.burstId,quantity:a.quantity,exitPending:a.exitPending,stopAlgoId:a.stopAlgoId});}catch{}}}).reduce(active,reason,creds);}catch(e){return {ok:false,reason:String(e?.message||'BURST_REDUCE_FAILED').slice(0,140)};}
  }
  async function burstOpen(auth,ev,plan=null){
    if(!armedNow())return {ok:false,reason:'LIVE_NOT_ARMED'};
    if(readLeaderAutoConfig().config?.enabled!==true)return {ok:false,reason:'LEADER_AUTO_DISABLED'};
    if(!readLanes().burst)return {ok:false,reason:'BURST_LANE_NOT_SELECTED'}; // R2544.60
    const creds=currentCredentials(),symbol=auth.symbol,side=auth.side,snap=(market?.marketStream||marketStream).snapshot(symbol,clock());
    const price=finite(side==='LONG'?snap?.ask:snap?.bid)??finite((finite(snap?.ask)+finite(snap?.bid))/2);if(!(price>0))return {ok:false,reason:'BURST_PRICE_UNAVAILABLE'};
    const current=burstCurrentPosition(symbol),sameAddon=!!current;
    // Binance merges same-side lots; a separate burst stop/exit cannot prove
    // it will leave the core lot intact during partial fills or unknown ACKs.
    if(sameAddon)return {ok:false,reason:'BURST_SHARED_POSITION_NOT_ISOLATABLE'};
    if(current&&String(current.side||'').toUpperCase()!==side)return {ok:false,reason:'BURST_OPPOSITE_POSITION_BLOCKED'};
    // R2544.49: a pullback plan carries its structural stop (beyond the pullback extreme); it must still be on the
    // right side and within 0.60% at order time, otherwise no trade. Without a plan the R2544.29 fixed stop is kept.
    let stopPct,stopRaw;
    if(plan&&finite(plan.stopPrice)>0){
      const sp=finite(plan.stopPrice),d=Math.abs(price-sp)/price*100,wrongSide=side==='LONG'?sp>=price:sp<=price;
      if(wrongSide||d>0.60)return {ok:false,reason:'BURST_STRUCTURAL_STOP_INVALID_AT_ORDER',stopDistancePct:Number(d.toFixed(4))};
      const minStop=PULLBACK_RULES.minStopPct;stopPct=Math.max(minStop,d);stopRaw=d>=minStop?sp:(side==='LONG'?price*(1-minStop/100):price*(1+minStop/100));
    }else{stopPct=Math.max(0.32,Math.min(0.75,0.38+Math.max(0,finite(snap?.spreadBps)||0)*0.006));stopRaw=side==='LONG'?price*(1-stopPct/100):price*(1+stopPct/100);}
    const hasAnyOpen=Array.isArray(ledgerState.open)&&ledgerState.open.length>0;
    const sz=await burstLeverageAndSizing(symbol,side,auth.leverageMode,price,stopPct,!hasAnyOpen,current);if(!sz.ok)return sz;
    await transport._syncServerTime();
    const info=await transport._fetchJson('GET','/fapi/v1/exchangeInfo');const si=Array.isArray(info?.symbols)?info.symbols.find(x=>x?.symbol===symbol):null;if(!si)return {ok:false,reason:'BURST_SYMBOL_INFO_MISSING'};
    const f=exchangeFiltersFor(si);if(!(f.lotStep>0&&f.tickSize>0))return {ok:false,reason:'BURST_FILTERS_MISSING'};
    const quantity=burstFloor(sz.marginQuote*sz.leverage/price,f.lotStep);if(!(quantity>0)||quantity<(f.minQty||0)||quantity>f.maxQty)return {ok:false,reason:'BURST_QUANTITY_INVALID'};
    if(f.minNotional&&quantity*price<f.minNotional)return {ok:false,reason:'BURST_MIN_NOTIONAL_NOT_MET'};
    const stopPrice=burstTickPrice(stopRaw,f.tickSize,side==='LONG'?'down':'up');
    const mode=await transport._fetchJson('GET','/fapi/v1/positionSide/dual',{credentials:creds,signed:true});const hedge=mode?.dualSidePosition===true;const positionSide=hedge?side:'BOTH';
    // One-way mode: same-side addon is permitted; opposite is blocked above. Hedge mode must match side.
    if(!armedNow()||readLeaderAutoConfig().config?.enabled!==true)return {ok:false,reason:'BURST_ENTRY_PERMISSION_REVOKED'};
    if(sz.changeLeverage!==false){const levAck=await transport._fetchJson('POST','/fapi/v1/leverage',{credentials:creds,signed:true,params:{symbol,leverage:String(sz.leverage)}});if(finite(levAck?.leverage)!==null&&finite(levAck.leverage)!==sz.leverage)return {ok:false,reason:'BURST_LEVERAGE_REJECTED'};}
    const burstId='burst_'+crypto.randomBytes(8).toString('hex'),clientId=('BE'+burstId.replace('_','')).slice(0,36);
    if(!armedNow()||readLeaderAutoConfig().config?.enabled!==true)return {ok:false,reason:'BURST_ENTRY_PERMISSION_REVOKED'};
    let entry;try{entry=await transport._fetchJson('POST','/fapi/v1/order',{credentials:creds,signed:true,validateSizing:()=>sizingUnchanged('burst',sz.sizingRevision),params:{symbol,side:side==='LONG'?'BUY':'SELL',positionSide,type:'MARKET',quantity:String(quantity),newClientOrderId:clientId,newOrderRespType:'RESULT'}});}catch(e){return {ok:false,reason:String(e?.message||'BURST_ENTRY_FAILED'),exchangeError:e?.body||null};}
    // R2544.47: an ACK avgPrice of 0 is "not reported", never a 0 entry price (progressR/stop math would break).
    const executed=finite(entry?.executedQty),ackPriced=finite(entry?.avgPrice)>0;let entryPrice=finite(entry?.avgPrice)>0?finite(entry.avgPrice):price;if(!(executed>0))return {ok:false,reason:'BURST_FILL_UNCLEAR',manualReviewRequired:true,orderId:entry?.orderId??null};
    // Quantity-specific protective stop so a synthetic addon can never close the core position.
    const stop=await transport.placeRunnerStop({symbol,side,hedgeMode:hedge,quantity:executed,triggerPrice:stopPrice,clientAlgoId:('BS'+burstId.replace('_','')).slice(0,36),credentials:creds});
    if(!stop.ok){const emergency=await burstReduceExact({symbol,side,quantity:executed,burstId,syntheticAddon:sameAddon,coreQtyBefore:finite(current?.quantity)||0,stopPrice},'BURST_STOP_PROTECTION_FAILED');return {ok:false,orderPlaced:true,emergencyClose:emergency,reason:'BURST_STOP_PROTECTION_FAILED'};}
    // R2544.48: stop first, then measure an ACK without avgPrice from the order itself (weight 1). GRIFFAIN 05.10
    // 21:34 recorded 0.01964 (decision ask) while the exchange entry was 0.019654.
    let entryPriceSource=ackPriced?'ACK':'DECISION_PRICE';
    if(!ackPriced){try{const q=await transport._fetchJson('GET','/fapi/v1/order',{params:{symbol,origClientOrderId:clientId},credentials:creds,signed:true});if(finite(q?.avgPrice)>0){entryPrice=finite(q.avgPrice);entryPriceSource='ORDER_QUERY';}}catch{}}
    const started=burst.start({burstId,authorizationId:auth.authorizationId,symbol,side,quantity:executed,entryPrice,stopPrice,leverage:sz.leverage,marginQuote:sz.marginQuote,syntheticAddon:sameAddon,pauseExceptionUsed:false});
    if(started.ok){started.active.requestedMarginQuote=sz.marginQuote;started.active.plannedMarginQuote=quantity*price/sz.leverage;started.active.filledMarginQuote=entryPriceSource==='DECISION_PRICE'?null:executed*entryPrice/sz.leverage;started.active.stopAlgoId=stop.algoId;started.active.coreQtyBefore=finite(current?.quantity)||0;started.active.exchangeMaxLeverage=sz.exchangeMaxLeverage;started.active.triggerScore=ev.score;started.active.entryPriceSource=entryPriceSource;started.active.jevReason=auth.jevReason||null;started.active.entryClientOrderId=clientId;}
    try{store.journal('BURST_ENTRY',symbol,{burstId,authorizationId:auth.authorizationId,side,entryModel:plan?'PULLBACK_RESUME':'IMPULSE_TIP',plan:plan||null,syntheticAddon:sameAddon,coreQtyBefore:finite(current?.quantity)||0,marginQuote:sz.marginQuote,requestedMarginQuote:sz.marginQuote,plannedMarginQuote:quantity*price/sz.leverage,filledMarginQuote:entryPriceSource==='DECISION_PRICE'?null:executed*entryPrice/sz.leverage,leverage:sz.leverage,exchangeMaxLeverage:sz.exchangeMaxLeverage,safeMaxLeverage:sz.safeMaxLeverage,entryPrice,quantity:executed,stopPrice,profitAuthority:'JEV_NO_FIXED_TARGET',trigger:ev});store.recordLearning?.('BURST_OPENED',symbol,{burstId,side,entryPrice,quantity:executed,leverage:sz.leverage,triggerScore:ev.score,syntheticAddon:sameAddon});}catch{}
    return {ok:true,orderPlaced:true,active:started.active,sizing:sz};
  }
  async function burstScalpTick(){
    if(yalnizFibo()&&!burst.active.size&&!burst.armed.size)return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'}; // R2544.374
    if(burstTickBusy)return {ok:true,skipped:true,reason:'BURST_TICK_BUSY'};burstTickBusy=true;
    try{
      // Manage active burst first. Watcher exits are confirmed, quantity-bounded reductions of standalone burst positions.
      const protectedSymbols=[...(ledgerState.open||[]).map(x=>x.symbol),...[...burst.active.values()].map(x=>x.symbol),...Object.values(top3State.active||{}).map(x=>x.symbol)];
      candidateStream.protectedSymbols=new Set(protectedSymbols);
      candidateStream.localL2?.setPositionSymbols?.(protectedSymbols);
      for(const a of [...burst.active.values()]){
        const checked=burst.evaluateActive(a.burstId);if(!checked.ok)continue;
        if(a.exitRequestedReason){checked.exit.exit=true;checked.exit.reason=a.exitRequestedReason;}
        // Profit decisions belong to JEV; the 1s stop/time watcher does not wait on HTTP.
        const fresh=checked.snapshot?.available===true&&Number(checked.snapshot.ageMs)<=2500;
        if(a.jevExitDecision?.action==='EXIT_NOW'&&clock()-a.jevExitDecision.at<=5000&&fresh){checked.exit.exit=true;checked.exit.reason='JEV_BURST_EXIT';}
        if(!checked.exit.exit&&fresh&&armedNow()&&typeof burstExitJudge==='function'&&!a.jevReviewBusy&&clock()-Number(a.jevReviewAt||0)>=5000){
          a.jevReviewBusy=true;a.jevReviewAt=clock();const requestedAt=a.jevReviewAt;
          Promise.resolve().then(()=>burstExitJudge({active:{...a},stream:checked.snapshot,progress:checked.exit,chartContext:market?.cachedChartContext?.(a.symbol,clock()),learning:store.learningContext?.({symbol:a.symbol})})).then(j=>{
            if(!burst.active.has(a.burstId))return;
            a.jevExitDecision={at:requestedAt,receivedAt:clock(),action:j?.ok&&['HOLD','EXIT_NOW'].includes(j.action)?j.action:'REVIEW_UNAVAILABLE',called:j?.called===true,reason:j?.reason||null};
            try{store.journal('BURST_POSITION_REVIEW',a.symbol,{burstId:a.burstId,...a.jevExitDecision,progressR:checked.exit.progressR});store.recordLearning?.('BURST_REVIEW',a.symbol,{burstId:a.burstId,side:a.side,...a.jevExitDecision});}catch{}
          }).catch(()=>{a.jevExitDecision={at:requestedAt,receivedAt:clock(),action:'REVIEW_UNAVAILABLE',called:false,reason:'JEV_BURST_REVIEW_FAILED'};}).finally(()=>{a.jevReviewBusy=false;});
        }
        // Ledger reconciliation for protective-stop fills (no 1s signed REST polling).
        const led=burstCurrentPosition(a.symbol),ledgerFresh=ledgerState.ok&&ledgerState.at&&Date.parse(ledgerState.at)>=Number(a.openedAt)&&clock()-Date.parse(ledgerState.at)<=90000;
        const addonGone=ledgerFresh&&a.syntheticAddon&&led&&finite(led.quantity)!==null&&finite(led.quantity)<=Math.max(0,(finite(a.coreQtyBefore)||0)+(finite(a.quantity)||0)*0.10);
        const flatGone=ledgerFresh&&!a.syntheticAddon&&!led;
        if(addonGone||flatGone){const closed=burst.finish(a.burstId,{exitReason:'EXCHANGE_INVENTORY_EXIT_DETECTED',exitPrice:finite(checked.snapshot?.bid)??finite(checked.snapshot?.ask),mfeR:checked.exit.mfeR,maeR:checked.exit.maeR});queueBurstClose(closed);try{store.journal('BURST_CLOSED',a.symbol,closed);store.recordLearning?.('BURST_CLOSED',a.symbol,{...closed,captureEfficiency:null,authority:'UNCONFIRMED_FINAL_EXIT'});}catch{};continue;}
        if(checked.exit.exit){const r=await burstReduceExact(a,checked.exit.reason);if(r.ok){if(a.stopAlgoId)try{await transport.cancelAlgoOrder({algoId:a.stopAlgoId,credentials:currentCredentials()});}catch{}const exitPrice=finite(r.avgPrice)>0?finite(r.avgPrice):null,oneR=Math.abs((finite(a.entryPrice)||0)-(finite(a.stopPrice)||0)),gross=oneR>0&&exitPrice!==null?(exitPrice-a.entryPrice)*(a.side==='LONG'?1:-1)*(a.initialQuantity||a.quantity):null,realizedR=oneR>0&&gross!==null?gross/(oneR*(a.initialQuantity||a.quantity)):null,capture=checked.exit.mfeR>0&&realizedR!==null?Math.max(-2,Math.min(2,realizedR/checked.exit.mfeR)):null;const closed=burst.finish(a.burstId,{exitReason:checked.exit.reason,exitPrice,mfeR:checked.exit.mfeR,maeR:checked.exit.maeR,realizedR,captureEfficiency:capture});queueBurstClose(closed);try{store.journal('BURST_CLOSED',a.symbol,closed);store.recordLearning?.('BURST_CLOSED',a.symbol,{...closed,authority:checked.exit.reason==='JEV_BURST_EXIT'?'JEV':'BURST_SAFETY_WATCHER'});}catch{}}}
      }
      const la=readLeaderAutoConfig();
      if(!la.ok||la.config?.enabled!==true){for(const symbol of [...burst.armed.keys()]){burst.disarm(symbol,'LEADER_AUTO_DISABLED');candidateStream.localL2?.releaseReservation?.(symbol);}return {ok:true,skipped:true,reason:'LEADER_AUTO_DISABLED'};}
      if(!burst.canStart())return {ok:true,active:true};
      if(!burstAllowedNow()){for(const symbol of [...burst.armed.keys()]){burst.disarm(symbol,'BURST_LIVE_DISABLED');candidateStream.localL2?.releaseReservation?.(symbol);}return {ok:true,skipped:true,reason:'BURST_LIVE_DISABLED'};}
      const pause=lossStreakPause();
      const blp=burstLossPause();
      for(const id of [...burstPullback.keys()])if(![...burst.armed.values()].some(a=>a.authorizationId===id))burstPullback.delete(id);
      for(const auth of [...burst.armed.values()]){
        candidateStream.ensureLocalL2?.(auth.symbol,{priority:'BURST',leaseMs:Math.max(1000,auth.expiresAt-clock()+1000)});
        const chk=burst.evaluateArmed(auth.symbol);
        if(!chk.ok){traceBurst('BURST_WATCH',auth.symbol,{authorizationId:auth.authorizationId,state:'NOT_ARMED',reason:chk.reason||null});continue;}
        // R2544.49: the trigger is an IMPULSE; entry only on the resume after a shallow pullback (PullbackEntry).
        if(!burstPullback.has(auth.authorizationId))burstPullback.set(auth.authorizationId,new PullbackEntry({side:auth.side}));
        const pb=burstPullback.get(auth.authorizationId);
        const step=pb.step({snapshot:chk.snapshot,evidence:chk.evidence,threshold:auth.triggerThreshold,now:clock()});
        traceBurst('BURST_WATCH',auth.symbol,{authorizationId:auth.authorizationId,state:step.state,score:chk.evidence?.score??null,threshold:auth.triggerThreshold,remainingMs:Math.max(0,auth.expiresAt-clock()),contradictions:chk.evidence?.contradictions||[],reason:step.reason||blp?.reason||null,retrace:step.retrace??null,bounceFrac:step.bounceFrac??null,lastReset:pb.lastReset});
        if(step.state!=='ENTER')continue;
        burstPullback.set(auth.authorizationId,new PullbackEntry({side:auth.side}));
        if(blp){try{store.journal('BURST_BLOCKED',auth.symbol,{authorization:auth,reason:blp.reason,pause:blp,plan:step.entry});}catch{}continue;}
        if(pause){const key=String(pause.pauseStartedAt||pause.until||'');const veryStrict=step.entry.impulseScore>=Math.max(BURST_PAUSE_EXCEPTION_MIN,auth.triggerThreshold)&&String(auth.preMove?.state||'').toUpperCase()==='IGNITION';if(!(auth.pauseExceptionAllowed&&veryStrict&&burst.pauseExceptionAvailable(key))){continue;}}
        const opened=await burstOpen(auth,chk.evidence,step.entry);
        if(opened?.ok&&pause){burst.consumePauseException(String(pause.pauseStartedAt||pause.until||''));if(opened.active)opened.active.pauseExceptionUsed=true;}
        if(opened?.ok){burstPullback.delete(auth.authorizationId);return {ok:true,triggered:true,symbol:auth.symbol,opened};}
        try{store.journal('BURST_BLOCKED',auth.symbol,{authorization:auth,evidence:chk.evidence,plan:step.entry,result:opened});}catch{}
      }
      return {ok:true,triggered:false};
    }finally{burstTickBusy=false;}
  }
  function burstStatus(){
    const diagnostics={windowMinutes:60,reviewed:0,called:0,authorized:0,reasons:{}};
    try{for(const x of store.recentJournal?.('BURST_PREAUTH_REVIEW',{limit:500,sinceTs:clock()-3600000})||[]){const p=x.payload||{};diagnostics.reviewed++;if(p.called===true)diagnostics.called++;if(['ARM_LONG','ARM_SHORT'].includes(p.decision))diagnostics.authorized++;const k=p.reason||'JEV_REASON_NOT_PROVIDED';diagnostics.reasons[k]=(diagnostics.reasons[k]||0)+1;}}catch{}
    const preparation=[...burstPreparation.pending.values()].map(p=>({symbol:p.candidate.symbol,ageMs:clock()-p.since,readiness:burstPreparationReadiness(candidateStream.snapshot(p.candidate.symbol,clock()))}));
    return {...burst.status(lossStreakPause()),preparation,lastArmReview:burstArmReview,diagnostics,separateOtherSymbolSlot:true,sameSymbolAddonSupported:false};
  }

  // =====================================================================
  // R2544.56 İLK 3 AVCISI (TOP3_HUNTER) — hourly, PC-only, separate lane with its own slots (maxActive) and its own
  // exchange STOP_MARKET + TAKE_PROFIT_MARKET and a time exit. Rules/evidence: top3-hunter.js. Runs in TEST without
  // JEV; JEV mode (switch) adds a fail-closed JEV approval per signal; LIVE needs the separate liveEnabled switch
  // (confirm 'LIVE'), an armed account and OTO, exactly like every other automatic entry. Never touches other lots.
  // =====================================================================
  const TOP3_HOUR=top3Lib.HOUR;
  const TOP3_WHY={LONG_6OF6:'LONG 6/6 (hacim patlaması + ilk 7)',SHORT_TOP_FADE:'SHORT tepe sonrası (ilk 3 + tepeden ≥%15 aşağı)',
    LONG_EARLY_RETEST:'erken LONG (5 dk kırılım + geri test, hedef üst likidasyon bölgesi)',SHORT_TOP_BREAK:'tepe SHORT (5 dk yeni tepe + yapı kırılımı)'};
  function top3Why(a){if(a?.lane==='KESIF'){const weakValue=a.entryFeatures?.kesif?.weak??a.kesif?.weak;const wk=(a.entryFeatures?.kesif?.weak??a.kesif?.weak)===true; // R2544.183 (16.11: ekranda zayıf aday da 'söz sahibi' yazıyordu — ekran=gerçek)
    return `KEŞİF-SÖZ ${a.side}: ${String(a.kesif?.model||'').replace(/:free$/,'').split('/').pop()} ${wk?'ZAYIF aday (söz sahibi DEĞİL; R2544.179 sonrası gerçek işlem açmaz)':weakValue===false?'söz sahibi':'uygunluğu bilinmiyor'} (gölge karne ${a.kesif?.record?.n??'—'} sonuç, ort ${a.kesif?.record?.avgR??'—'}R) • stop %${(finite(a.stopPct)*100).toFixed(2)} • Goxel çıkışı izler`;}
    if(a?.lane==='ZIRVE5')return a?.z5zone?.confirmAt?`ZİRVE-5 ${a.side}: ilk 5 volatil (#${finite(a?.entryFeatures?.rank)??'—'}), 15 dk ${a.side==='LONG'?'tepe':'dip'} kırılımı alanında hacimli ${a.side==='LONG'?'boğa':'ayı'} mumu (hacim ${finite(a?.z5zone?.confirm?.volMult)??'—'}x), stop alan ${a.side==='LONG'?'altı':'üstü'}, hedef likidite ${finite(a?.targetR)??'—'}R, ${finite(a?.leverage)??'—'}x`:`ZİRVE-5 SHORT (eski kural R2544.64): ilk 5 volatil (#${finite(a?.entryFeatures?.rank)??'—'}), 15 dk dip kırılımı bölgesinin dengesinde SHORT, stop bölge üstü, hedef ${finite(a?.targetR)??2}R, ${finite(a?.leverage)??'—'}x`;
    const jr=top3Lib.entryJevReview(a?.jev,a?.entryFeatures?.jevVote);
    return `İlk 3 avcısı ${TOP3_WHY[a?.rule]||a?.rule||'—'}, ${finite(a?.leverage)??'—'}x${jr?', '+jr.label:''}`;}
  function top3Gate(cfg){
    if(cfg.enabled!==true)return {ok:false,reason:'TOP3_DISABLED'};
    const test=testModeNow();
    if(!test&&cfg.liveEnabled!==true)return {ok:false,reason:'TOP3_LIVE_DISABLED'};
    if(!armedNow())return {ok:false,reason:'LIVE_NOT_ARMED'};
    // R2544.57: OTO is the "Normal sistem" lane; İlk 3 needs only its own switch, the run (arm) and, in LIVE, liveEnabled.
    if(cfg.rulesVersion===2){
      const subs=[['LONG',cfg.early],['SHORT',cfg.top]].filter(([,R])=>R?.enabled===true);
      if(!subs.length)return {ok:false,reason:'TOP3_NO_SUB_STRATEGY'};
      if(typeof top3Judge!=='function'&&subs.every(([side])=>top3Lib.subJev(cfg,side)))return {ok:false,reason:'TOP3_JEV_UNAVAILABLE'};
    } else if(cfg.jevMode===true&&typeof top3Judge!=='function')return {ok:false,reason:'TOP3_JEV_UNAVAILABLE'};
    return {ok:true,mode:test?'TEST':'LIVE'};
  }
  async function top3Klines(symbol,limit){
    const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'1h',limit:String(limit)}});
    return Array.isArray(k)?k.map(r=>[Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4]),Number(r[5])]):[];
  }
  // Rank history for "top 10 in the last 7 days" / "top 3 in the last 24 h": filled once from public hourly candles
  // (≈2 weight per symbol, ~5 requests/s), then one /ticker/24hr per hour keeps it current.
  async function top3Bootstrap(tradable,closedOpen){
    const from=closedOpen-168*TOP3_HOUR,syms=[...tradable],closes={};let fetched=0,failed=0;
    for(const s of syms){
      try{const k=await top3Klines(s,200);const m={};for(const r of k)if(r[0]<=closedOpen&&r[4]>0)m[r[0]]=r[4];closes[s]=m;fetched++;}
      catch(e){failed++;if([418,429].includes(Number(e?.status))||failed>25)break;}
      await new Promise(r=>setTimeout(r,180));
    }
    let hours=0;
    for(let t=from;t<closedOpen;t+=TOP3_HOUR){
      if(top3Ranks.hours[t])continue;
      const rows=[];for(const s of Object.keys(closes)){const c=closes[s][t],c0=closes[s][t-24*TOP3_HOUR];if(c>0&&c0>0)rows.push({symbol:s,priceChangePercent:(c/c0-1)*100});}
      if(rows.length<50)continue;
      top3Ranks.record(t,top3Lib.ranksFromTickers(rows));hours++;
    }
    top3Ranks.save();
    return {at:new Date(clock()).toISOString(),symbols:syms.length,fetched,failed,hoursAdded:hours};
  }
  // R2544.56 (13.10 live: the first scan after the rank bootstrap entered GTC/W SHORT whose rule had first held 19-20 h
  // earlier): re-evaluate the same rule on the last 72 closed hours (same candles, rank book, BTC candles) and keep the
  // signal only if the research's 24 h per-coin dedupe counts this hour.
  function top3Freshness(s,side,k,T,cfg,btcClose){
    const hits=[T],n=k.length;
    for(let b=1;b<72&&n-b>=200;b++){
      const kk=k.slice(0,n-b),t=kk.at(-1)[0];if(t!==T-b*TOP3_HOUR)continue;
      const f=top3Lib.hourlyFeatures(kk);if(!f.ok)continue;
      let sg;
      if(side==='LONG'){const c=btcClose?.get(t),c0=btcClose?.get(t-24*TOP3_HOUR);sg=top3Lib.longSignal(f,{rank:finite(top3Ranks.hours[t]?.[s]),top10In7d:top3Ranks.countInTop(s,10,t-168*TOP3_HOUR,t),btc24:c>0&&c0>0?c/c0-1:null},cfg);}
      else sg=top3Lib.shortSignal(f,{inTop3Within:top3Ranks.countInTop(s,3,t-(cfg.short.top3WithinH-1)*TOP3_HOUR,t+1)>0},cfg);
      if(sg.ok)hits.push(t);
    }
    return top3Lib.countedSignalAt(hits,T);
  }
  async function top3Scan(cfg,hour,gate){
    const T=hour-TOP3_HOUR; // open time of the candle that just closed (research index T)
    const out={at:new Date(clock()).toISOString(),candle:new Date(T).toISOString(),mode:testModeNow()?'TEST':'LIVE',gate:gate.ok?'OPEN':gate.reason,ranked:0,checked:0,signals:[],stale:[],nearMisses:[],entries:[],errors:[]};
    let info,tick;
    try{info=await transport._fetchJson('GET','/fapi/v1/exchangeInfo');tick=await transport._fetchJson('GET','/fapi/v1/ticker/24hr');}
    catch(e){out.errors.push('TOP3_MARKET_DATA_UNAVAILABLE:'+String(e?.message||e).slice(0,80));return out;}
    const tradable=new Set((info?.symbols||[]).filter(s=>s?.contractType==='PERPETUAL'&&s?.status==='TRADING'&&s?.quoteAsset==='USDT').map(s=>String(s.symbol)));
    const ranks=top3Lib.ranksFromTickers(tick,tradable);out.ranked=Object.keys(ranks).length;
    if(out.ranked<50){out.errors.push('TOP3_RANKS_TOO_FEW');return out;}
    top3Ranks.record(T,ranks);top3Ranks.save();
    const covered=top3Ranks.hoursCovered(T,168*TOP3_HOUR);
    if(covered<150&&clock()-(Date.parse(top3State.bootstrap?.at||'')||0)>6*TOP3_HOUR){top3State.bootstrap=await top3Bootstrap(tradable,T);saveTop3State();}
    out.history={hours7d:top3Ranks.hoursCovered(T,168*TOP3_HOUR),hours24h:top3Ranks.hoursCovered(T+TOP3_HOUR,24*TOP3_HOUR)};
    const btcRow=(Array.isArray(tick)?tick:[]).find(x=>x?.symbol==='BTCUSDT');const btc24=finite(btcRow?.priceChangePercent)!==null?finite(btcRow.priceChangePercent)/100:null;
    // R2544.58: the hourly rules run only with rulesVersion 1; with v2 this hourly pass just keeps the rank book.
    const v1=cfg.rulesVersion===1;
    const longC=v1&&cfg.long.enabled?Object.entries(ranks).filter(([,r])=>r<=cfg.long.maxRank).map(([s])=>s):[];
    const shortC=v1&&cfg.short.enabled?top3Ranks.symbolsInTop(3,T-(cfg.short.top3WithinH-1)*TOP3_HOUR,T+1).filter(s=>tradable.has(s)):[];
    const cands=[...new Set([...longC,...shortC])].filter(top3SymbolOk).slice(0,40);
    let btcClose=null; // BTC 1h closes for past-hour LONG checks, fetched once per scan when needed
    for(const s of cands){
      let f,k=[];try{k=(await top3Klines(s,722)).filter(r=>r[0]<=T);f=k.length&&k.at(-1)[0]===T?top3Lib.hourlyFeatures(k):{ok:false,reason:'TOP3_CANDLE_NOT_CLOSED'};}
      catch(e){out.errors.push(s+':KLINES');continue;}
      out.checked++;
      const sigs=[];
      if(longC.includes(s))sigs.push(top3Lib.longSignal(f,{rank:ranks[s],top10In7d:top3Ranks.countInTop(s,10,T-168*TOP3_HOUR,T),btc24},cfg));
      if(shortC.includes(s))sigs.push(top3Lib.shortSignal(f,{inTop3Within:true},cfg));
      for(const sig of sigs){
        const view={symbol:s,side:sig.side,rule:sig.rule||null,rank:ranks[s]??null,reasons:sig.reasons,
          features:f?.ok?{close:f.close,r1:Number(f.r1.toFixed(4)),r24:Number(f.r24.toFixed(4)),vr1:f.vr1!==null?Number(f.vr1.toFixed(1)):null,vol30:f.vol30!==null?Number(f.vol30.toFixed(4)):null,breakout7d:f.breakout7d,dropFromPeak:Number(f.dropFromPeak.toFixed(4)),red:f.red}:null};
        if(sig.ok){
          if(sig.side==='LONG'&&!btcClose){try{btcClose=new Map((await top3Klines('BTCUSDT',100)).map(r=>[r[0],r[4]]));}catch{btcClose=new Map();}}
          const fr=top3Freshness(s,sig.side,k,T,cfg,btcClose);
          const kind=fr.counted?'FRESH':'REPEAT',lastCounted=fr.lastCounted?new Date(fr.lastCounted).toISOString():null;
          // LIVE takes only what the research would count; TEST (user 13.10: "gördüğü sinyale girsin") also takes a REPEAT,
          // labelled, so its results are measured apart from the research-equivalent FRESH ones.
          if(!fr.counted&&!testModeNow()){const st={...view,firstHit:fr.firstHit?new Date(fr.firstHit).toISOString():null,lastCounted};out.stale.push(st);try{store.journal('TOP3_SIGNAL_STALE',s,{...st,candle:out.candle,version:top3Lib.TOP3_VERSION});}catch{}continue;}
          out.signals.push({...view,kind,lastCounted,sig,f});try{store.journal('TOP3_SIGNAL',s,{...view,kind,lastCounted,candle:out.candle,btc24,gate:out.gate,version:top3Lib.TOP3_VERSION});}catch{}
        }
        else if(sig.reasons.length<=2)out.nearMisses.push(view);
      }
      await new Promise(r=>setTimeout(r,100));
    }
    if(!gate.ok)return out;
    let prem=null; // funding/premium at entry, one premiumIndex read per scan
    for(const x of out.signals){
      const res={symbol:x.symbol,side:x.side,rule:x.rule,kind:x.kind};out.entries.push(res);
      // R2544.56 (user 13.10: "testte sınır koyma"): TEST entered every signal. R2544.126 (kullanıcı 04.11, canlıya geçiş: "TEST'e de 2 sınırı"):
      // TEST = CANLI - the slot limit and the 24 h same-signal block hold in both modes, so a TEST result is what LIVE would have done.
      const liveLimits=true;
      if(liveLimits&&Object.values(top3State.active).filter(a=>!['ZIRVE5','KESIF'].includes(a?.lane)).length>=cfg.maxActive){res.reason='TOP3_SLOTS_FULL';continue;} // R2544.67.2: ZİRVE-5 lots have their own limit
      const key=x.symbol+':'+x.side;if(liveLimits&&clock()-(finite(top3State.lastEntry?.[key])||0)<24*TOP3_HOUR){res.reason='TOP3_SAME_SIGNAL_24H';continue;}
      if(burstCurrentPosition(x.symbol)||activeBurstFor(x.symbol)||activeTop3For(x.symbol)||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===x.symbol)){res.reason='TOP3_SYMBOL_BUSY';continue;}
      let jev=null;
      if(cfg.jevMode===true){
        let chartContext=market?.cachedChartContext?.(x.symbol,clock())||null;
        if(chartContext?.available!==true){try{await Promise.race([market?.warmChartContext?.(x.symbol),new Promise(r=>setTimeout(r,8000))]);}catch{}chartContext=market?.cachedChartContext?.(x.symbol,clock())||null;}
        try{jev=await top3Judge({symbol:x.symbol,signal:x.sig,features:x.f,rank:x.rank,btc24,candle:out.candle,chartContext,signalKind:x.kind,experience:top3Lib.experienceFor(top3State.lessons,x.rule)});}catch(e){jev={ok:false,called:false,decision:'REJECT_ENTRY',reason:String(e?.message||e).slice(0,120)};}
        const ev={decision:jev?.decision||'REJECT_ENTRY',called:jev?.called===true,ok:jev?.ok===true,reason:jev?.reason||null,side:x.side,rule:x.rule,requestSize:jev?.requestSize||null,entryTrace:jev?.entryTrace||null};
        try{store.journal('TOP3_JEV_REVIEW',x.symbol,ev);}catch{}
        res.jev=ev;
        if(!(jev?.ok===true&&jev.decision==='APPROVE_ENTRY')){res.reason='TOP3_JEV_NOT_APPROVED';continue;}
      }
      if(prem===null){try{const pi=await transport._fetchJson('GET','/fapi/v1/premiumIndex');prem=new Map((Array.isArray(pi)?pi:[]).map(r=>[r.symbol,r]));}catch{prem=new Map();}}
      const pr=prem.get(x.symbol),fundNow=finite(pr?.lastFundingRate),premNow=finite(pr?.markPrice)&&finite(pr?.indexPrice)?finite(pr.markPrice)/finite(pr.indexPrice)-1:null;
      const ef=x.f?.ok?{fund:fundNow,premium:premNow!==null?Number(premNow.toFixed(5)):null,rank:x.rank??null,btc24:btc24!==null?Number(btc24.toFixed(4)):null,r1:Number(x.f.r1.toFixed(4)),r3:Number(x.f.r3.toFixed(4)),r24:Number(x.f.r24.toFixed(4)),vr1:x.f.vr1!==null?Number(x.f.vr1.toFixed(2)):null,vol30:x.f.vol30!==null?Number(x.f.vol30.toFixed(4)):null,breakout7d:x.f.breakout7d,dropFromPeak:Number(x.f.dropFromPeak.toFixed(4)),red:x.f.red}:null;
      const opened=await top3Open(x.sig,x.symbol,cfg,jev,{signalKind:x.kind,lastCounted:x.lastCounted,entryFeatures:ef});
      Object.assign(res,{opened:opened.ok===true,reason:opened.ok?null:opened.reason});
      if(opened.ok){top3State.lastEntry={...(top3State.lastEntry||{}),[key]:clock()};saveTop3State();}
      else try{store.journal('TOP3_BLOCKED',x.symbol,{side:x.side,rule:x.rule,result:opened});}catch{}
    }
    return out;
  }
  // ---------- R2544.58 İlk 3 v2: decisions on every CLOSED 5m candle (user 14.10: never on a closed 1h candle) ----------
  const top3Daily=new Map(); // symbol -> {day, rows}: 1d candles, read once per UTC day
  async function top3K5(symbol,limit){
    const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'5m',limit:String(limit)}});const now=clock();
    return (Array.isArray(k)?k:[]).map(r=>[Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4]),Number(r[7])]).filter(r=>r[0]+top3Lib.M5<=now); // closed only; quote volume
  }
  async function top3Kd(symbol){
    const day=Math.floor(clock()/(24*TOP3_HOUR)),c=top3Daily.get(symbol);if(c&&c.day===day)return c.rows;
    const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'1d',limit:'35'}});
    const rows=(Array.isArray(k)?k:[]).map(r=>[Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4])]);
    top3Daily.set(symbol,{day,rows});if(top3Daily.size>400)top3Daily.delete(top3Daily.keys().next().value);
    return rows;
  }
  // close of the 1h candle opened at T, read from the 5m candles (the one opened at T + 55 min)
  const top3HourClose=(k5,T)=>{const b=k5.find(r=>r[0]===T+TOP3_HOUR-top3Lib.M5);return b?b[4]:null;};
  // EARLY LONG hour context at the last closed hour before candle time t (the research's rank index), from the rank book
  function top3EarlyCtx(s,t,k5,cfg){
    const T=Math.floor(t/TOP3_HOUR)*TOP3_HOUR-TOP3_HOUR,E=cfg.early,m=top3Ranks.hours[T];
    if(!m)return {ok:false,reasons:['RANK_HOUR_MISSING']};
    const c=top3HourClose(k5,T),c0=top3HourClose(k5,T-24*TOP3_HOUR);
    return top3Lib.earlyLongContext({rank:finite(m[s]),rankBefore:finite(top3Ranks.hours[T-E.climbHours*TOP3_HOUR]?.[s]),
      top3Recent:top3Ranks.countInTop(s,3,T-E.noTop3H*TOP3_HOUR,T+1)>0,r24:c>0&&c0>0?c/c0-1:null},cfg);
  }
  // Same-coin pause (research dedupe; user 14.10: BLUAI was shorted 5 times): after an entry 24 h (LONG) / 12 h (SHORT);
  // after a stop on the coin no re-entry on that side for 24 h.
  function top3Cooldown(symbol,side,cfg){
    const R=side==='LONG'?cfg.early:cfg.top,last=finite(top3State.lastEntry?.[symbol+':'+side])||0;
    if(clock()-last<R.cooldownH*TOP3_HOUR)return 'TOP3_COOLDOWN';
    const st=(top3State.recentCloses||[]).find(c=>c.symbol===symbol&&c.side===side&&c.exitReason==='TOP3_STOP');
    if(st&&clock()-(finite(st.closedAt)||0)<(side==='LONG'?R.cooldownH:R.cooldownAfterStopH)*TOP3_HOUR)return 'TOP3_STOP_COOLDOWN';
    return null;
  }
  async function top3V2Scan(cfg,gate,bar){
    const out={at:new Date(clock()).toISOString(),bar:new Date(bar).toISOString(),mode:testModeNow()?'TEST':'LIVE',gate:gate.ok?'OPEN':gate.reason,
      candidates:{long:0,short:0},checked:0,signals:[],nearMisses:[],entries:[],errors:[]};
    const hours=Object.keys(top3Ranks.hours).map(Number).sort((a,b)=>a-b),Tl=hours.at(-1);
    if(!Tl||clock()-Tl>3*TOP3_HOUR){out.errors.push('TOP3_RANK_BOOK_STALE');return out;}
    // LONG: ranked 4..24 in any of the last 3 recorded hours (a breakout up to 2 h back may be retested now);
    // SHORT: in the top 10 within 24 h.
    const longC=new Set(),shortC=new Set(cfg.top.enabled?top3Ranks.symbolsInTop(10,Tl-(cfg.top.top10WithinH-1)*TOP3_HOUR,Tl+1):[]);
    if(cfg.early.enabled)for(const T of [Tl,Tl-TOP3_HOUR,Tl-2*TOP3_HOUR])for(const [s,r] of Object.entries(top3Ranks.hours[T]||{}))if(r>=cfg.early.minRank&&r<=cfg.early.maxRank)longC.add(s);
    out.candidates={long:longC.size,short:shortC.size};
    for(const s of [...new Set([...longC,...shortC])]){
      if(!top3SymbolOk(s)){out.skippedSymbols=(out.skippedSymbols||0)+1;continue;}
      if(activeTop3For(s))continue;
      let k5,kd;try{k5=await top3K5(s,340);kd=await top3Kd(s);}catch{out.errors.push(s+':KLINES');continue;}
      if(!k5.length||k5.at(-1)[0]!==bar){out.errors.push(s+':BAR_MISSING');continue;}
      out.checked++;
      const lvAt=t=>top3Lib.dailyLevels(kd,t),checks=[];
      if(longC.has(s))checks.push(['LONG',top3Lib.earlyLongTrigger(k5,lvAt,t=>top3EarlyCtx(s,t,k5,cfg),cfg)]);
      if(shortC.has(s))checks.push(['SHORT',top3Lib.topShortTrigger(k5,cfg)]);
      for(const [side,tr] of checks){
        if(tr.ok){const ind=await top3IndFor(s,side,tr,k5,lvAt,cfg,bar); // R2544.79 yalnız bilgi
          out.signals.push({symbol:s,side,rule:tr.rule,trig:tr,levels:lvAt(clock()),close:k5.at(-1)[4],ind,k5tail:k5.slice(-6),
          pa:(()=>{try{const cs=PA.toCandles(k5,300000);return PA.context(cs,cs.length-1,k5.at(-1)[4],{n:3,lookback:288,within:24});}catch{return null;}})()});
          try{store.journal('TOP3_SIGNAL',s,{side,rule:tr.rule,trig:tr,levels:lvAt(clock()),bar:out.bar,gate:out.gate,version:top3Lib.TOP3_VERSION});}catch{}}
        else if(!['V2_NO_BREAKOUT','V2_NO_FRESH_TOP','V2_5M_HISTORY_SHORT'].includes(tr.reason))out.nearMisses.push({symbol:s,side,reason:tr.reason,reasons:tr.reasons||null,level:finite(tr.level),top:finite(tr.top)});
      }
      await new Promise(r=>setTimeout(r,60));
    }
    // R2544.108 (kullanıcı 02.11 onayı): kapı kapalıyken (deploy duraklaması PAUSE_TEST ~4 dk, Durdur) çıkan sinyal çöpe atılmaz:
    // mum kapanışından itibaren en çok 5 dk saklanır; kapı bu sürede açılırsa aynı giriş yolundan (kurul, JEV, kontroller) girilir.
    // TEST = CANLI: CANLI'da da aynı. 5 dk geçerse düşer (kovalama yok); girişte canlı fiyatla stop bandı yeniden ölçülür.
    if(!gate.ok){if(out.signals.length)top3State.v2Held=[...(top3State.v2Held||[]).filter(h=>clock()<=h.heldUntil),...out.signals.map(x=>({...x,heldBar:bar,heldUntil:bar+top3Lib.M5+TOP3_HELD_MS}))].slice(-20);return out;}
    return top3V2Enter(cfg,out,bar);
  }
  const TOP3_HELD_MS=5*60000;
  async function top3V2Enter(cfg,out,bar){
    let prem=null;
    for(const x of out.signals){
      const res={symbol:x.symbol,side:x.side,rule:x.rule};out.entries.push(res);
      // R2544.129 (04.11: EVAA / VVV / JCT showed "sonuç yok"): a full lane is written down, so the funnel and the phone say "lot sınırı dolu"
      if(Object.values(top3State.active).filter(a=>!['ZIRVE5','KESIF'].includes(a?.lane)).length>=cfg.maxActive){res.reason='TOP3_SLOTS_FULL';try{store.journal('TOP3_BLOCKED',x.symbol,{side:x.side,rule:x.rule,result:{ok:false,reason:'TOP3_SLOTS_FULL',open:Object.values(top3State.active).filter(a=>a?.lane!=='ZIRVE5').map(a=>a.symbol),max:cfg.maxActive}});}catch{}continue;} // R2544.67.2: ZİRVE-5 lots have their own limit; R2544.126: TEST = CANLI
      const cd=top3Cooldown(x.symbol,x.side,cfg); // R2544.117: a re-entry on the same coin is a warning, not a silent drop (03.11 TA 06:05 "sonuç yok")
      if(burstCurrentPosition(x.symbol)||activeBurstFor(x.symbol)||activeTop3For(x.symbol)||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===x.symbol)){res.reason='TOP3_SYMBOL_BUSY';continue;}
      if(prem===null){try{const pi=await transport._fetchJson('GET','/fapi/v1/premiumIndex');prem=new Map((Array.isArray(pi)?pi:[]).map(r=>[r.symbol,r]));}catch{prem=new Map();}}
      const pr=prem.get(x.symbol),fund=finite(pr?.lastFundingRate),premium=finite(pr?.markPrice)&&finite(pr?.indexPrice)?Number((finite(pr.markPrice)/finite(pr.indexPrice)-1).toFixed(5)):null;
      // optional crowding filter (research L5/L6): a LONG only while shorts pay (funding <= maxFunding); unknown funding fails closed
      if(x.side==='LONG'&&finite(cfg.early.maxFunding)!==null&&!(fund!==null&&fund<=cfg.early.maxFunding)){res.reason='TOP3_FUNDING_LONGS_CROWDED';continue;}
      const T=Math.floor(clock()/TOP3_HOUR)*TOP3_HOUR-TOP3_HOUR,m=top3Ranks.hours[T]||{};
      const ef={fund,premium,rank:finite(m[x.symbol]),level:finite(x.trig.level),levelName:x.trig.levelName||null,volMult:finite(x.trig.volMult)!==null?Number(x.trig.volMult.toFixed(2)):null,
        top:finite(x.trig.top),hl:finite(x.trig.hl),topVolMult:finite(x.trig.topVolMult)!==null?Number(x.trig.topVolMult.toFixed(2)):null,pdh:x.levels.pdh,pwh:x.levels.pwh,pmh:x.levels.pmh,close:x.close,
        sweep:x.trig.sweep||null,pa:x.pa||null,ind:x.ind||null}; // R2544.72: the SFP the rule required and the PA context travel with the lot; R2544.79 ind: information only
      // R2544.116 (kullanıcı 03.11: "hakkını ver, sen onun boğazını sıkıyorsun"; "R hesaplaması saçma, gördüğü her fırsata girecek o kadar
      // ve öğrenecek"): the rule's soft checks (stop band, room, unswept level, weekly sweep) never drop a signal - they are warnings in the
      // record and on the committee's screen. Only mechanics stop a trade: stop 0.25 %..9.5 % (fees / 10x liquidation), target above entry.
      const adv=true;ef.trig=x.trig;
      let pl0=null;try{pl0=x.side==='LONG'?top3Lib.earlyLongPlan(x.close,x.trig,x.levels,cfg,{advisory:adv}):top3Lib.topShortPlan(x.close,x.trig,x.levels,cfg,{advisory:adv});
        if(pl0?.ok)ef.entryCtx=AUTOPSY.entryContext(x.k5tail||[],x.side,x.close,pl0.stopPrice,await btc5Recent());}catch{} // R2544.80
      ef.experience=top3Lib.experienceVerdict(top3State.lessons,x.rule,ef); // R2544.79 gölge tecrübe kararı (karar vermez)
      {const sc=top3Lib.similarCases(top3State.lessons,x.rule,ef);ef.similar={n:sc.n,wins:sc.wins,losses:sc.losses,avgR:sc.avgR,mixed:sc.mixed,thin:sc.thin,text:sc.text,cases:sc.cases.map(c=>({symbol:c.symbol,R:c.R,causes:c.causes}))};} // R2544.80 karar vermez
      try{ef.brain=top3Lib.brainCase(top3State.lessons,x.rule,ef);}catch{} // R2544.125 beyin: en benzer 5 geçmiş işlem + eğilim; işlem kapanınca puanlanır, karar vermez
      const levOn=cfg.committeeMode===true||top3Lib.subJev(cfg,x.side); // R2544.131: the committee (and JEV) choose the leverage; runs alongside JEV
      const levP=levOn&&pl0?.ok?quickLeverage({symbol:x.symbol,side:x.side,rule:x.rule,entry:x.close,stop:pl0.stopPrice,target:pl0.tpPrice,trigger:x.trig,context:{rank:ef.rank,rankName:'24h gainer rank',fund:ef.fund,premium:ef.premium},experience:ef.brain||ef.similar,flags:pl0.flags||[]}).catch(()=>null):Promise.resolve(null);
      ef.ruleFlags=[...(cd?[{code:cd}]:[]),...((pl0?.ok&&Array.isArray(pl0.flags))?pl0.flags:[])];
      let jev=null;const sub=top3Lib.subOf(x.side);res.strategy=sub.name;
      if(top3Lib.subJev(cfg,x.side)){
        if(typeof top3Judge!=='function'){res.reason='TOP3_JEV_UNAVAILABLE';continue;}
        let chartContext=market?.cachedChartContext?.(x.symbol,clock())||null;
        if(chartContext?.available!==true){try{await Promise.race([market?.warmChartContext?.(x.symbol),new Promise(r=>setTimeout(r,8000))]);}catch{}chartContext=market?.cachedChartContext?.(x.symbol,clock())||null;}
        try{jev=await top3Judge({symbol:x.symbol,signal:{ok:true,side:x.side,rule:x.rule,strategy:sub.name,v2:x.trig,levels:x.levels,partial:top3PartialCfg({v2:true},cfg),pa:x.pa||null,maxHoldMs:(x.side==='LONG'?cfg.early:cfg.top).maxHoldH*TOP3_HOUR,proposedPlan:pl0?.ok?{...pl0,entryPrice:x.close,basis:'SIGNAL_CANDLE_CLOSE',maxHoldMs:(x.side==='LONG'?cfg.early:cfg.top).maxHoldH*TOP3_HOUR}:null},features:{ok:true,...ef},rank:ef.rank,candle:out.bar,chartContext,signalKind:'FRESH',experience:top3Lib.experienceFor(top3State.lessons,x.rule,{features:ef})});}
        catch(e){jev={ok:false,called:false,decision:'REJECT_ENTRY',reason:String(e?.message||e).slice(0,120)};}
        const ev={decision:jev?.decision||'REJECT_ENTRY',called:jev?.called===true,ok:jev?.ok===true,reason:jev?.reason||null,side:x.side,rule:x.rule,requestSize:jev?.requestSize||null,entryTrace:jev?.entryTrace||null};
        try{store.journal('TOP3_JEV_REVIEW',x.symbol,ev);}catch{}
        // An invalid local evidence packet cannot authorize an entry through
        // the provider-outage policy. Valid JEV decisions are not re-voted.
        if(top3Lib.entryJevContextInvalid(jev)){res.jev=ev;ef.jevVote=ev;res.reason='TOP3_JEV_CONTEXT_INVALID';
          try{store.journal('TOP3_BLOCKED',x.symbol,{side:x.side,rule:x.rule,reason:res.reason,jev:ev});}catch{}continue;}
        // R2544.127 JEV + KURUL + bot (kullanıcı 04.11 seçimi: "bot açar, JEV+kurul yönetir"): the rule opens every signal; JEV's entry review is a vote
        // R2544.189 (kullanıcı 17.11, 1000LUNC: JEV + kurul + beyin "girme" dedi, kural seviyenin %5,5 üstünden açtı, -0,99R): JEV açıkken son söz
        // JEV'in - JEV + KURUL'da da. JEV cevap verip "girme" derse işlem yok; JEV cevap veremezse (kredi/zaman aşımı) kural açar (sabit kural 3).
        res.jev=ev;ef.jevVote=ev;if(!(jev?.ok===true&&jev.decision==='APPROVE_ENTRY')&&(!jevKurul(cfg)||jevSaysNo(jev))){res.reason='TOP3_JEV_NOT_APPROVED';continue;}
      }
      // R2544.89 KURUL KAPISI (kullanıcı 27.10: "istediğim zaman tek tık ile canlıya geçebilmeliyim bu modeller ile"): kural sinyal verdi;
      // kurul GİR demezse işlem yok (yalnız veto, kendisi işlem açmaz). Kurul yok / zaman aşımı -> kural devam eder (kayıtlı).
      const flags=[...(cd?[{code:cd}]:[]),...((pl0?.ok&&Array.isArray(pl0.flags))?pl0.flags:[])];if(flags.length)ef.ruleFlags=flags;
      // R2544.116: the entry no longer waits for a committee vote (every signal opens; the vote comes right after the entry, from the same
      // screen, and is learned from; the committee's desk manages the open position with authority). committeeEntryVeto:true brings the gate back.
      if(cfg.committeeEntryVeto===true&&pl0?.ok){const g=await committeeEntryGate({symbol:x.symbol,side:x.side,rule:x.rule,entry:x.close,stop:pl0.stopPrice,target:pl0.tpPrice,trigger:x.trig,management:committeeManagement(cfg,x.side,false),context:{rank:ef.rank,rankName:'24h gainer rank',fund:ef.fund,premium:ef.premium},experience:ef.brain||ef.similar,flags});
        ef.committee=g.record;res.committee={decision:g.record.decision||null,consensus:g.record.consensus||null,error:g.record.error||null};
        if(g.veto){res.reason='TOP3_COMMITTEE_SKIP';try{store.journal('TOP3_COMMITTEE_SKIP',x.symbol,{side:x.side,rule:x.rule,flags,...g.record});}catch{}continue;}
        // a signal the strict rule would drop opens only on the trader's word: no committee answer -> no trade
        if(flags.length&&g.record.error){res.reason='TOP3_FLAGGED_NEEDS_COMMITTEE';try{store.journal('TOP3_BLOCKED',x.symbol,{side:x.side,rule:x.rule,result:{ok:false,reason:'TOP3_FLAGGED_NEEDS_COMMITTEE',flags,committeeError:g.record.error,stopPct:finite(pl0.stopPct)}});}catch{}continue;}
        if(flags.length)ef.ruleFlags=flags;}
      const R=x.side==='LONG'?cfg.early:cfg.top;
      const lv=await levP,lc=leverageChoice(jev,lv,cfg);ef.leverageVote={by:lc.by,want:lc.want,jev:finite(jev?.leverage),committee:lv||null};
      const opened=await top3Open({ok:true,side:x.side,rule:x.rule,v2:x.trig,levels:x.levels,maxHoldMs:R.maxHoldH*TOP3_HOUR,advisory:true},x.symbol,cfg,jev,{signalKind:'FRESH',entryFeatures:ef,leverageWant:lc.want,leverageBy:lc.by});
      Object.assign(res,{opened:opened.ok===true,reason:opened.ok?null:opened.reason,stopPct:finite(opened.stopPct)});
      if(opened.ok){top3State.lastEntry={...(top3State.lastEntry||{}),[x.symbol+':'+x.side]:clock()};saveTop3State();
        // R2544.83: indikatör / giriş bağlamı gerçek giriş fiyatıyla (sinyal kapanışında eksik kaldıysa)
        await top3InfoAfterOpen(Object.values(top3State.active||{}).find(a=>a&&a.symbol===x.symbol&&a.lane!=='ZIRVE5'),{interval:'5m',barEnd:(x.heldBar??bar)+top3Lib.M5-1,session:12*TOP3_HOUR,lessons:top3State.lessons,rule:x.rule,tail:x.k5tail});
        entryCommitteeShadow(Object.values(top3State.active||{}).find(a=>a&&a.symbol===x.symbol&&a.lane!=='ZIRVE5')).catch(()=>{});} // R2544.87 gölge kurul (beklemez)
      else try{store.journal('TOP3_BLOCKED',x.symbol,{side:x.side,rule:x.rule,result:opened});}catch{}
    }
    return out;
  }
  // R2544.71 TEST balance (user 21.10: "marj ayarlarını marja göre düzelt ... teste yetecek miktarı kendin yaz ... canlıda marj
  // ve kaldıraç max poza göre işlem açacak, teste marj açısından işlemleri frenleyen birşey olmasın"): in TEST a FIXED margin
  // (entered in Office / the panel) never stops on the virtual balance - when it is above the free balance the paper account
  // is topped up (in 100 USDT steps) so the entry opens exactly as set. Automatic sizing (% of equity: risk 2 %, 25 % cap,
  // burst half of free margin) is NOT topped up: it follows the account like LIVE does (TEST = LIVE). A deposit is a TRANSFER
  // that raises startBalance, so the TEST result stays trades only. LIVE: never runs (the real balance decides).
  async function testTopUp(fixedMargin,lane){
    const need=finite(fixedMargin);
    if(!(need>0)||!testModeNow()||!paper.active())return null;
    try{
      const free=await paper.freeBalance(),want=need/0.95+5;
      if(!Number.isFinite(free)||free>=want)return null;
      const amount=Math.ceil((want-free)/100)*100,d=await paper.deposit(amount,'TOPUP_'+String(lane||'LANE'));
      accountSummaryCache={at:0,value:null};
      try{store.journal('TEST_BALANCE_TOPUP',null,{lane:lane||null,margin:need,freeBefore:Number(free.toFixed(4)),amount,freeAfter:d?.available??null,tradingMode:'TEST'});}catch{}
      return d;
    }catch{return null;}
  }
  // R2544.116: the reference stop of a lane = the middle of its own stop band (İlk 3 early LONG 1.2-4.5 %, TOP SHORT 1.5-6 %, ZİRVE-5 0.2-8 %)
  function refStopPct(sig,cfg){try{if(sig.z5){const z=sig.z5cfg||{};return ((finite(z.minStopPct)??0.002)+(finite(z.maxStopPct)??0.08))/2;}
    const R=sig.side==='LONG'?cfg.early:cfg.top;return ((finite(R?.minStopPct)??0.012)+(finite(R?.maxStopPct)??0.045))/2;}catch{return null;}}
  async function top3Open(sig,symbol,cfg,jev,ctx={}){
    const sizeLane=sig.soz?'kesif':sig.z5?'zirve5':'top3',sizeAtStart=userSizingStatus()[sizeLane];
    cfg={...cfg,marginQuote:sizeAtStart.marginQuote,leverage:sizeAtStart.leverage??cfg.leverage};
    const creds=currentCredentials();if(!credentialsReady(creds))return {ok:false,reason:'BINANCE_CREDENTIALS_REQUIRED'};
    const side=sig.side,la=readLeaderAutoConfig();
    if(cfg.marginQuote!==null&&cfg.marginQuote!==undefined)await testTopUp(cfg.marginQuote,sig.z5?'ZIRVE5':'TOP3');
    const acct=await accountSummary({maxAgeMs:3000});const avail=finite(acct?.availableBalance);
    if(!acct?.ok||!(avail>0))return {ok:false,reason:'TOP3_ACCOUNT_UNAVAILABLE',...userSizing.balanceRequirement(cfg.marginQuote,avail),ok:false,reason:'TOP3_ACCOUNT_UNAVAILABLE',reasonDetail:acct?.ok?'BALANCE_ZERO':'ACCOUNT_READ_FAILED', // R2544.192 (BTW 17.11 12:45): gerçek 0 bakiye ile okuma hatası ayrılır; karar aynı
      accountRead:acct?.ok?{availableBalance:avail,walletBalance:finite(acct.walletBalance),asOf:acct.asOf||null,cached:acct.cached===true}:{reasons:(Array.isArray(acct?.reasons)?acct.reasons:[]).slice(0,3).map(x=>String(x).replace(/\?[^\s"']*/g,'?…').slice(0,160)), // imzalı sorgu kayda yazılmaz
        exchangeError:acct?.exchangeError==null?null:String(typeof acct.exchangeError==='string'?acct.exchangeError:JSON.stringify(acct.exchangeError)).replace(/\?[^\s"']*/g,'?…').slice(0,300)}};
    // Margin: the file's marginQuote when set; otherwise the panel margin capped at 25% of free balance (a -8% stop at
    // 10x costs ~80% of this margin). R2544.57: a margin the user set (Office) may use up to 95% of free balance; the
    // automatic one stays at 25%. Below 5 USDT no trade.
    const margin=cfg.marginQuote!==null?cfg.marginQuote:Math.min(finite(la.config?.marginQuote)??Infinity,avail*0.25);
    if(!(margin>=5))return {ok:false,reason:'TOP3_MARGIN_TOO_SMALL',marginQuote:margin,requestedMarginQuote:margin,minimumMarginQuote:5};
    if(margin>avail*0.95)return {ok:false,...userSizing.balanceRequirement(margin,avail),reason:'TOP3_MARGIN_ABOVE_FREE_BALANCE',marginQuote:margin};
    let px;try{px=await paperPrice(symbol);}catch{px=null;}
    if(!(finite(side==='LONG'?px?.ask:px?.bid)>0)){await new Promise(r=>setTimeout(r,1500));try{px=await paperPrice(symbol);}catch{px=null;}} // R2544.117: one retry (03.11 AGT 05:20)
    const price=finite(side==='LONG'?px?.ask:px?.bid);if(!(price>0))return {ok:false,reason:'TOP3_PRICE_UNAVAILABLE'};
    // v2: structural stop / zone target from the 5m trigger (plan rejects a stop outside its band or a long right under a zone)
    // R2544.64 ZİRVE-5: the plan comes from the armed 15m zone (stop above the zone, targetR x stop)
    const adv={advisory:sig.advisory===true};
    const pre=sig.soz?KESIF.sozPlan(price,sig.soz):sig.z5?z5Lib.plan(price,sig.zone,sig.z5cfg,adv):sig.v2?(side==='LONG'?top3Lib.earlyLongPlan(price,sig.v2,sig.levels,cfg,adv):top3Lib.topShortPlan(price,sig.v2,sig.levels,cfg,adv)):top3Lib.entryLevels(sig,price);
    if(!pre.ok)return {ok:false,reason:pre.reason,stopPct:pre.stopPct??null};
    // R2544.176 EKRAN KAPISI (kullanıcı 16.11): the 5-timeframe entry screen is read BEFORE the order (at most 8 s); lehte - aleyhte <= -2 -> no trade,
    // the plan is kept for the forward measurement. Unreadable screen -> sabit kural 3 (no waiting): the trade goes on, recorded as unread.
    if(screenGateOn()){const gRule=sig.z5?(side==='LONG'?'ZIRVE5_FIBO_LONG':'ZIRVE5_FIBO_SHORT'):sig.soz?'KESIF_SOZ':(sig.rule||'TOP3'),gLane=sig.soz?'KESIF':sig.z5?'ZIRVE5':'ILK3';
      const sf=await entryScreenFacts({symbol,side,rule:gRule,entry:price,stop:finite(pre.stopPrice),target:finite(pre.tpPrice)}).catch(()=>null),g=top3Lib.screenGate(sf);
      ctx={...ctx,screenGate:{known:g.known,balance:g.balance}};
      if(g.block){const c={id:'sg'+crypto.randomBytes(5).toString('hex'),symbol,side,rule:gRule,lane:gLane,mode:testModeNow()?'TEST':'LIVE',at:clock(),entry:price,stop:finite(pre.stopPrice),target:finite(pre.tpPrice),
          horizonMs:finite(sig.maxHoldMs)||top3Lib.SCREEN_GATE.horizonMs,balance:g.balance,leanFor:g.leanFor,leanAgainst:g.leanAgainst,trend:sf?.trend||null,pos24:sf?.pos24??null,result:null};
        const list=Array.isArray(top3State.screenGate)?top3State.screenGate:(top3State.screenGate=[]);list.push(c);if(list.length>top3Lib.SCREEN_GATE.keep)list.splice(0,list.length-top3Lib.SCREEN_GATE.keep);saveTop3State();
        try{store.journal('ENTRY_SCREEN_GATE',symbol,c);}catch{}
        return {ok:false,reason:'ENTRY_SCREEN_AGAINST',screenBalance:g.balance,leanFor:g.leanFor,leanAgainst:g.leanAgainst};}}
    let exchangeMax=null,brackets=[];
    try{const b=await transport._fetchJson('GET','/fapi/v1/leverageBracket',{params:{symbol},credentials:creds,signed:true});const row=Array.isArray(b)?b.find(x=>String(x?.symbol||'').toUpperCase()===symbol):b;brackets=Array.isArray(row?.brackets)?row.brackets:[];exchangeMax=Math.max(0,...brackets.map(x=>Number(x?.initialLeverage)||0));}catch{return {ok:false,reason:'TOP3_LEVERAGE_BRACKET_UNAVAILABLE'};}
    if(!(exchangeMax>=1))return {ok:false,reason:'TOP3_EXCHANGE_MAX_LEVERAGE_INVALID'};
    // R2544.165 (12.11 PLAY SHORT Isolated 10x: stop +7,03 % but Binance LIQUIDATED it at +5 % - the coin's maintenance margin rate is ~5 %,
    // the old check 1/(stop+0,5 %) ignored it; Binance booked -21,45 $ with the liquidation fee; sabit kural 2: "tasfiye her zaman stoptan sonra"):
    // the liquidation distance of an isolated position is ~ 1/leverage - maintenance rate -> the stop must come before it, with 0,5 % room. The
    // rate is the one Binance gives for the largest size this lot can reach (margin x the top leverage). Too far a stop at 10x -> no trade.
    const mmrOf=n=>{const br=brackets.find(x=>n>=(finite(x?.notionalFloor)||0)&&(finite(x?.notionalCap)===null||n<=finite(x.notionalCap)))||brackets.at(-1);return Math.max(0,finite(br?.maintMarginRatio)??0.005);};
    const mmr=mmrOf(margin*Math.max(10,finite(cfg.maxLeverage)??20));
    const safeMax=Math.max(1,Math.floor(1/(pre.stopPct+mmr+0.005)));
    // R2544.116 (kullanıcı 03.11: "düşük R olsa bile kaldıracı artırıp girsin"; "10x kaldıracın altına asla düşmeyecek"; "marj da küçülmeyecek,
    // canlıda ve testte ne belirlendi ise o olacak"): the margin is exactly the one set; leverage is at least 10x and rises for a stop
    // tighter than the lane's middle stop (cfg.leverage x middle stop / stop), never above the exchange bracket, the liquidation-safe max
    // (stop before liquidation) or maxLeverage (default 20). A wide stop keeps margin and 10x (a bigger dollar loss at the stop).
    // kullanıcı 03.11: "10x kaldıracın altına asla düşmeyecek" -> floor 10x; a wide stop cuts the SIZE, never the leverage. At 10x a stop
    // wider than ~9.5 % would sit behind the liquidation (the stop could never fire) and an exchange max under 10x cannot be used -> no trade.
    const eqRisk=!!(sig.v2||sig.z5||sig.soz),refStop=eqRisk?refStopPct(sig,cfg):null,maxLev=Math.max(10,finite(cfg.maxLeverage)??20),LEV_FLOOR=10;
    if(eqRisk&&(exchangeMax<LEV_FLOOR||safeMax<LEV_FLOOR))return {ok:false,reason:exchangeMax<LEV_FLOOR?'TOP3_EXCHANGE_MAX_UNDER_10X':'TOP3_STOP_BEYOND_LIQUIDATION_AT_10X',stopPct:Number(pre.stopPct.toFixed(5)),exchangeMax,safeMax,maintRate:mmr};
    // R2544.131: the committee / JEV choose (ctx.leverageWant, 10..20); no answer -> the lane setting. The stop formula no longer picks the leverage.
    const wantLev=finite(ctx.leverageWant)??finite(cfg.leverage)??LEV_FLOOR;
    let leverage=eqRisk?Math.max(LEV_FLOOR,Math.min(wantLev,exchangeMax,safeMax,maxLev))
      :Math.max(1,Math.min(cfg.leverage,exchangeMax,safeMax));
    for(let i=0;i<2;i++){const notional=margin*leverage;const br=brackets.find(x=>notional>=(finite(x?.notionalFloor)||0)&&(finite(x?.notionalCap)===null||notional<=finite(x.notionalCap)))||brackets.at(-1);leverage=Math.max(1,Math.min(leverage,Number(br?.initialLeverage)||exchangeMax));}
    if(eqRisk&&leverage<LEV_FLOOR)return {ok:false,reason:'TOP3_BRACKET_UNDER_10X',leverage}; // the bracket for this size allows less than 10x
    await transport._syncServerTime();
    const info=await transport._fetchJson('GET','/fapi/v1/exchangeInfo');const si=Array.isArray(info?.symbols)?info.symbols.find(x=>x?.symbol===symbol):null;if(!si)return {ok:false,reason:'TOP3_SYMBOL_INFO_MISSING'};
    const f=exchangeFiltersFor(si);if(!(f.lotStep>0&&f.tickSize>0))return {ok:false,reason:'TOP3_FILTERS_MISSING'};
    // R2544.58 (14.10: one v1 stop cost ~20 % of the account): v2 sizes from the risk budget - riskPct of equity lost at the
    // stop - never above margin x leverage.
    // R2544.60_USER_MARGIN (user 19.10: "testte ne kadar marj girersem onu direk okumalı"): a margin the user entered in
    // Office is used as is - notional = margin x leverage (leverage still lowered so the stop comes before liquidation),
    // TEST and LIVE alike (the balance check above reads the TEST wallet / Binance). Only the automatic margin keeps the
    // risk-budget size (riskPct of equity lost at the stop).
    let notional=margin*leverage,riskQuote=null;
    if((sig.v2||sig.z5||sig.soz)&&cfg.marginQuote!==null)riskQuote=Number((notional*pre.stopPct).toFixed(4));
    else if(sig.v2||sig.z5){
      const eq=finite(acct?.equity)??finite(acct?.walletBalance);
      const n=top3Lib.riskSizedNotional({equity:eq,riskPct:cfg.riskPct,stopPct:pre.stopPct,marginCap:margin,leverage});
      if(!(n>0))return {ok:false,reason:'TOP3_RISK_SIZE_INVALID'};
      notional=n;riskQuote=Number((n*pre.stopPct).toFixed(4));
    }
    const quantity=burstFloor(notional/price,f.lotStep);if(!(quantity>0)||quantity<(f.minQty||0)||(f.maxQty&&quantity>f.maxQty))return {ok:false,reason:'TOP3_QUANTITY_INVALID'};
    if(f.minNotional&&quantity*price<f.minNotional)return {ok:false,reason:'TOP3_MIN_NOTIONAL_NOT_MET',requestedMarginQuote:margin,calculatedNotionalQuote:quantity*price,exchangeMinNotionalQuote:f.minNotional};
    const mode=await transport._fetchJson('GET','/fapi/v1/positionSide/dual',{credentials:creds,signed:true});const hedge=mode?.dualSidePosition===true;
    if(!(sig.soz?sozGate(readSozConfig()).ok:sig.z5?z5Gate(z5Lib.readConfig(root)).ok:top3Gate(top3Lib.readTop3Config(root)).ok))return {ok:false,reason:sig.soz?'KESIF_ENTRY_PERMISSION_REVOKED':sig.z5?'ZIRVE5_ENTRY_PERMISSION_REVOKED':'TOP3_ENTRY_PERMISSION_REVOKED'};
    if(burstCurrentPosition(symbol))return {ok:false,reason:'TOP3_SYMBOL_BUSY'};
    if(userSizingStatus()[sizeLane].revision!==sizeAtStart.revision)return {ok:false,reason:'SIZING_CHANGED_DURING_PREPARATION',requestedMarginQuote:margin,current:userSizingStatus()[sizeLane]};
    const levAck=await transport._fetchJson('POST','/fapi/v1/leverage',{credentials:creds,signed:true,params:{symbol,leverage:String(leverage)}});
    if(finite(levAck?.leverage)!==null&&finite(levAck.leverage)!==leverage)return {ok:false,reason:'TOP3_LEVERAGE_REJECTED'};
    const id=(sig.z5?'z5':sig.soz?'ks':'t3')+crypto.randomBytes(7).toString('hex'),startedAt=clock();
    let entry;try{entry=await transport._fetchJson('POST','/fapi/v1/order',{credentials:creds,signed:true,validateSizing:()=>top3EntryDispatchGuard(sig,sizeLane,sizeAtStart.revision),params:{symbol,side:side==='LONG'?'BUY':'SELL',positionSide:hedge?side:'BOTH',type:'MARKET',quantity:String(quantity),newClientOrderId:('T3E'+id).slice(0,36),newOrderRespType:'RESULT'}});}
    catch(e){return {ok:false,reason:String(e?.message||'TOP3_ENTRY_FAILED').slice(0,120),exchangeError:e?.body||null};}
    const executed=finite(entry?.executedQty);if(!(executed>0))return {ok:false,reason:'TOP3_FILL_UNCLEAR',manualReviewRequired:true,orderId:entry?.orderId??null};
    let entryPrice=finite(entry?.avgPrice)>0?finite(entry.avgPrice):null;
    if(entryPrice===null){try{const q=await transport._fetchJson('GET','/fapi/v1/order',{params:{symbol,origClientOrderId:('T3E'+id).slice(0,36)},credentials:creds,signed:true});if(finite(q?.avgPrice)>0)entryPrice=finite(q.avgPrice);}catch{}}
    const actualFillPrice=entryPrice;
    if(entryPrice===null)entryPrice=price;
    // Levels at the real fill. SHORT keeps its structural stop, clamped into the 2%..8% band after slippage.
    let stopRaw,tpRaw;
    // R2544.68 ZİRVE-5 both sides: the zone stop stays; the target (liquidity, at least 1R) is re-measured from the real fill
    let z5Target=null;
    if(sig.soz){const p2=KESIF.sozPlan(entryPrice,sig.soz);stopRaw=p2.stopPrice;tpRaw=p2.tpPrice;}
    else if(sig.z5){stopRaw=pre.stopPrice;const s=side==='LONG'?1-stopRaw/entryPrice:stopRaw/entryPrice-1;z5Target=s>0?z5Lib.target(entryPrice,stopRaw,finite(sig.zone.liquidity),side==='LONG'):{tpPrice:pre.tpPrice,targetR:pre.targetR};tpRaw=z5Target.tpPrice;}
    else if(sig.v2){
      // the structural stop stays where the 5m structure is; R targets are re-measured from the real fill
      stopRaw=pre.stopPrice;
      const s=side==='LONG'?1-stopRaw/entryPrice:stopRaw/entryPrice-1;
      if(!(s>0))tpRaw=pre.tpPrice;
      else if(side==='LONG')tpRaw=pre.zone?pre.tpPrice:entryPrice*(1+cfg.early.noZoneTargetR*s);
      else tpRaw=entryPrice*(1-cfg.top.targetR*s);
    }
    else if(side==='LONG'){stopRaw=entryPrice*(1-sig.stopPct);tpRaw=entryPrice*(1+sig.tpPct);}
    else{stopRaw=Math.min(entryPrice*(1+sig.maxStopPct),Math.max(entryPrice*(1+sig.minStopPct),finite(sig.stopRef)));tpRaw=entryPrice*(1-sig.tpPct);}
    const stopPrice=burstTickPrice(stopRaw,f.tickSize,side==='LONG'?'down':'up'),tpPrice=burstTickPrice(tpRaw,f.tickSize,side==='LONG'?'down':'up');
    const stop=await transport.placeRunnerStop({symbol,side,hedgeMode:hedge,quantity:executed,triggerPrice:stopPrice,clientAlgoId:('T3S'+id).slice(0,36),credentials:creds});
    if(!stop.ok){
      const emergency=await top3CloseMarket({id,symbol,side,hedge,quantity:executed,exitAttempts:0},executed);
      try{store.journal('TOP3_ENTRY_ABORTED',symbol,{id,side,rule:sig.rule,reason:'TOP3_STOP_PROTECTION_FAILED',stop,emergency});}catch{}
      return {ok:false,orderPlaced:true,emergencyClose:emergency,reason:'TOP3_STOP_PROTECTION_FAILED'};
    }
    const tp=await transport.placeTakeProfit({symbol,side,hedgeMode:hedge,quantity:executed,triggerPrice:tpPrice,clientAlgoId:('T3T'+id).slice(0,36),credentials:creds});
    // R2544.69 kâr koruma: a reduce-only take-profit for `share` of the lot at +atR (TEST = paper exchange, LIVE = Binance, same call);
    // when it fills top3Manage moves the rest's stop to break-even + fees and re-places the target for the rest.
    const part=await top3PlacePartial({sig,side,symbol,hedge,executed,entryPrice,stopPrice,tpPrice,f,id,creds,cfg});
    const a={id,symbol,side,rule:sig.rule,initialQuantity:executed,part,lotStep:f.lotStep,mode:testModeNow()?'TEST':'LIVE',hedge,quantity:executed,entryPrice,stopPrice,tpPrice,stopPct:Number((Math.abs(entryPrice-stopPrice)/entryPrice).toFixed(5)),
      stopAlgoId:stop.algoId,tpAlgoId:tp.ok?tp.algoId:null,tpOnExchange:tp.ok===true,leverage,leverageBy:ctx.leverageBy||"AYAR",marginQuote:Number(margin.toFixed(4)),startedAt,openedAt:clock(),deadline:clock()+sig.maxHoldMs,
      jev:top3Lib.entryJevReview(jev,ctx.entryFeatures?.jevVote),jevMode:cfg.jevMode===true,exitAttempts:0,
      signalKind:ctx.signalKind||'FRESH',lastCounted:ctx.lastCounted||null,entryFeatures:ctx.entryFeatures||null,sampleMfePct:0,sampleMaePct:0,
      ...(sig.v2?{rulesVersion:2,tickSize:f.tickSize,riskPct:cfg.riskPct,riskQuote,notional:Number((executed*entryPrice).toFixed(4)),level:finite(sig.v2.level),zone:finite(pre.zone),top:finite(sig.v2.top),targetR:finite(pre.targetR)}:{}),
      ...(sig.z5?{lane:'ZIRVE5',strategy:z5Lib.setupFor(side),tickSize:f.tickSize,riskQuote,notional:Number((executed*entryPrice).toFixed(4)),targetR:finite(z5Target?.targetR),level:finite(sig.zone.equilibrium),top:finite(sig.zone.top),
        z5zone:{side,top:sig.zone.top,bottom:sig.zone.bottom,equilibrium:sig.zone.equilibrium,liquidity:finite(sig.zone.liquidity),zoneAt:sig.zone.zoneAt,confirmAt:sig.zone.confirmAt??null,confirm:sig.zone.confirm||null}}:{}),
      ...(sig.soz?{lane:'KESIF',strategy:KESIF.SOZ.name,kesif:{model:sig.soz.model,weak:typeof sig.soz.weak==='boolean'?sig.soz.weak:null,forecastId:sig.soz.forecastId||null,round:sig.soz.round||null,record:sig.soz.record||null},tickSize:f.tickSize,riskQuote,notional:Number((executed*entryPrice).toFixed(4)),targetR:finite(KESIF.sozPlan(entryPrice,sig.soz).targetR)}:{})};
    a.requestedMarginQuote=margin;a.plannedMarginQuote=quantity*price/leverage;a.filledMarginQuote=actualFillPrice===null?null:executed*actualFillPrice/leverage;
    top3State.active[id]=a;saveTop3State();
    try{candidateStream.ensureSymbol?.(symbol);}catch{}
    try{store.journal(sig.z5?'ZIRVE5_ENTRY':sig.soz?'KESIF_SOZ_ENTRY':'TOP3_ENTRY',symbol,{...a,version:sig.z5?z5Lib.ZIRVE5_VERSION:sig.soz?KESIF.KESIF_VERSION:top3Lib.TOP3_VERSION,why:top3Why(a),tpError:tp.ok?null:tp.reason||null});}catch{}
    if(top3RecordOpened(a,'ENTRY'))saveTop3State();
    return {ok:true,orderPlaced:true,active:a};
  }
  // R2544.69: the partial plan of a lane (İlk 3: top3 config `partial`; ZİRVE-5: its own switches). v1 İlk 3 lots: none.
  function top3PartialCfg(sig,cfg){
    if(sig?.z5){const z=sig.z5cfg||{};return {enabled:z.partialEnabled===true,atR:finite(z.partAtR)??1,share:finite(z.partShare)??0.5,beFee:finite(z.partBeFee)??0.0012};}
    if(sig?.v2){const p=cfg?.partial||{};return {enabled:p.enabled===true,atR:finite(p.atR)??1,share:finite(p.share)??0.5,beFee:finite(p.beFee)??0.0012};}
    return {enabled:false};
  }
  async function top3PlacePartial({sig,side,symbol,hedge,executed,entryPrice,stopPrice,tpPrice,f,id,creds,cfg}){
    const p=top3PartialCfg(sig,cfg);if(!p.enabled)return null;
    const L=side==='LONG',s=L?1-stopPrice/entryPrice:stopPrice/entryPrice-1;
    if(!(s>0))return {skipped:'PART_STOP_INVALID'};
    const tpR=L?(tpPrice/entryPrice-1)/s:(1-tpPrice/entryPrice)/s;
    if(!(tpR>p.atR+0.05))return {skipped:'PART_TARGET_WITHIN_PART_R',tpR:Number(tpR.toFixed(3))};      // target ~ at 1R: the target itself takes it
    const qty=burstFloor(executed*p.share,f.lotStep),rest=Number((executed-qty).toFixed(12));
    const price=burstTickPrice(entryPrice*(L?1+p.atR*s:1-p.atR*s),f.tickSize,L?'down':'up');
    if(!(qty>0&&rest>0)||qty<(f.minQty||0)||rest<(f.minQty||0)||(f.minNotional&&(qty*price<f.minNotional||rest*price<f.minNotional)))return {skipped:'PART_SIZE_TOO_SMALL',qty};
    const o=await transport.placeTakeProfit({symbol,side,hedgeMode:hedge,quantity:qty,triggerPrice:price,clientAlgoId:('T3P'+id).slice(0,36),credentials:creds});
    return {atR:p.atR,share:p.share,beFee:p.beFee,qty,rest,price,algoId:o.ok?o.algoId:null,onExchange:o.ok===true,error:o.ok?null:String(o.reason||'').slice(0,80),done:false,bePending:false};
  }
  // R2544.69: the partial filled (position smaller than the lot) -> rest: stop to break-even + fees, target re-placed for the rest.
  // Fallback when the partial order was refused: mark through the partial price -> close the share at market. Orders only while armed.
  async function top3ManagePartial(a,amt,mark,creds){
    const p=a.part;if(!p||p.skipped||p.bePending===false&&p.done&&p.beDone)return null;
    const held=Math.abs(amt),L=a.side==='LONG';
    if(!p.done&&held<=a.quantity-p.qty*0.5){p.done=true;p.filledAt=clock();p.restQty=held;p.bePending=true;a.quantity=held;
      try{store.journal(a.lane==='ZIRVE5'?'ZIRVE5_PARTIAL':'TOP3_PARTIAL',a.symbol,{id:a.id,side:a.side,price:p.price,qty:p.qty,rest:held,mark,how:p.onExchange?'EXCHANGE_ORDER':'MARKET_FALLBACK'});}catch{}}
    if(!p.done&&!p.onExchange&&mark>0&&(L?mark>=p.price:mark<=p.price)){
      if(!armedNow()){a.exitWaiting='PARTIAL_WAITING_ARM';return null;}
      const r=await top3CloseMarket(a,p.qty);if(!r.ok)try{store.journal('TOP3_PARTIAL_FAILED',a.symbol,{id:a.id,reason:r.reason});}catch{}
      return 'SOFT_PARTIAL';                                                    // the next tick sees the smaller position
    }
    if(!(p.done&&p.bePending))return null;
    if(!armedNow()){a.exitWaiting='PARTIAL_BE_WAITING_ARM';return null;}
    const tick=finite(a.tickSize)||0,bePx=burstTickPrice(a.entryPrice*(L?1+p.beFee:1-p.beFee),tick>0?tick:a.entryPrice*1e-6,L?'up':'down');
    // already back through break-even: close the rest now (a stop there would trigger at once / be refused)
    if(mark>0&&(L?mark<=bePx:mark>=bePx)){const r=await top3CloseMarket(a,a.quantity);if(r.ok){p.bePending=false;p.beDone=true;a.beMoved=true;a.initialStopPrice=a.initialStopPrice??a.stopPrice;a.stopPrice=bePx;a.closeAfterPartial={price:r.avgPrice,at:clock()};}return 'PART_REST_CLOSED';}
    const ns=await transport.placeRunnerStop({symbol:a.symbol,side:a.side,hedgeMode:a.hedge,quantity:a.quantity,triggerPrice:bePx,clientAlgoId:('T3Q'+a.id).slice(0,36),credentials:creds});
    if(!ns.ok){try{store.journal('TOP3_PARTIAL_BE_FAILED',a.symbol,{id:a.id,reason:ns.reason||null});}catch{}return null;}
    const oldStop=a.stopAlgoId;try{await transport.cancelAlgoOrder({algoId:oldStop,credentials:creds});}catch{}
    Object.assign(a,{beMoved:true,beAt:clock(),initialStopPrice:a.initialStopPrice??a.stopPrice,stopPrice:bePx,stopAlgoId:ns.algoId});
    if(a.tpAlgoId!==null&&a.tpAlgoId!==undefined){
      const nt=await transport.placeTakeProfit({symbol:a.symbol,side:a.side,hedgeMode:a.hedge,quantity:a.quantity,triggerPrice:a.tpPrice,clientAlgoId:('T3U'+a.id).slice(0,36),credentials:creds});
      if(nt.ok){const oldTp=a.tpAlgoId;try{await transport.cancelAlgoOrder({algoId:oldTp,credentials:creds});}catch{}a.tpAlgoId=nt.algoId;}
    }
    p.bePending=false;p.beDone=true;
    try{store.journal(a.lane==='ZIRVE5'?'ZIRVE5_PARTIAL_BE':'TOP3_PARTIAL_BE',a.symbol,{id:a.id,side:a.side,stopPrice:bePx,rest:a.quantity});}catch{}
    return 'PART_BE';
  }
  async function top3CloseMarket(a,qty){
    const creds=currentCredentials();a.exitAttempts=(a.exitAttempts||0)+1;
    const params={symbol:a.symbol,side:a.side==='LONG'?'SELL':'BUY',positionSide:a.hedge?a.side:'BOTH',type:'MARKET',quantity:String(qty),newClientOrderId:('T3X'+a.exitAttempts+a.id).slice(0,36),newOrderRespType:'RESULT'};
    if(!a.hedge)params.reduceOnly='true';
    try{const o=await transport._fetchJson('POST','/fapi/v1/order',{credentials:creds,signed:true,params});return {ok:finite(o?.executedQty)>0,avgPrice:finite(o?.avgPrice)>0?finite(o.avgPrice):null,orderId:o?.orderId??null};}
    catch(e){return {ok:false,reason:String(e?.message||'TOP3_CLOSE_FAILED').slice(0,120)};}
  }
  // Exit fill of a lot that vanished: its closing-side trades since the entry order (VWAP price, last fill time).
  async function top3ExitFill(a,creds){
    try{
      const t0=Math.max(0,finite(a.startedAt)||finite(a.openedAt)||clock()),side=a.side==='LONG'?'SELL':'BUY';
      const rows=await transport._fetchJson('GET','/fapi/v1/userTrades',{params:{symbol:a.symbol,startTime:String(t0),endTime:String(clock()),limit:'100'},credentials:creds,signed:true});
      const xs=(Array.isArray(rows)?rows:[]).filter(x=>String(x?.side||'').toUpperCase()===side&&finite(x?.price)>0&&finite(x?.qty)>0&&finite(x?.time)>=t0);
      if(!xs.length)return null;
      const q=xs.reduce((s,x)=>s+finite(x.qty),0),px=xs.reduce((s,x)=>s+finite(x.price)*finite(x.qty),0)/q;
      return {price:Number(px.toPrecision(10)),time:Math.max(...xs.map(x=>finite(x.time))),qty:q};
    }catch{return null;}
  }
  // R2544.57: paper lots the core is about to close itself (STOP, TEST reset, switch to LIVE) are marked first, so the lane
  // books them as SYSTEM_CLOSE (cut short), never as a stop. Real (LIVE) lots are never closed by the core.
  function top3MarkSystemClose(reason){
    let n=0;for(const a of Object.values(top3State.active||{}))if(a&&a.mode==='TEST'&&!a.systemClose){a.systemClose={reason,at:clock()};n++;}
    if(n)saveTop3State();return n;
  }
  // R2544.71 (user 21.10: "açılan işlemlerin hepsini beyine yazmamız lazım ayrıca açık olan pozları beyine yaz"): every
  // ZİRVE-5 / İlk 3 lot is written to the brain (learning_events) when it opens - the close adds its lesson later. A lot
  // opened by an older build is written once on the next tick (BACKFILL). OPENED rows carry no outcome (never PnL samples).
  function top3RecordOpened(a,reason='ENTRY'){
    if(!a||a.brainOpenedAt||typeof store.recordLearning!=='function')return false;
    const z5=a.lane==='ZIRVE5';
    try{store.recordLearning(z5?'ZIRVE5_OPENED':'TOP3_OPENED',a.symbol,{v:1,id:a.id,symbol:a.symbol,side:a.side,setup:z5?(a.strategy||a.rule):'TOP3_'+(a.rule||''),rule:a.rule,
      strategy:z5?'ZİRVE-5 '+a.side:top3Lib.subOf(a.side).name,mode:a.mode,reason,entryPrice:a.entryPrice,stopPrice:finite(a.initialStopPrice)??a.stopPrice,tpPrice:a.tpPrice,
      targetR:finite(a.targetR),stopPct:finite(a.stopPct),leverage:a.leverage,marginQuote:a.marginQuote,quantity:a.quantity,notional:finite(a.notional),partial:a.part||null,
      jev:top3Lib.entryJevReview(a.jev,a.entryFeatures?.jevVote),jevMode:a.jevMode===true,openedAt:finite(a.openedAt)?new Date(a.openedAt).toISOString():null,why:top3Why(a),entryFeatures:a.entryFeatures||null,zone:a.z5zone||null,
      decision:'OPENED',outcomePct:null,authority:z5?'ZIRVE5_LANE_MEMORY':'TOP3_LANE_MEMORY'});}catch{return false;}
    a.brainOpenedAt=clock();return true;
  }
  function top3BackfillOpened(){
    let n=0;for(const a of Object.values(top3State.active||{}))if(a&&!a.brainOpenedAt&&top3RecordOpened(a,'BACKFILL'))n++;
    if(n)saveTop3State();return n;
  }
  // the open lots at a TEST pause (deploy): their state at that moment goes to the brain (mark, R so far, partial taken)
  async function top3OpenSnapshot(reason){
    const out=[];
    for(const a of Object.values(top3State.active||{})){
      if(!a)continue;top3RecordOpened(a,'BACKFILL');
      let mark=null;try{const p=await paperPrice(a.symbol);mark=finite(a.side==='LONG'?p?.bid:p?.ask);}catch{}
      const s0=finite(a.initialStopPrice)??finite(a.stopPrice),R=s0!==null?Math.abs(a.entryPrice-s0):null,sg=a.side==='LONG'?1:-1;
      const row={v:1,id:a.id,symbol:a.symbol,side:a.side,setup:a.lane==='ZIRVE5'?(a.strategy||a.rule):'TOP3_'+(a.rule||''),rule:a.rule,mode:a.mode,reason,entryPrice:a.entryPrice,
        initialStopPrice:s0,stopPrice:a.stopPrice,tpPrice:a.tpPrice,mark,unrealizedR:mark!==null&&R>0?Number((sg*(mark-a.entryPrice)/R).toFixed(3)):null,
        partialTaken:a.part?.done===true,breakEven:a.beMoved===true,openedAt:finite(a.openedAt)?new Date(a.openedAt).toISOString():null,
        at:new Date(clock()).toISOString(),decision:'OPEN_AT_PAUSE',outcomePct:null,keptOpen:true};
      try{store.recordLearning?.(a.lane==='ZIRVE5'?'ZIRVE5_OPEN_SNAPSHOT':'TOP3_OPEN_SNAPSHOT',a.symbol,row);}catch{}
      try{store.journal('LOT_OPEN_SNAPSHOT',a.symbol,row);}catch{}
      out.push(row);
    }
    saveTop3State();return out;
  }
  function top3Finish(a,{exitReason,exitPrice=null,closedAt=null,noIncome=false}){
    delete top3State.active[a.id];
    const closed={...a,exitReason,exitPrice,closedAt:finite(closedAt)||clock(),detectedAt:clock(),noIncome};
    if(!noIncome)top3State.pendingCloses.push(closed);
    top3State.recentCloses=[{id:a.id,symbol:a.symbol,side:a.side,rule:a.rule,exitReason,exitPrice,entryPrice:a.entryPrice,closedAt:closed.closedAt},...(top3State.recentCloses||[])].slice(0,20);
    try{store.journal('TOP3_CLOSED',a.symbol,closed);}catch{}
    saveTop3State();
    return closed;
  }
  async function top3Manage(){
    const list=Object.values(top3State.active||{});if(!list.length)return {active:0};
    const creds=currentCredentials();if(!credentialsReady(creds))return {active:list.length,reason:'BINANCE_CREDENTIALS_REQUIRED'};
    const top3Cfg=top3Lib.readTop3Config(root);
    const modeNow=testModeNow()?'TEST':'LIVE';
    let rows;try{await transport._syncServerTime();rows=await transport._fetchJson('GET','/fapi/v3/positionRisk',{credentials:creds,signed:true});}catch{rows=null;}
    if(!Array.isArray(rows))return {active:list.length,reason:'TOP3_POSITIONS_UNAVAILABLE'};
    for(const a of list){
      // A lot opened in the other trading mode lives on the other exchange (paper lots are closed by the mode switch).
      if(a.mode!==modeNow){top3Finish(a,{exitReason:'TRADING_MODE_SWITCH',noIncome:true});continue;}
      const r=rows.find(x=>String(x?.symbol||'').toUpperCase()===a.symbol&&Math.abs(finite(x?.positionAmt)||0)>0&&(!a.hedge||String(x?.positionSide||'').toUpperCase()===a.side));
      const amt=finite(r?.positionAmt),held=amt!==null&&(a.side==='LONG'?amt>0:amt<0);
      if(!held){
        let exitReason='TOP3_EXCHANGE_EXIT',exitPrice=null,closedAt=null;
        try{
          const al=await transport._fetchJson('GET','/fapi/v1/allAlgoOrders',{params:{symbol:a.symbol,startTime:Math.max(0,a.startedAt-60000),endTime:clock()},credentials:creds,signed:true});
          const byId=id=>Array.isArray(al)?al.find(y=>String(y?.algoId)===String(id)):null,done=x=>['FINISHED','TRIGGERED'].includes(String(x?.algoStatus||'').toUpperCase());
          const st=byId(a.stopAlgoId),tp=a.tpAlgoId!=null?byId(a.tpAlgoId):null;
          if(done(tp)){exitReason='TOP3_TAKE_PROFIT';exitPrice=finite(tp.actualPrice);closedAt=finite(tp.updateTime);}
          else if(done(st)){exitReason=a.beMoved?'TOP3_BE_STOP':'TOP3_STOP';exitPrice=finite(st.actualPrice);closedAt=finite(st.updateTime);}
        }catch{}
        // R2544.57 (14.10 deploy STOP booked open lots as "stop"): neither own order filled -> the exit fill decides.
        // Closed by the core (STOP / TEST reset / switch) = SYSTEM_CLOSE; at or through the stop = stop; otherwise outside.
        // R2544.165: Binance's own liquidation / auto-deleveraging order closed it (12.11 PLAY was booked as 'external close' = the user's)
        if(exitReason==='TOP3_EXCHANGE_EXIT'&&a.mode==='LIVE'){try{const fo=await transport._fetchJson('GET','/fapi/v1/forceOrders',{params:{symbol:a.symbol,startTime:String(Math.max(0,(finite(a.startedAt)||finite(a.openedAt)||clock())-60000)),endTime:String(clock()),limit:'10'},credentials:creds,signed:true});
          if(Array.isArray(fo)&&fo.length){const x=fo[fo.length-1];exitReason=/ADL/i.test(String(x?.autoCloseType||''))?'TOP3_ADL':'TOP3_LIQUIDATED';exitPrice=finite(x?.avgPrice)||finite(x?.price)||null;closedAt=finite(x?.updateTime)||finite(x?.time)||null;}}catch{}}
        if(exitReason==='TOP3_EXCHANGE_EXIT'){
          const fill=await top3ExitFill(a,creds);
          if(fill){exitPrice=fill.price;closedAt=fill.time;}
          if(a.systemClose)exitReason='TOP3_SYSTEM_CLOSE';
          else if(fill&&finite(a.stopPrice)>0)exitReason=(a.side==='LONG'?fill.price<=a.stopPrice*1.001:fill.price>=a.stopPrice*0.999)?(a.beMoved?'TOP3_BE_STOP':'TOP3_STOP'):'TOP3_EXTERNAL_CLOSE';
        }
        for(const id of [a.stopAlgoId,a.tpAlgoId,a.part&&!a.part.done?a.part.algoId:null])if(id!==null&&id!==undefined)try{await transport.cancelAlgoOrder({algoId:id,credentials:creds});}catch{}
        top3Finish(a,{exitReason,exitPrice,closedAt:closedAt&&closedAt<=clock()?closedAt:null});continue;
      }
      const mark=finite(r.markPrice);a.lastMark=mark;a.checkedAt=clock();
      if(a.deskOrder){const dx=await deskExecute(a,amt,mark,creds);if(dx==='CLOSED')continue;} // R2544.89 kurul yetkiliyse masanın azaltan emri
      if(mark>0&&a.entryPrice>0){const fav=a.side==='LONG'?mark/a.entryPrice-1:1-mark/a.entryPrice;a.sampleMfePct=Math.max(finite(a.sampleMfePct)??0,fav);a.sampleMaePct=Math.min(finite(a.sampleMaePct)??0,fav);
        // R2544.128 (04.11: the open card's chart was flat - it drew only the desk's 30-min looks): one R point a minute from the same mark (R from the ENTRY stop);
        // at most 360 points (every second one is dropped when full, the shape is kept)
        const risk=Math.abs(a.entryPrice-(finite(a.initialStopPrice)??finite(a.stopPrice)??a.entryPrice));
        if(risk>0){const now=clock(),lp=Array.isArray(a.livePath)?a.livePath:(a.livePath=[]),lastT=lp.length?lp[lp.length-1][0]:0;
          if(now-lastT>=60000){lp.push([now,Number(((a.side==='LONG'?mark-a.entryPrice:a.entryPrice-mark)/risk).toFixed(3))]);if(lp.length>360)a.livePath=lp.filter((_,i)=>i%2===0||i===lp.length-1);}}}
      // R2544.69 kâr koruma (partial take + break-even for the rest)
      if(a.part&&!a.part.skipped){const pr=await top3ManagePartial(a,amt,mark,creds);if(pr==='PART_REST_CLOSED'){
        for(const id of [a.stopAlgoId,a.tpAlgoId])if(id!==null&&id!==undefined)try{await transport.cancelAlgoOrder({algoId:id,credentials:creds});}catch{}
        top3Finish(a,{exitReason:'TOP3_BE_STOP',exitPrice:a.closeAfterPartial?.price??null});continue;}}
      // R2544.58 (user 13.10: "kârdayken sinyal geçersizse TP'yi bekleyecek mi?"): a v2 lot that reached beAtR moves its
      // exchange stop to break-even (+0.1 % for fees). New stop first, then the old one is cancelled; orders only while armed.
      // R2544.69: not while a partial plan is live (the partial moves the rest to break-even after taking its share).
      if(a.rulesVersion===2&&!a.beMoved&&!(a.part&&!a.part.skipped)&&mark>0&&armedNow()){
        const R2=a.side==='LONG'?top3Cfg.early:top3Cfg.top,be=finite(R2?.beAtR),s=finite(a.stopPct);
        const fav=a.side==='LONG'?mark/a.entryPrice-1:1-mark/a.entryPrice;
        if(be>0&&s>0&&fav>=be*s){
          const tick=finite(a.tickSize)||0,bePx=burstTickPrice(a.entryPrice*(a.side==='LONG'?1.001:0.999),tick>0?tick:a.entryPrice*1e-6,a.side==='LONG'?'up':'down');
          const ns=await transport.placeRunnerStop({symbol:a.symbol,side:a.side,hedgeMode:a.hedge,quantity:a.quantity,triggerPrice:bePx,clientAlgoId:('T3B'+a.id).slice(0,36),credentials:creds});
          if(ns.ok){const old=a.stopAlgoId;try{await transport.cancelAlgoOrder({algoId:old,credentials:creds});}catch{}
            Object.assign(a,{beMoved:true,beAt:clock(),initialStopPrice:a.stopPrice,stopPrice:bePx,stopAlgoId:ns.algoId});
            try{store.journal('TOP3_BREAKEVEN',a.symbol,{id:a.id,side:a.side,stopPrice:bePx,initialStopPrice:a.initialStopPrice,mark});}catch{}}
          else try{store.journal('TOP3_BREAKEVEN_FAILED',a.symbol,{id:a.id,reason:ns.reason||null});}catch{}
        }
      }
      // Target fallback when the exchange refused the TAKE_PROFIT order; time exit after maxHoldH. Orders only while armed.
      const tpHit=!a.tpOnExchange&&mark>0&&(a.side==='LONG'?mark>=a.tpPrice:mark<=a.tpPrice);
      const timeUp=clock()>=a.deadline;
      if(!(tpHit||timeUp))continue;
      if(!armedNow()){a.exitWaiting=tpHit?'TP_WAITING_ARM':'TIME_EXIT_WAITING_ARM';continue;}
      const res=await top3CloseMarket(a,Math.min(Math.abs(amt),a.quantity));
      if(!res.ok){a.exitWaiting='CLOSE_FAILED:'+String(res.reason||'').slice(0,60);try{store.journal('TOP3_EXIT_FAILED',a.symbol,{id:a.id,reason:res.reason,tpHit,timeUp});}catch{}continue;}
      for(const id of [a.stopAlgoId,a.tpAlgoId,a.part&&!a.part.done?a.part.algoId:null])if(id!==null&&id!==undefined)try{await transport.cancelAlgoOrder({algoId:id,credentials:creds});}catch{}
      top3Finish(a,{exitReason:tpHit?'TOP3_TAKE_PROFIT_SOFT':'TOP3_TIME_EXIT',exitPrice:res.avgPrice});
    }
    saveTop3State();
    return {active:Object.keys(top3State.active).length};
  }
  // R2544.59_TOP3_TF: the v2 rules decide on closed 5m candles; closes were stamped 1h / HOURLY_CLOSE (Office showed
  // 'TOP3_HUNTER • 1h'). New closes carry 5m; stored v2 closes are shown as 5m (the journal itself is not rewritten).
  const TOP3_V2_SETUPS=new Set(['TOP3_LONG_EARLY_RETEST','TOP3_SHORT_TOP_BREAK']);
  function top3TfView(row){
    if(!row||row.tradeLane!=='TOP3_HUNTER')return row;
    let out=TOP3_V2_SETUPS.has(row.setup)&&row.originTF==='1h'?{...row,originTF:'5m',ownerTF:'5m'}:row;
    // R2544.62_TOP3_R_BASIS: closes after a break-even move were booked against the moved stop (risk ~0 -> CTR 42.6R,
    // SIREN 69.4R). Shown against the entry stop kept in the lane memory: R = net / (notional x entry stop %).
    const ls=(top3State.lessons||[]).find(l=>l&&l.id&&l.id===row.entryContext?.top3?.id),sp=finite(ls?.stopPct),n=finite(row.notional),net=finite(row.netPnl);
    if(sp>0&&n>0&&net!==null){const r=Number((net/(n*sp)).toFixed(4));if(finite(row.rMultiple)===null||Math.abs(r-row.rMultiple)>0.05)out={...out,rMultiple:r,riskQuote:Number((n*sp).toFixed(4)),stopDistancePct:Number((sp*100).toFixed(4)),rBasisRepaired:'ENTRY_STOP'};}
    return out;
  }
  function top3CloseRecord(c,inc,path=null){
    // R2544.62: risk is measured from the entry stop (initialStopPrice once the stop moved to break-even)
    // R2544.69: after a partial the lot quantity is the rest; risk / notional stay on the quantity that was opened
    const qty=finite(c.initialQuantity)??finite(c.quantity),entry=finite(c.entryPrice),stop=finite(c.initialStopPrice)??finite(c.stopPrice);
    const openedAt=finite(c.openedAt)||finite(c.closedAt)||clock(),closedAt=finite(c.closedAt)||clock();
    const notional=entry!==null&&qty!==null?Math.abs(entry*qty):null,riskQuote=entry!==null&&stop!==null&&qty!==null?Math.abs(entry-stop)*qty:null;
    const netPnl=inc?inc.net:null;
    const exitType={TOP3_STOP:'TOP3_STOP',TOP3_TAKE_PROFIT:'TOP3_TAKE_PROFIT',TOP3_TAKE_PROFIT_SOFT:'TOP3_TAKE_PROFIT',TOP3_TIME_EXIT:'TOP3_TIME_EXIT',TOP3_DESK_EXIT:'TOP3_DESK_EXIT',TOP3_USER_CLOSE:'TOP3_USER_CLOSE',TOP3_EXCHANGE_EXIT:'TOP3_STOP_OR_EXTERNAL',
      TOP3_SYSTEM_CLOSE:'TOP3_SYSTEM_CLOSE',TOP3_EXTERNAL_CLOSE:'TOP3_EXTERNAL_CLOSE',TOP3_BE_STOP:'TOP3_BE_STOP',TOP3_LIQUIDATED:'TOP3_LIQUIDATED',TOP3_ADL:'TOP3_ADL'}[c.exitReason]||'TOP3_OTHER_EXIT';
    // R2544.64: a ZİRVE-5 lot is booked under its own name (lane ZIRVE5, setup ZIRVE5_FIBO_SHORT, 15m) so TEST shows which
    // strategy made or lost money and learns per strategy
    const z5=c.lane==='ZIRVE5',lane=z5?'ZIRVE5':'TOP3_HUNTER',xt=z5?exitType.replace(/^TOP3_/,'ZIRVE5_'):exitType;
    const setup=z5?(/^ZIRVE5_FIBO_(LONG|SHORT)$/.test(String(c.rule))?c.rule:z5Lib.SETUP_SHORT):'TOP3_'+(c.rule||'RULE'),tf=z5?'15m':c.rulesVersion===2||c.lane==='KESIF'||TOP3_V2_SETUPS.has(setup)?'5m':'1h';
    const ver=z5?z5Lib.ZIRVE5_VERSION:top3Lib.TOP3_VERSION;
    return {side:c.side,setup,originTF:tf,ownerTF:tf,tradeLane:lane,entryPrice:entry,stopPrice:stop,...(c.beMoved?{finalStopPrice:finite(c.stopPrice)}:{}),takeProfit1:finite(c.tpPrice),quantity:qty,notional,riskQuote,
      initialQuantity:qty,remainingQuantityAtClose:0,riskBasis:'TOP3_ENTRY_STOP',partial:c.part?(c.part.skipped?{skipped:c.part.skipped}:{atR:c.part.atR,share:c.part.share,qty:c.part.qty,price:c.part.price,taken:c.part.done===true,filledAt:c.part.filledAt??null,restToBreakEven:c.part.beDone===true,onExchange:c.part.onExchange===true}):null,stopDistancePct:entry&&stop?Number((Math.abs(entry-stop)/entry*100).toFixed(4)):null,
      exitBy:z5?'ZIRVE5_MANAGER':'TOP3_MANAGER',realizedPnl:inc?inc.realized:null,commission:inc?inc.commission:null,funding:inc?inc.funding:null,netPnl,
      outcomePct:netPnl!==null&&notional>0?netPnl/notional*100:null,rMultiple:netPnl!==null&&riskQuote>0?netPnl/riskQuote:null,
      exitType:xt,exitEvidenceVersion:ver,openedAt:new Date(openedAt).toISOString(),closedAt:new Date(closedAt).toISOString(),holdMinutes:Math.round((closedAt-openedAt)/60000),
      entryContext:{why:top3Why(c),setup,setupFamily:z5?'ZIRVE5':'TOP3',entryTiming:z5?(c.z5zone?.confirmAt?'ZONE_VOLUME_CONFIRMATION':'ZONE_EQUILIBRIUM_TOUCH'):tf==='5m'?'CLOSED_5M':'HOURLY_CLOSE',lane,releaseContract:ver,strategyVersion:ver,source:z5?'ZIRVE5':'TOP3',
        ...(z5?{zirve5:{zone:c.z5zone||null,rank:finite(c.entryFeatures?.rank),range24:finite(c.entryFeatures?.range24),targetR:finite(c.targetR)}}:{}),
        top3:{id:c.id,rule:c.rule||null,signalKind:c.signalKind||'UNLABELED',leverage:finite(c.leverage),marginQuote:finite(c.marginQuote),tpPrice:finite(c.tpPrice),exitPrice:finite(c.exitPrice),jevMode:c.jevMode===true,jev:c.jev||null,
          closedBy:c.systemClose?.reason||null,
          entryFeatures:c.entryFeatures||null,mfePct:path?Number(path.mfePct.toFixed(4)):finite(c.sampleMfePct),maePct:path?Number(path.maePct.toFixed(4)):finite(c.sampleMaePct),pathSource:path?'5m':'SAMPLES_30S'}},
      eventId:(z5?'ZIRVE5:':'TOP3:')+c.id,closeBusinessKey:(z5?'ZIRVE5:':'TOP3:')+c.id,incomeAvailable:inc!==null,learningAuthority:z5?'EXCLUDED_ZIRVE5_LANE':'EXCLUDED_TOP3_LANE'};
  }
  async function top3FinalizeCloses(){
    if(!top3State.pendingCloses?.length)return [];
    const creds=currentCredentials();if(!credentialsReady(creds))return [];
    const done=[];
    for(const c of [...top3State.pendingCloses]){
      const closedAt=finite(c.closedAt)||clock();
      if(clock()-closedAt<5000)continue;
      // A close from the other trading mode cannot be booked here (its income lives on the other exchange).
      if((c.mode||'TEST')!==(testModeNow()?'TEST':'LIVE')){const i=top3State.pendingCloses.indexOf(c);if(i>=0)top3State.pendingCloses.splice(i,1);try{store.journal('TOP3_CLOSE_UNBOOKED',c.symbol,{id:c.id,mode:c.mode,reason:'TRADING_MODE_SWITCH'});}catch{}continue;}
      const inc=await positionIncome(c.symbol,Math.max(0,(finite(c.startedAt)||finite(c.openedAt)||closedAt)-2000),Math.min(clock(),Math.max(closedAt,finite(c.detectedAt)||closedAt)+2000),creds);
      if(!inc&&clock()-closedAt<10*60000)continue;
      const i=top3State.pendingCloses.indexOf(c);if(i>=0)top3State.pendingCloses.splice(i,1);
      let path=null;
      try{const t0=finite(c.openedAt)||closedAt,k5=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:c.symbol,interval:'5m',startTime:String(Math.floor(t0/300000)*300000),endTime:String(closedAt),limit:'320'}});
        path=top3Lib.excursions(c.side,c.entryPrice,Array.isArray(k5)?k5.map(r=>[Number(r[0]),Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4])]):[]);}catch{path=null;}
      const record=top3CloseRecord(c,inc,path);
      // a close the store cannot book (e.g. a non-[A-Z0-9] symbol) is still learned and reported, never lost
      let booked=false;
      try{booked=appendClosedOnce(c.symbol,record);if(booked)done.push({symbol:c.symbol,...record});}
      catch(e){try{store.journal('TOP3_CLOSE_UNBOOKED',null,{symbol:String(c.symbol||'').slice(0,40),id:c.id,netPnl:record.netPnl,rMultiple:record.rMultiple,exitType:record.exitType,reason:String(e?.message||e).slice(0,80)});}catch{}}
      if(c.lane==='ZIRVE5'){
        // R2544.64: ZİRVE-5 learns in its own memory (never mixed into İlk 3's lessons)
        const z=z5State(),lesson={...top3Lib.buildLesson(c,record,path),...(c.desk?{desk:{decisions:c.desk.decisions||[],plan:c.desk.plan||DESK.planOf(c)}}:{}),lane:'ZIRVE5',setup:/^ZIRVE5_FIBO_(LONG|SHORT)$/.test(String(c.rule))?c.rule:z5Lib.SETUP_SHORT,side:c.side,zone:c.z5zone||null,rank:finite(c.entryFeatures?.rank)};
        humanCloseMark(lesson,c,record); // R2544.161
        if(!z.lessons.some(l=>l.id===lesson.id)){z.lessons.push(lesson);if(z.lessons.length>500)z.lessons=z.lessons.slice(-500);}
        try{store.journal('ZIRVE5_LESSON',c.symbol,lesson);}catch{}
        try{store.recordLearning?.('ZIRVE5_LESSON',c.symbol,{...lesson,outcomePct:lesson.resultPct!==null?lesson.resultPct*100:null,authority:'ZIRVE5_LANE_MEMORY'});}catch{}
      }
      else if(booked||!top3State.lessons.some(l=>l.id===c.id)){
        const lesson=top3Lib.buildLesson(c,record,path);if(c.desk)lesson.desk={decisions:c.desk.decisions||[],plan:c.desk.plan||DESK.planOf(c)}; // R2544.84
        humanCloseMark(lesson,c,record); // R2544.161
        if(!top3State.lessons.some(l=>l.id===lesson.id)){top3State.lessons.push(lesson);if(top3State.lessons.length>500)top3State.lessons=top3State.lessons.slice(-500);}
        try{store.journal('TOP3_LESSON',c.symbol,lesson);}catch{}
        try{store.recordLearning?.('TOP3_LESSON',c.symbol,{...lesson,setup:'TOP3_'+(c.rule||''),outcomePct:lesson.resultPct!==null?lesson.resultPct*100:null,authority:'TOP3_LANE_MEMORY'});}catch{}
      }
      const rc=(top3State.recentCloses||[]).find(x=>x.id===c.id);if(rc){rc.netPnl=record.netPnl;rc.rMultiple=record.rMultiple;}
    }
    // a close left pending by an older build (deploy STOP before it was booked) gets the same repair as on load
    {const rep=top3Lib.repairLessons(top3State.lessons);if(rep.repaired)top3State.lessons=rep.lessons;}
    saveTop3State();
    return done;
  }
  // R2544.56 24 h TEST window (user 13.10.2026): pressing AÇ in TEST starts 24 h; when it ends the lane takes no new entry
  // and stops scanning (open lots keep their own stop/target/24 h exit); "Yeni 24 saat başlat" starts another 24 h.
  // A lane that was already on when this build is deployed starts its window on the first tick.
  const TOP3_WINDOW_MS=24*TOP3_HOUR;
  function top3StartWindow(source){
    const now=clock();top3State.window={id:'w'+now,startedAt:now,endsAt:now+TOP3_WINDOW_MS,source,scans:0,okScans:0,signals:0,entries:0,rulesVersion:top3Lib.readTop3Config(root).rulesVersion};
    top3State.lastScanHour=null;top3State.retryAt=null;saveTop3State();
    try{store.journal('TOP3_TEST_WINDOW_START',null,{...top3State.window});}catch{}
    return top3State.window;
  }
  function top3WindowView(now=clock()){
    const w=top3State.window;if(!w)return null;
    return {...w,startedAtIso:new Date(w.startedAt).toISOString(),endsAtIso:new Date(w.endsAt).toISOString(),elapsedH:Number(((Math.min(now,w.endsAt)-w.startedAt)/TOP3_HOUR).toFixed(1)),
      remainingMin:Math.max(0,Math.round((w.endsAt-now)/60000)),done:now>=w.endsAt};
  }
  async function top3Tick(){
    // R2544.374: açık ya da kapanışı yazılacak işlem yoksa İlk 3, Goxel, KEŞİF ve masa birlikte durur
    if(yalnizFibo()&&!Object.keys(top3State.active||{}).length&&!(top3State.pendingCloses||[]).length){top3State.lastGate='YALNIZ_FIBO_HACIM';return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'};}
    if(top3Busy)return {ok:true,skipped:true,reason:'TOP3_BUSY'};top3Busy=true;
    try{
      let managed=null;try{managed=await top3Manage();}catch(e){managed={error:String(e?.message||e).slice(0,120)};}
      try{await top3FinalizeCloses();}catch{/* reporting only */}
      try{top3BackfillOpened();}catch{}
      try{await lessonIndBackfillTick();}catch{}
      try{await lessonAutopsyTick();}catch{} // R2544.80
      if(!deskBusy)positionDeskTick().catch(()=>{}); // R2544.84 gölge pozisyon masası (taramayı bekletmez)
      const cfg=top3Lib.readTop3Config(root);
      if(cfg.enabled!==true){top3State.lastGate='TOP3_DISABLED';return {ok:true,skipped:true,reason:'TOP3_DISABLED',managed};}
      if(testModeNow()){
        if(!top3State.window)top3StartWindow('FIRST_RUN');
        // R2544.58: new rules = a new measured 24 h (v2 results never mix with the hourly v1 window)
        else if((top3State.window.rulesVersion||1)!==cfg.rulesVersion)top3StartWindow('RULES_V'+cfg.rulesVersion);
        const w=top3State.window;
        // R2544.82 (kullanıcı 26.10: "bugün hiç işleme giremedi"): pencere 25.10 20:35'te dolunca İlk 3 taramayı ve girişleri
        // durduruyordu; kullanıcı 26.10 09:27'de elle yeniden başlatana kadar ~13 sa hiç işlem aranmadı. TEST = CANLI (canlıda pencere yok):
        // pencere artık yalnız 24 sa'lik ölçüm bloğudur - dolunca sonuçları yazılır, yenisi KENDİLİĞİNDEN açılır, tarama hiç durmaz.
        if(clock()>=w.endsAt){
          if(!w.doneAt){w.doneAt=clock();try{store.journal('TOP3_TEST_WINDOW_DONE',null,{...w,autoRoll:true});}catch{}}
          top3StartWindow('AUTO_ROLL');
        }
      }
      const gate=top3Gate(cfg);top3State.lastGate=gate.ok?'OPEN':gate.reason;
      let now=clock();const hour=Math.floor(now/TOP3_HOUR)*TOP3_HOUR;
      // R2544.58 v2: one pass per closed 5m candle, >= 8 s after it closed
      let v2=null;
      if(cfg.rulesVersion===2){
        // R2544.108: duraklama sırasında saklanan taze sinyaller kapı açılınca girilir; 5 dk geçenler düşer (kayıtlı)
        if(Array.isArray(top3State.v2Held)&&top3State.v2Held.length&&(gate.ok||top3State.v2Held.some(h=>clock()>h.heldUntil))){
          const held=top3State.v2Held,fresh=held.filter(h=>clock()<=h.heldUntil);
          for(const h of held.filter(h=>clock()>h.heldUntil))try{store.journal('TOP3_SIGNAL_EXPIRED',h.symbol,{side:h.side,rule:h.rule,bar:new Date(h.heldBar).toISOString(),reason:'HELD_5M_EXPIRED'});}catch{}
          top3State.v2Held=gate.ok?[]:fresh;
          if(gate.ok&&fresh.length){const o={at:new Date(clock()).toISOString(),bar:new Date(fresh[0].heldBar).toISOString(),held:true,signals:fresh,entries:[],errors:[]};
            await top3V2Enter(cfg,o,fresh[0].heldBar);try{store.journal('TOP3_HELD_ENTRY',null,{entries:o.entries});}catch{}
            top3State.lastHeld={at:o.at,entries:o.entries};}
          saveTop3State();now=clock();
        }
        const bar=Math.floor(now/top3Lib.M5)*top3Lib.M5-top3Lib.M5;
        if(now-(bar+top3Lib.M5)>=8000&&top3State.lastV2Bar!==bar){
          top3State.lastV2Bar=bar;
          const r=await top3V2Scan(cfg,gate,bar);
          {const w=top3State.window;if(w&&testModeNow()&&clock()<w.endsAt){w.scans++;if(r.checked>0)w.okScans++;w.signals+=r.signals.length;w.entries+=r.entries.filter(x=>x.opened).length;}}
          top3State.lastScan5={...r,signals:r.signals.map(x=>({symbol:x.symbol,side:x.side,rule:x.rule,level:finite(x.trig.level),levelName:x.trig.levelName||null,top:finite(x.trig.top),hl:finite(x.trig.hl),close:x.close})),nearMisses:r.nearMisses.slice(0,10),errors:r.errors.slice(0,10)};
          if(r.signals.length)top3State.recentSignals=[...r.signals.map(x=>({symbol:x.symbol,side:x.side,rule:x.rule,kind:'FRESH',candle:r.bar,level:finite(x.trig.level),top:finite(x.trig.top)})),...(top3State.recentSignals||[])].slice(0,30);
          saveTop3State();
          v2={bar:r.bar,signals:r.signals.length,entries:r.entries.filter(x=>x.opened).length};
          now=clock();
        }
      }
      if(now-hour<40000)return {ok:true,skipped:true,reason:'TOP3_WAIT_CANDLE_CLOSE',managed,v2};
      if(top3State.lastScanHour===hour)return {ok:true,skipped:true,reason:'TOP3_HOUR_DONE',managed,v2};
      if(now<(finite(top3State.retryAt)||0))return {ok:true,skipped:true,reason:'TOP3_RETRY_WAIT',managed,v2};
      top3State.lastScanHour=hour;saveTop3State();
      const scan=await top3Scan(cfg,hour,gate);
      // No ranking (market data unavailable): the hour is not used up; retry in 2 min while the candle is still the last closed.
      if(scan.ranked<50){top3State.lastScanHour=null;top3State.retryAt=clock()+120000;}else top3State.retryAt=null;
      {const w=top3State.window;if(cfg.rulesVersion===1&&w&&testModeNow()&&clock()<w.endsAt){w.scans++;if(scan.ranked>=50)w.okScans++;w.signals+=scan.signals.length;w.entries+=scan.entries.filter(x=>x.opened).length;}}
      top3State.lastScan={...scan,signals:scan.signals.map(({sig,f,...v})=>v),nearMisses:scan.nearMisses.slice(0,8),stale:scan.stale.slice(0,8)};
      top3State.recentSignals=[...scan.signals.map(({sig,f,...v})=>({...v,candle:scan.candle})),...(top3State.recentSignals||[])].slice(0,30);
      saveTop3State();
      return {ok:true,scanned:true,signals:scan.signals.length,entries:scan.entries.filter(x=>x.opened).length,managed,v2};
    }finally{top3Busy=false;goxelLiveTick().catch(()=>{});screenGateLoop();kesifTick().catch(()=>{});} // R2544.163 Goxel first, in his own loop // R2544.149 KEŞİF + İZ after the lane scan (the real lanes first; never waits for it)
  }
  // ===== R2544.68 ZİRVE-5 LONG + SHORT, FiboBuLL videosundaki kural (own name, own Office switches per side, own results/learning;
  // LIVE only with the user's liveEnabled + 'LIVE'). Every closed 15m candle (+8 s): market-wide top 5 by 24 h range (volume >= 20M)
  // and, per coin, zirve5.videoScan on the closed 15m candles: a top break gives a LONG zone, a dip break a SHORT zone (the chart's
  // fibo-zones.js drawing); the zone is entered only when a volume-backed strong candle in the trade direction CLOSES inside it
  // ("hacimli, güçlü, kaslı boğa"), at market right after that close, through the İlk 3 order path (paper exchange in TEST; stop
  // beyond the zone, target = the liquidity extreme, at least 1R, 24 h time exit). One try per zone, one lot per coin.
  // Lab equivalence (21.10): videoScan on the live 200-candle window finds exactly the lab's 152 confirmations on 4 coins.
  const z5State=()=>{const z=top3State.z5||(top3State.z5={});if(!z.armed||typeof z.armed!=='object')z.armed={};if(!Array.isArray(z.pending))z.pending=[];if(!Array.isArray(z.lessons))z.lessons=[];if(!Array.isArray(z.recent))z.recent=[];return z;};
  let z5Busy=false,z5Tradable={at:0,set:null},z5CloseCache={at:0,rows:[]};
  function z5Gate(cfg){
    if(cfg.enabled!==true)return {ok:false,reason:'ZIRVE5_DISABLED'};
    if(cfg.longEnabled!==true&&cfg.shortEnabled!==true)return {ok:false,reason:'ZIRVE5_NO_SIDE'};
    if(!testModeNow()&&cfg.liveEnabled!==true)return {ok:false,reason:'ZIRVE5_LIVE_DISABLED'};
    if(!armedNow())return {ok:false,reason:'LIVE_NOT_ARMED'};
    // JEV mode: every entry needs JEV's approval; JEV not wired -> the lane takes no entry (fail closed)
    if(cfg.jevMode===true&&typeof zirve5Judge!=='function')return {ok:false,reason:'ZIRVE5_JEV_UNAVAILABLE'};
    return {ok:true,mode:testModeNow()?'TEST':'LIVE'};
  }
  const z5SideOn=(cfg,side)=>side==='LONG'?cfg.longEnabled===true:cfg.shortEnabled===true;
  async function z5Scan(cfg,bar){
    const z=z5State(),out={at:new Date(clock()).toISOString(),bar:new Date(bar).toISOString(),top:[],armed:0,signals:0,errors:[]};
    if(!z5Tradable.set||clock()-z5Tradable.at>6*TOP3_HOUR){
      try{const info=await transport._fetchJson('GET','/fapi/v1/exchangeInfo');z5Tradable={at:clock(),set:new Set((info?.symbols||[]).filter(x=>x?.contractType==='PERPETUAL'&&x?.quoteAsset==='USDT'&&x?.status==='TRADING').map(x=>x.symbol))};}
      catch{out.errors.push('EXCHANGE_INFO');}
    }
    let tick;try{tick=await transport._fetchJson('GET','/fapi/v1/ticker/24hr');}catch{out.errors.push('TICKER_24HR');return out;}
    const top=z5Lib.rankByRange(tick,cfg,z5Tradable.set),armed={},pending=[];
    for(const r of top){
      const row={symbol:r.symbol,rank:r.rank,range24:r.range,change24:r.change,zones:[],signals:[]};out.top.push(row);
      if(!top3SymbolOk(r.symbol))continue;
      let k;try{k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:r.symbol,interval:'15m',limit:'200'}});}catch{out.errors.push(r.symbol+':KLINES');continue;}
      const c=(Array.isArray(k)?k:[]).map(x=>({openTime:Number(x[0]),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),closeTime:Number(x[6]),quoteVolume:Number(x[7])})).filter(x=>x.openTime+z5Lib.M15<=clock());
      if(c.length<60||c.at(-1).openTime!==bar){out.errors.push(r.symbol+':BAR_MISSING');continue;}
      const v=z5Lib.videoScan(c,cfg);
      row.zones=v.waiting.map(x=>({side:x.side,top:x.top,bottom:x.bottom,equilibrium:x.equilibrium,zoneAt:x.zoneAt}));
      // R2544.74: every signal carries the 1 sa / 4 sa structure and the 5 dk confirmation (information only; two public reads per signal)
      for(const s of v.signals)s.mtf=await z5Mtf(r.symbol,bar,s,cfg);
      for(const s of v.signals)s.ind=await indInfoFor(r.symbol,'15m',bar+z5Lib.M15-1,s.side,c.at(-1).close,s.stopPrice,2*24*TOP3_HOUR); // R2544.79 yalnız bilgi
      row.signals=v.signals.map(x=>({side:x.side,confirm:x.confirm,sideOn:z5SideOn(cfg,x.side),mtf:x.mtf?{h1:x.mtf.h1?.trend??null,h4:x.mtf.h4?.trend??null,m5:x.mtf.m5?.confirmed===true?x.mtf.m5.minutesEarly:null,against1h:x.mtf.against1h,against4h:x.mtf.against4h}:null}));
      if(v.waiting.length)armed[r.symbol]=v.waiting.map(x=>({...x,rank:r.rank}));
      for(const s of v.signals)pending.push({...s,symbol:r.symbol,rank:r.rank,range24:r.range,change24:r.change,tail2:c.slice(-2).map(x=>[x.openTime,x.open,x.high,x.low,x.close,x.quoteVolume])});
      await new Promise(res=>setTimeout(res,40));
    }
    // a coin that left the top 5 is no longer watched (the lab entered only while the coin was in the top 5)
    z.armed=armed;z.pending=[...z.pending.filter(s=>s.held&&clock()-s.confirmAt<=5*60000&&!pending.some(p=>p.symbol===s.symbol&&p.side===s.side)),...pending];out.armed=Object.values(armed).reduce((a,x)=>a+x.length,0);out.signals=pending.length;
    return out;
  }
  // R2544.79 (kullanıcı 26.10 "önerilerini yap"): 4 indikatörün giriş anındaki bilgisi (VDPM 2R öncesi karşı seviye, VWOB karşı OB,
  // LTH trend, LRVP oturum). YALNIZ BİLGİ: hiçbir girişi engellemez/açmaz; derslere ve JEV'e gider, beynin çıkarım tablosunu doldurur.
  // 1000 kapanmış mum (ölçüm koduyla uyum: 600 mumda %96-100, 200 mumda %81-93); sinyal başına bir herkese açık okuma.
  async function indInfoFor(symbol,interval,endTime,side,entry,stop,session){
    try{
      const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval,endTime:String(endTime),limit:'1000'}});
      const rows=(Array.isArray(k)?k:[]).map(x=>[Number(x[0]),Number(x[1]),Number(x[2]),Number(x[3]),Number(x[4]),Number(x[7])]);
      return IND.infoAt(rows,side,entry,stop,{session});
    }catch(e){return {version:IND.IND_VERSION,ok:false,informationOnly:true,error:String(e?.message||e).slice(0,80)};}
  }
  async function top3IndFor(symbol,side,tr,k5,lvAt,cfg,bar){
    const close=k5.at(-1)?.[4],lv=lvAt(clock());
    const pl=side==='LONG'?top3Lib.earlyLongPlan(close,tr,lv,cfg):top3Lib.topShortPlan(close,tr,lv,cfg);
    if(!pl?.ok)return {version:IND.IND_VERSION,ok:false,informationOnly:true,reason:pl?.reason||'PLAN'};
    return indInfoFor(symbol,'5m',bar+top3Lib.M5-1,side,close,pl.stopPrice,12*TOP3_HOUR);
  }
  // R2544.79: bu sürümden önceki derslere indikatör bilgisi bir kez, giriş anındaki mumlarla eklenir (çıkarım tablosu hemen dolsun).
  // Her tick en çok 2 ders; sonra bir daha çalışmaz (top3State.indBackfill.done).
  let indBackfillBusy=false;
  async function lessonIndBackfillTick(){
    const st=top3State.indBackfill||(top3State.indBackfill={done:false,filled:0,failed:0});
    // R2544.83: an earlier pass skipped lessons whose info was written but FAILED (ind.ok false: stop out of range at the signal close);
    // one more pass for those, with the real entry price and stop
    if(st.done&&st.v!=='R2544.83'){st.done=false;st.v='R2544.83';}
    if(indBackfillBusy)return null;
    // R2544.83: lots that are open now and lack info (ind failed at the signal close) - once each, with the real entry and stop
    // and the 5m candles / BTC of the entry moment. Info only: orders, stop and target are not touched.
    const openLots=Object.values(top3State.active||{}).filter(a=>a&&!['ZIRVE5','KESIF'].includes(a.lane)&&top3Lib.CAT_BUCKETS[a.rule]&&!a.entryFeatures?.ind?.ok&&!a.info83Tried&&finite(a.openedAt)>0);
    if(openLots.length){indBackfillBusy=true;try{
      const a=openLots[0];a.info83Tried=true;const M=top3Lib.M5,end=Math.floor((finite(a.openedAt)-8000)/M)*M-1;
      let tail=[],btc=[];try{tail=(await k5Window(a.symbol,end-6*M+1,end)).slice(-6);btc=(await k5Window('BTCUSDT',end-12*M+1,end)).slice(-12);}catch{}
      const ef=a.entryFeatures||(a.entryFeatures={});
      if(!ef.entryCtx&&tail.length>=6){const e=finite(a.entryPrice),stp=finite(a.initialStopPrice)??finite(a.stopPrice);if(e>0&&stp>0)ef.entryCtx=AUTOPSY.entryContext(tail,a.side,e,stp,btc);}
      const r=await top3InfoAfterOpen(a,{interval:'5m',barEnd:end,session:12*TOP3_HOUR,lessons:top3State.lessons,rule:a.rule,tail:null});
      if(!r)saveTop3State();
      try{store.journal('TOP3_INFO_BACKFILL_OPEN',a.symbol,{ind:a.entryFeatures?.ind?.ok===true,entryCtx:!!a.entryFeatures?.entryCtx});}catch{}
      return {openLot:a.symbol};
    }finally{indBackfillBusy=false;}}
    if(st.done)return null;indBackfillBusy=true;
    try{
      const z=z5State(),pool=[...(top3State.lessons||[]),...(z.lessons||[])].filter(l=>l&&top3Lib.CAT_BUCKETS[l.rule]&&!l.features?.ind?.ok&&!l.indBackfillTried83);
      if(!pool.length){st.done=true;st.at=new Date(clock()).toISOString();saveTop3State();try{store.journal('LESSON_IND_BACKFILL_DONE',null,{filled:st.filled,failed:st.failed});}catch{}return {done:true};}
      for(const l of pool.slice(0,2)){
        l.indBackfillTried=true;l.indBackfillTried83=true;
        const z5=/^ZIRVE5_/.test(l.rule),e=finite(l.entryPrice),sp=finite(l.stopPct),t=finite(l.openedAt);
        if(!(e>0&&sp>0&&t>0)){st.failed++;continue;}
        const stop=l.side==='LONG'?e*(1-sp):e*(1+sp),M=z5?z5Lib.M15:top3Lib.M5,end=Math.floor((t-8000)/M)*M-1;
        const ind=await indInfoFor(l.symbol,z5?'15m':'5m',end,l.side,e,stop,z5?2*24*TOP3_HOUR:12*TOP3_HOUR);
        if(ind?.ok){l.features={...(l.features||{}),ind:{...ind,backfilled:true}};st.filled++;}else st.failed++;
      }
      saveTop3State();return {filled:st.filled,failed:st.failed};
    }finally{indBackfillBusy=false;}
  }
  // R2544.80 (kullanıcı 26.10: "zarar eden işlemlerde kesinlikle neden zarar ettiğini, kâr edenlerde nasıl kazandığını net çıkarım ...
  // tek düze bir beyin oluşmasın"): her kapanan İlk 3 v2 / ZİRVE-5 dersine OTOPSİ - girişten 3 sa önce -> çıkıştan 24 sa sonra 5 dk
  // mumlar ve aynı aralıkta BTC. Kapanıştan 30 dk sonra ön otopsi, 24 sa dolunca tam otopsi (yön doğru muydu). Tick başına en çok 2 ders.
  let autopsyBusy=false;
  async function k5Window(symbol,start,end){
    const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'5m',startTime:String(start),endTime:String(end),limit:'1000'}});
    return Array.isArray(k)?k:[];
  }
  async function lessonAutopsyTick(){
    if(autopsyBusy)return null;autopsyBusy=true;
    try{
      const now=clock(),z=z5State(),DAYMS=24*TOP3_HOUR;
      const deskCut=l=>(l?.desk?.decisions||[]).some(d=>d&&d.action!=='HOLD'&&d.authority===true&&!d.guard&&!d.downgraded);
      const due=l=>l&&top3Lib.CAT_BUCKETS[l.rule]&&finite(l.closedAt)&&finite(l.openedAt)&&((!l.autopsy&&(l.autopsyTries||0)<3&&now>=l.closedAt+30*60000)||(l.autopsy&&l.autopsy.ok&&!l.autopsy.complete&&(l.autopsyTries||0)<6&&now>=l.closedAt+DAYMS+10*60000)
        ||(l.autopsy&&l.autopsy.ok&&l.autopsy.complete&&l.autopsy.basis!=='PLAN'&&deskCut(l)&&(l.autopsyTries||0)<8)); // R2544.117: a desk-cut lesson done before this fix is redone once on the plan's result
      // R2544.132 BEYİN v2: every lesson (the old TEST ones too) is replayed once on its own 5m candles (24 h after the open) under each
      // management rule; up to 6 per pass, 3 tries each. Information for the playbook, the recall and Office - nothing changes by itself.
      let replayed=0;
      deskKarneApply(); // R2544.134: the desk seats follow the measured karne (refreshed on every pass, cheap)
      // R2544.134: a lesson replayed by R2544.132 (no entry bar, no vote truths) is replayed once more (3 tries)
      const rpDue=l=>l&&l.replay?.version!==RP_VERSION&&(l.rpTries134||0)<3&&finite(l.openedAt)&&finite(l.entryPrice)>0&&finite(l.stopPct)>0&&finite(l.targetPct)>0&&now>=l.openedAt+DAYMS+10*60000;
      for(const l of [...(top3State.lessons||[]),...(z.lessons||[])].filter(rpDue).sort((a,b)=>a.openedAt-b.openedAt).slice(0,6)){
        l.rpTries134=(l.rpTries134||0)+1;
        try{const k=await k5Window(l.symbol,Math.floor(l.openedAt/top3Lib.M5)*top3Lib.M5,l.openedAt+DAYMS+top3Lib.M5),tr={side:l.side,entryPrice:l.entryPrice,stopPct:l.stopPct,targetPct:l.targetPct,openedAt:l.openedAt};
          const rr=AUTOPSY.replayAll(tr,k);
          if(rr.PLAN&&rr.KK2){l.replay={version:RP_VERSION,at:now,R:rr,votes:AUTOPSY.replayVotes(tr,k,l.desk?.decisions||[])};replayed++;}}catch{}
      }
      if(replayed){saveTop3State();deskKarneApply();}
      const pool=[...(top3State.lessons||[]),...(z.lessons||[])].filter(due).sort((a,b)=>a.closedAt-b.closedAt).slice(0,2);
      if(!pool.length)return replayed?{replayed}:null;
      for(const l of pool){
        l.autopsyTries=(l.autopsyTries||0)+1;
        try{
          const start=Math.floor(l.openedAt/top3Lib.M5)*top3Lib.M5-3*TOP3_HOUR,end=Math.min(now,l.closedAt+DAYMS+top3Lib.M5);
          // R2544.117: a trade the desk cut (an executed, authorised reducing order) is judged on the plan's own result; real R stays the P&L
          const k5w=await k5Window(l.symbol,start,end),deskActed=(l.desk?.decisions||[]).some(d=>d&&d.action!=='HOLD'&&d.authority===true&&!d.guard&&!d.downgraded);
          let planR=null;if(deskActed){try{const cf=DESK.counterfactual(l.desk,k5w);if(cf?.ok&&finite(cf.ruleR)!==null)planR=cf.ruleR;}catch{}}
          const a=AUTOPSY.autopsy(l,k5w,await k5Window('BTCUSDT',start,end),{now,planR});
          if(a.ok&&a.complete&&l.desk?.decisions?.length&&!l.desk.cf)try{l.desk.cf=DESK.counterfactual(l.desk,k5w);store.journal('POSITION_DESK_COUNTERFACTUAL',l.symbol,{id:l.id,rule:l.rule,...l.desk.cf});}catch{} // R2544.84
          if(!l.exitFacts)try{const kx=await k5Window(l.symbol,l.closedAt-14*TOP3_HOUR,l.closedAt+top3Lib.M5);let k15x=[];try{const q=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:l.symbol,interval:'15m',endTime:String(l.closedAt),limit:'80'}});k15x=Array.isArray(q)?q:[];}catch{}
            const ef2=TB.exitFacts(kx,l.closedAt,l.side,l.entryPrice,finite(l.desk?.plan?.stop)??(l.side==='LONG'?l.entryPrice*(1-l.stopPct):l.entryPrice*(1+l.stopPct)),k15x);if(ef2)l.exitFacts=ef2;}catch{} // R2544.118 the chart at the exit
          if(a.ok){l.autopsy=a;if(a.complete)try{store.journal('LESSON_AUTOPSY',l.symbol,{id:l.id,rule:l.rule,mode:l.mode,R:l.rMultiple,outcome:a.outcome,direction:a.direction,causes:a.causes,factors:a.factors,text:a.text,version:a.version});}catch{}}
        }catch{}
      }
      saveTop3State();return {done:pool.length};
    }finally{autopsyBusy=false;}
  }
  // girişte bilinen bağlam (son 30 dk koşusu, BTC son 1 sa) - benzer durum araması için; BTC 5 dk bir dakika önbellekte
  let btcEntryCache={at:0,rows:null};
  async function btc5Recent(){
    if(btcEntryCache.rows&&clock()-btcEntryCache.at<60000)return btcEntryCache.rows;
    try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:'BTCUSDT',interval:'5m',limit:'24'}});const rows=(Array.isArray(k)?k:[]).filter(r=>Number(r[0])+top3Lib.M5<=clock());btcEntryCache={at:clock(),rows};return rows;}catch{return [];}
  }
  // R2544.83 (kullanıcı 26.10: "hata var mı" - QNT ve ARIA lotlarında indikatör bilgisi yoktu): bilgi sinyal mumunun KAPANIŞ fiyatıyla
  // hesaplanıyordu; orada stop aralık dışı (V2_STOP_OUT_OF_RANGE) kalıp bilgi boş yazılıyordu, gerçek giriş başka fiyattan açıldı.
  // Lot açıldıktan sonra eksikse GERÇEK giriş ve ilk stopla yeniden hesaplanır; tecrübe kararı ve benzer durumlar da yenilenir.
  // Yalnız bilgi: emirlere, stopa, hedefe dokunmaz.
  const similarKeep=sc=>({n:sc.n,wins:sc.wins,losses:sc.losses,avgR:sc.avgR,mixed:sc.mixed,thin:sc.thin,text:sc.text,cases:sc.cases.map(c=>({symbol:c.symbol,R:c.R,causes:c.causes}))});
  async function top3InfoAfterOpen(lot,{interval,barEnd,session,lessons,rule,tail}){
    try{
      if(!lot)return null;const f=lot.entryFeatures||(lot.entryFeatures={});
      if(f.ind?.ok&&f.entryCtx)return {skipped:true};
      const e=finite(lot.entryPrice),st=finite(lot.initialStopPrice)??finite(lot.stopPrice);if(!(e>0&&st>0))return null;
      if(!f.ind?.ok){const ind=await indInfoFor(lot.symbol,interval,barEnd,lot.side,e,st,session);if(ind?.ok)f.ind={...ind,atEntry:true};}
      if(!f.entryCtx&&Array.isArray(tail)&&tail.length)f.entryCtx=AUTOPSY.entryContext(tail,lot.side,e,st,await btc5Recent());
      f.experience=top3Lib.experienceVerdict(lessons,rule,f);f.similar=similarKeep(top3Lib.similarCases(lessons,rule,f));
      saveTop3State();return {ind:f.ind?.ok===true,entryCtx:!!f.entryCtx};
    }catch{return null;}
  }
  // R2544.84 POZİSYON MASASI (kullanıcı 26.10: "bir trader ofisi hayal et ... açılan pozisyonların grafikleri, verileri ... profesyonel
  // hareket ediyor"; "test için ücretsiz, canlıda JEV; canlıda ücretsiz kapalıyken de çalışsın"). İlk 3 ve ZİRVE-5 açık lotlarına
  // 15 dk'da bir (fiyat 0,5R oynarsa daha erken) bir trader bakar. TEST: ücretsiz model. CANLI: JEV, yoksa ücretsiz. İkisi de yoksa kural sürer.
  // GÖLGE: karar lota ve günlüğe yazılır, Office'te görünür; EMİR GÖNDERİLMEZ. Kapanınca aynı 5 dk yolda masa ile kural karşılaştırılır.
  let deskBusy=false;
  function deskStats(){const day=new Date(clock()).toISOString().slice(0,10);const d=top3State.deskStats;if(!d||d.day!==day)top3State.deskStats={day,free:0,router:0,jev:0,failed:0,lastError:null,lastAt:null};return top3State.deskStats;}
  // R2544.164 AKILLI MASA: the models are asked when something changed (Goxel's picture, a 0.5R step) or by a calm / active routine; daily budget
  const deskLooks={day:null,n:0};
  const deskLooksToday=now=>{const d=new Date(now).toISOString().slice(0,10);if(deskLooks.day!==d){deskLooks.day=d;deskLooks.n=0;}return deskLooks.n;};
  function deskDue(a,cfg,now,markR){
    if(!a||!finite(a.openedAt)||a.closing)return false;
    const gx=a.goxel&&a.goxel.watching!==undefined?{against:a.goxel.against??0,big:a.goxel.big??0,need:a.goxel.need??3,needBig:a.goxel.needBig??1}:null;
    const r=DESK.smartDue({openedAt:a.openedAt,now,markR,desk:a.desk||null,gx,cfg,looksToday:deskLooksToday(now)});a.deskDueWhy=r.why;
    return r.due===true;
  }
  async function deskKlines(symbol,interval,limit){try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval,limit:String(limit)}});const r=DESK.rows(k).filter(x=>x.t<=clock());r.raw=Array.isArray(k)?k:[];return r;}catch{const r=[];r.raw=[];return r;}}
  const deskJudge=(packet,mode,cfg,advisors=null)=>DESK.judge({packet,mode,cfg,judges:deskJudges,stats:deskStats(),advisors});
  // R2544.187 (kullanıcı 17.11 "kurulun ne dediği de JEV'e gitsin" -> "Paralel, beklemesin"): JEV + Kurul modunda kurul aynı masa paketini
  // ARKA PLANDA değerlendirir; JEV hiç beklemez (eklenen gecikme 0). JEV bir SONRAKİ bakışta kurulun son görüşünü + kurulun ölçülmüş masa
  // karnesini (kurala göre fark) görür. Kurulun bu paralel kararı EMİR ÜRETMEZ; yalnız JEV'e görüş ve ölçüm için kaydedilir.
  const deskCmViews=new Map();let deskCmRunning=0,deskSumCache={at:0,v:null};
  const DESK_CM_MAX_AGE_MS=15*60000;
  function deskCmKarne(lane){
    if(clock()-deskSumCache.at>10*60000){try{const z=z5State()||{};deskSumCache={at:clock(),v:DESK.summary([...(top3State.lessons||[]),...(z.lessons||[]).map(l=>({...l,lane:'ZIRVE5'}))])};}catch{deskSumCache={at:clock(),v:null};}}
    const row=deskSumCache.v&&deskSumCache.v[lane]||null; // R2544.191 (Codex 17.11): ZİRVE-5 satırı yoksa İlk 3 karnesi GÖSTERİLMEZ
    return row?{kind:'DESK_JEV_PLUS_COMMITTEE_NOT_COMMITTEE_ONLY',lane,n:row.n,acted:row.acted??null,planR:row.ruleR,deskR:row.deskR,deltaVsPlanR:row.deltaR,note:'this is the WHOLE desk (JEV + committee mixed) vs the plan, not the committee alone; minus = desk below plan'}:{kind:'NONE',lane,note:'no measured desk karne for this lane yet'};
  }
  function deskCmView(a,now){
    const v=deskCmViews.get(a.id);
    if(!v||!Number.isFinite(v.at)||now-(v.packetAt??v.at)>DESK_CM_MAX_AGE_MS)return {available:false,reason:v?'KURUL_GORUSU_ESKI':'KURUL_GORUSU_HENUZ_YOK',karne:deskCmKarne(a.lane==='ZIRVE5'?'ZIRVE5':'ILK3')};
    const mech=v.consensus==='SINGLE_VOTER_DEFAULT'||v.consensus==='NO_MAJORITY_DEFAULT'; // R2544.191 (Codex 17.11): tek oy / çoğunluk yok -> mekanik HOLD, görüş değildir
    return {available:true,authority:'EVIDENCE_ONLY',ageSec:Math.round((now-(v.packetAt??v.at))/1000),answeredSecAgo:Math.round((now-v.at)/1000),final:mech?null:v.final,noOpinion:mech?v.consensus:undefined,consensus:v.consensus,voters:v.voters,counts:v.counts,
      karne:deskCmKarne(a.lane==='ZIRVE5'?'ZIRVE5':'ILK3'),instruction:'Free-model committee LAST opinion on this same position; ageSec = age of the market data it saw. final=null means no real majority (only counts are evidence). The karne is the whole desk, not the committee alone. You decide.'};
  }
  // R2544.191 (Codex 17.11 F5): aynı pozisyon + AYNI piyasa paketi için TEK kurul işi - paralel görüş ve JEV cevap veremeyince yetkili yedek
  // (ilk 402 turu dahil) aynı committee.decide sözünü paylaşır. Başka/eski paket paylaşılmaz (nesne kimliği).
  const deskCmJobs=new Map();
  function deskCmShared(lotId,packet){
    const base=deskJudges?.committee;if(!base||typeof base.decide!=='function')return base;
    return {...base,decide:args=>{const j=deskCmJobs.get(lotId);if(j&&j.packet===packet)return j.promise;
      const promise=Promise.resolve().then(()=>base.decide(args));deskCmJobs.set(lotId,{packet,promise});return promise;}};
  }
  const deskPacketAt=(packet,fb)=>{const t=finite(packet?.dataCheck?.asOf)??(Number.isFinite(Date.parse(packet?.at))?Date.parse(packet.at):null);return t!==null&&t<=fb?t:fb;}; // R2544.191 F4: piyasa paketinin zamanı
  function deskCmKick(a,packet,mode,cfg,adv,shared){
    if(deskCmRunning>=1||deskCmViews.get(a.id)?.busy)return false;
    deskCmRunning++;const prev=deskCmViews.get(a.id)||{},packetAt=deskPacketAt(packet,clock());deskCmViews.set(a.id,{...prev,busy:true});
    DESK.judge({packet,mode,cfg:{...cfg,testJudges:['COMMITTEE'],liveJudges:['COMMITTEE']},judges:shared?{...deskJudges,committee:shared}:deskJudges,stats:{},advisors:adv||null})
      .then(r=>{if(r?.ok&&r.d){const votes=r.committee?.votes||[],counts={};for(const x of votes){const k=x.a||'?';counts[k]=(counts[k]||0)+1;}
        deskCmViews.set(a.id,{at:clock(),packetAt,final:r.d.action,consensus:r.committee?.consensus||null,voters:r.committee?.voters??votes.length,counts,busy:false});}
        else deskCmViews.set(a.id,{...prev,busy:false});})
      .catch(()=>deskCmViews.set(a.id,{...prev,busy:false}))
      .finally(()=>{deskCmRunning=Math.max(0,deskCmRunning-1);const live=new Set([...Object.values(top3State.active||{}),...Object.values(z5State()?.active||{})].map(x=>x&&x.id).filter(Boolean));for(const k of [...deskCmViews.keys()])if(!live.has(k))deskCmViews.delete(k);for(const k of [...deskCmJobs.keys()])if(!live.has(k))deskCmJobs.delete(k);}); // kapanan lotların görüşü silinir (lot KİMLİĞİYLE; Z5 tablosu kimlikle anahtarlı değil)
    return true;
  }
  // R2544.134 KURUL KARNESİ: measured from the replayed lessons, handed to the desk committee (seat order, bench)
  const RP_VERSION='R2544.134-REPLAY';let deskKarne=null;
  function deskKarneApply(){try{const K=top3Lib.committeeKarne([...(top3State.lessons||[]),...((z5State()||{}).lessons||[])]);deskKarne=K;if(typeof deskJudges?.committee?.setRank==='function')deskJudges.committee.setRank(K);return K;}catch{return null;}}
  // R2544.130 (09.11 ölçüm: karar -> borsa emri ortanca 19 sn, en çok 34 sn = sıradaki 30 sn'lik tur): a fresh desk order is carried out at once
  // (the lane manager runs now; when a tick is already running it is retried every second, at most 30 s)
  function kickDeskOrders(n=0){if(!Object.values(top3State.active||{}).some(a=>a&&a.deskOrder))return;
    if(top3Busy){if(n<30){const t=setTimeout(()=>kickDeskOrders(n+1),1000);if(typeof t.unref==='function')t.unref();}return;}
    top3Settle().catch(()=>{});}
  // a NEW order from this look runs now: in turn (awaited) when no lane tick is running, otherwise right after it (retried every second)
  async function positionDeskTick(){const r=await positionDeskLook();if(r&&r.freshOrder){if(!top3Busy){try{await top3Settle();}catch{}}else kickDeskOrders();}return r;}
  async function positionDeskLook(){
    if(deskBusy)return null;const cfg=DESK.readConfig(root);if(!cfg.enabled)return null;
    if(!deskJudges?.free&&!deskJudges?.router&&!deskJudges?.committee&&typeof deskJudges?.jev!=='function')return {skipped:true,reason:'DESK_NO_JUDGE_WIRED'};
    deskBusy=true;
    try{
      const now=clock(),lots=Object.values(top3State.active||{}).filter(a=>a&&finite(a.openedAt)&&!a.closing);if(!lots.length)return null;
      let pick=null,pickMark=null;
      for(const a of lots.sort((x,y)=>(x.desk?.lastAt||0)-(y.desk?.lastAt||0))){
        let px=null;try{px=await paperPrice(a.symbol);}catch{}
        const mark=finite(px?.mark)??(finite(px?.bid)&&finite(px?.ask)?(px.bid+px.ask)/2:null);if(!(mark>0))continue;
        if(deskDue(a,cfg,now,DESK.favR(a,mark))){pick=a;pickMark=mark;break;}
      }
      if(!pick)return null;
      const a=pick,lane=a.lane==='ZIRVE5'?'ZIRVE5':'ILK3',mode=a.mode==='LIVE'?'LIVE':'TEST';
      const [k5,k15,k1h,btc]=[await deskKlines(a.symbol,'5m',80),await deskKlines(a.symbol,'15m',80),await deskKlines(a.symbol,'1h',80),await deskKlines('BTCUSDT','5m',13)];
      const closed=k=>k; // the forming candle is part of the screen (a trader sees it)
      let oi=[];try{const h=await transport._fetchJson('GET','/futures/data/openInterestHist',{params:{symbol:a.symbol,period:'5m',limit:'13'}});oi=(Array.isArray(h)?h:[]).map(x=>Number(x.sumOpenInterest)).filter(x=>x>0);}catch{}
      if(k5.length<20)return {skipped:true,reason:'DESK_NO_CANDLES'};
      const rk=DESK.riskOf(a),Rf=p=>rk?Number(((a.side==='LONG'?p-a.entryPrice:a.entryPrice-p)/rk).toFixed(2)):null; // R2544.88 grafik okuması (gerçek fiyat, R uzaklığı)
      const chart={m5:TB.chartReading(k5.raw,'5m',{t:now,R:Rf}),m15:TB.chartReading(k15.raw,'15m',{t:now,R:Rf}),h1:TB.chartReading(k1h.raw,'1h',{t:now,R:Rf})}; // R2544.98 + 5m (İlk 3'ün tetik zaman dilimi)
      // R2544.138 (kullanıcı 09.11: "15m 1h da olmalı; 4 saatlik ve günlük okuma, fonlama ve emir defteri"; "market maker'ın oyuncağı olmayalım"):
      // the big frames, funding / premium and the live order book, taker flow and observed liquidations join the same screen (TEST = LIVE; JEV sees it too)
      const [k4h,k1d]=[await deskKlines(a.symbol,'4h',80),await deskKlines(a.symbol,'1d',80)];chart.h4=TB.chartReading(k4h.raw,'4h',{t:now,R:Rf});chart.d1=TB.chartReading(k1d.raw,'1d',{t:now,R:Rf});
      let funding=null;try{const pi=await transport._fetchJson('GET','/fapi/v1/premiumIndex',{params:{symbol:a.symbol}});const fr=finite(pi?.lastFundingRate),mk=finite(pi?.markPrice),ix=finite(pi?.indexPrice);
        funding={rate8hPct:fr!==null?Number((fr*100).toFixed(4)):null,premiumPct:mk&&ix?Number(((mk/ix-1)*100).toFixed(4)):null,nextInMin:finite(pi?.nextFundingTime)?Math.max(0,Math.round((pi.nextFundingTime-now)/60000)):null,
          note:'+ funding = longs pay (crowded long), - = shorts pay (crowded short)'};}catch{}
      const ms=market?.marketStream||marketStream;for(const x of lots){try{ms.ensureSymbol(x.symbol);}catch{}} // open lots stay subscribed
      let sn=null;try{sn=ms.snapshot(a.symbol,clock());}catch{} /* R2544.139 bug (09.11 16:16 STREAM_WARMING_OR_STALE although the stream flowed): ask with the time NOW, not the look's start */const micro=DESK.microOf(sn,Rf);
      const last5=k5.length?k5.at(-1):null,dataCheck={asOf:now,k5LastOpenAgeSec:last5?Math.round((now-last5.t)/1000):null,
        markVsStreamBps:finite(sn?.markPrice)&&pickMark?Number(((pickMark/sn.markPrice-1)*10000).toFixed(2)):null,
        frames:{m5:!!chart.m5,m15:!!chart.m15,h1:!!chart.h1,h4:!!chart.h4,d1:!!chart.d1},funding:!!funding,orderBook:micro.available===true,...(micro.available===true?{}:{orderBookReason:String(micro.reason||'').slice(0,60)})}; // R2544.139: why the stream was not ready
      const packet=DESK.packet({lot:a,mark:pickMark,k5:closed(k5),k15:closed(k15).slice(-30),k1h:closed(k1h).slice(-30),btc5:btc,oi,why:top3Why(a),now,lane,chart,micro,funding,dataCheck});
      // R2544.179: what JEV (the boss) also reads - Goxel PRO's last look on 9 screens and what was said at the entry
      const g0=a.goxel||null,advisors={goxel:g0?{at:finite(g0.at),curR:finite(g0.curR),peakR:finite(g0.peakR),netR:finite(g0.netR),against:finite(g0.against),big:finite(g0.big),
        saysExit:g0.close===true||g0.lossExit===true,lossSide:g0.lossShadow===true,screens:Array.isArray(g0.screens)?g0.screens.map(x=>({screen:x.k,against:x.a})):null}:null,
        entry:{openedBy:a.lane==='KESIF'?'MODEL_FORECAST':'RULE',model:a.entryFeatures?.kesif?.model||null,jev:top3Lib.entryJevReview(a.jev,a.entryFeatures?.jevVote),
          screenLean:a.entryFeatures?.screenFacts?{for:finite(a.entryFeatures.screenFacts.leanFor),against:finite(a.entryFeatures.screenFacts.leanAgainst)}:null}};
      const auth=deskAuthority(a); // R2544.89: kurul yetkiliyse yalnız kurul karar verir ve kararı yürütülür (azaltan emir)
      // R2544.127 JEV + KURUL: JEV decides first; when JEV cannot answer (credit, error) the committee decides - the same order in TEST and LIVE
      const both=auth&&jevKurul(laneCfgOf(a)),order=both?['JEV','COMMITTEE']:['COMMITTEE'];
      const cmShared=both?deskCmShared(a.id,packet):null;if(both){advisors.committee=deskCmView(a,now);deskCmKick(a,packet,mode,cfg,{goxel:advisors.goxel,entry:advisors.entry},cmShared);} // R2544.187: paralel, beklenmez; R2544.191: kurul da Goxel + giriş notunu görür
      const res=await (auth?DESK.judge({packet,mode,cfg:{...cfg,testJudges:order,liveJudges:order},judges:cmShared?{...deskJudges,committee:cmShared}:deskJudges,stats:deskStats(),advisors}):deskJudge(packet,mode,cfg,advisors)),st=deskStats();st.lastAt=new Date(now).toISOString();
      const desk=a.desk||(a.desk={version:DESK.DESK_VERSION,decisions:[],plan:DESK.planOf(a)});if(!desk.plan)desk.plan=DESK.planOf(a);
      desk.lastAt=now;desk.lastR=DESK.favR(a,pickMark);deskLooksToday(now);deskLooks.n++;desk.lastWhy=a.deskDueWhy||null; // R2544.164
      desk.lastGx=DESK.gxSnap(a.goxel&&{against:a.goxel.against,big:a.goxel.big,need:a.goxel.need??3,needBig:a.goxel.needBig??1},desk.lastR);
      if(!res.ok){st.failed++;st.lastError=res.tried.join(', ').slice(0,200);desk.lastError={at:now,tried:res.tried};saveTop3State();
        try{store.journal('POSITION_DESK_UNAVAILABLE',a.symbol,{lane,mode,tried:res.tried});}catch{}return {ok:false,tried:res.tried};}
      const d=DESK.validate(res.d,packet.stopChoices);
      const rec={at:now,mark:pickMark,R:Number((desk.lastR??0).toFixed(3)),action:d.action,stopChoice:d.stopChoice||'KEEP',stopPrice:finite(d.stopPrice),reason:d.reason,confidence:finite(d.confidence),
        reasonTr:d.reasonTr||'',watchTr:d.watchTr||'',judge:res.judge,model:res.model,downgraded:d.downgraded||null,committee:res.committee||null,shadow:true,data:dataCheck,...(d.incoherent?{incoherent:d.incoherent}:{}),...(advisors.committee?.available?{committeeView:{final:advisors.committee.final,ageSec:advisors.committee.ageSec,consensus:advisors.committee.consensus}}:{})}; // R2544.186-187 ölçüm // R2544.138: what the screen carried
      // R2544.117 (kullanıcı 03.11 "boğazını sıkıyorsun"; 02-03.11 ölçüm: masa 5 işlemin 5'ini gürültüde kesti, HAEDAL 7. dk -0,18R -> plan +2,25R hedef;
      // gerçek -0,75R / plana bırakılsa +0,36R): the desk's reducing order runs only when the trade has left its noise - open >= 30 min AND
      // (now <= -0.6R: the idea is failing before the stop, or best >= +1R: there is profit to protect). Otherwise it is recorded, not executed.
      const mfe=finite(packet?.position?.mfeR),openMin=(now-a.openedAt)/60000,beyondNoise=openMin>=DESK_GUARD.minOpenMin&&((finite(rec.R)??0)<=DESK_GUARD.failR||(mfe??-9)>=DESK_GUARD.protectR);
      if(DESK_GUARD.enabled===true&&auth&&rec.action!=='HOLD'&&!beyondNoise){rec.guard={code:'NOISE_GUARD',openMin:Math.round(openMin),R:rec.R,mfeR:mfe};}
      if(auth){rec.shadow=false;rec.authority=true;if(rec.action!=='HOLD'&&!rec.downgraded&&(rec.judge==='COMMITTEE'||(both&&rec.judge==='JEV'))&&!rec.guard)a.deskOrder={action:rec.action,stopPrice:rec.stopPrice,at:now,by:rec.judge};}
      desk.decisions.push(rec);if(desk.decisions.length>120)desk.decisions=desk.decisions.slice(-120);desk.last=rec;desk.lastError=null;
      saveTop3State();
      try{store.journal('POSITION_DESK_REVIEW',a.symbol,{lane,mode,id:a.id,rule:a.rule,...rec,text:DESK.decisionText(rec),version:DESK.DESK_VERSION,tried:res.tried});}catch{}
      return {ok:true,symbol:a.symbol,action:rec.action,judge:rec.judge,freshOrder:!!(a.deskOrder&&a.deskOrder.at===now)};
    }catch(e){try{deskStats().lastError=String(e?.message||e).slice(0,160);}catch{}return {ok:false,error:true};}
    finally{deskBusy=false;}
  }
  function deskView(a){const d=a?.desk;if(!d)return null;return {pending:a.deskOrder?{action:a.deskOrder.action,at:a.deskOrder.at,waiting:a.exitWaiting||null}:null,last:d.last?{...d.last,atIso:new Date(d.last.at).toISOString(),text:DESK.decisionText(d.last)}:null,reviews:(d.decisions||[]).length,
    acted:(d.decisions||[]).filter(x=>x.action!=='HOLD').length,lastError:d.lastError||null,shadow:true};}
  // R2544.121 (03.11 Office: "Pozisyon masası AÇIK (gölge: karar yazar, emir göndermez)" while the committee desk closed JCT / HOT / TA itself):
  // the summary says the real authority = the lane's committee switch (the same switch deskAuthority reads for every decision)
  function deskStatus(){const cfg=DESK.readConfig(root),st=deskStats(),z=z5State();
    let authTop3=false,authZ5=false;try{authTop3=top3Lib.readTop3Config(root).committeeMode===true;}catch{}try{authZ5=z5Lib.readConfig(root).committeeMode===true;}catch{}
    return {version:DESK.DESK_VERSION,enabled:cfg.enabled,shadow:!(authTop3||authZ5),authority:authTop3||authZ5,authorityByLane:{TOP3:authTop3,ZIRVE5:authZ5},guard:{...DESK_GUARD},cadenceMin:cfg.cadenceMin,cmRecent:(top3State.cmRecent||[]).slice(0,10),judges:{TEST:cfg.testJudges,LIVE:cfg.liveJudges},
      committee:typeof deskJudges?.committee?.status==='function'?deskJudges.committee.status():null,karne:deskKarne, /* R2544.134 */ exam:typeof deskJudges?.examStatus==='function'?deskJudges.examStatus():null,freeWired:!!deskJudges?.free,routerWired:!!deskJudges?.router,jevWired:typeof deskJudges?.jev==='function',today:{...st},freeDailyCap:cfg.freeDailyCap,
      comparison:DESK.summary([...(top3State.lessons||[]),...(z.lessons||[]).map(l=>({...l,lane:'ZIRVE5'}))]),
      cmBoard:(()=>{try{const cs=typeof deskJudges?.committee?.status==='function'?deskJudges.committee.status():null;if(!cs)return null; // R2544.94 model karnesi + kalan limit
        const ex=typeof deskJudges?.examScoreInput==='function'?deskJudges.examScoreInput():{};
        return MC.board({status:cs,freeStatus:typeof deskJudges?.free?.status==='function'?deskJudges.free.status():null,score:MC.scorecard({lessons:[...(top3State.lessons||[]),...(z.lessons||[])],answers:ex?.answers||[],key:ex?.key||null}),now:clock()});}catch{return null;}})(),
      entryComparison:(()=>{const L=[...(top3State.lessons||[]),...(z.lessons||[])].filter(l=>l?.features?.committee?.decision&&finite(l.rMultiple)!==null);const g=d=>{const a=L.filter(l=>l.features.committee.decision===d).map(l=>Number(l.rMultiple));return {n:a.length,avgR:a.length?Number((a.reduce((s,x)=>s+x,0)/a.length).toFixed(3)):null};};return {TAKE:g('TAKE'),SKIP:g('SKIP')};})()};}
  // R2544.87 (kullanıcı 27.10: "anlık sinyallere karar vermeyecekler mi"): TEST'te açılan her İlk 3 / ZİRVE-5 lotu için model kurulu,
  // girişten ÖNCE kapanmış 5 dk/15 dk/1 sa/4 sa/1 gün mumlarıyla (koltuklar: 1g/4sa, 1sa/15dk, 5dk+akış, risk) "girilmeli miydi"
  // kararı verir. GÖLGE: girişi durdurmaz/açmaz; lota, derse ve günlüğe yazılır -> TAKE/SKIP sonuçları ileriye dönük ölçülür.
  let entryCommitteeBusy=0;
  // R2544.148 KEŞİF (kullanıcı 11.11: "modellerin bir sonraki hamleyi bilmesi", "sadece lider yok", "geçmiş verilere bakma, geleceğe
  // bakacağız"): every cadenceMin the models are shown ONE coin (the day's strongest / weakest / busiest in turn) with no plan and each
  // writes its own forecast (kesif.js). The forecasts are followed on the real closed 5m candles and scored; the karne per model is kept
  // in data/kesif-state.json and shown in Office. GÖLGE: nothing here opens, blocks or changes a trade or an order.
  const KESIF_FILE=path.join(String(root),'data','kesif-state.json'),KESIF_KEEP=5000,KESIF_M5=300000;
  let kesifState=(()=>{try{const x=JSON.parse(fs.readFileSync(KESIF_FILE,'utf8'));if(x&&typeof x==='object'&&!Array.isArray(x))return x;}catch{}return {};})();
  const kesifInit=()=>{const s=kesifState;if(!s.settings||typeof s.settings!=='object')s.settings={};for(const k of ['open','closed','rounds'])if(!Array.isArray(s[k]))s[k]=[];if(!s.surveyed||typeof s.surveyed!=='object')s.surveyed={};return s;};
  const kesifCfg=()=>{const x=kesifInit().settings;return {enabled:x.enabled!==false,cadenceMin:Math.max(5,Math.min(120,finite(x.cadenceMin)??15)),providers:x.providers==='ALL'?'ALL':'WIDE'};};
  const saveKesif=()=>{try{fs.mkdirSync(path.dirname(KESIF_FILE),{recursive:true});const tmp=KESIF_FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify(kesifState),'utf8');fs.renameSync(tmp,KESIF_FILE);}catch{}};
  // by default only the members with a wide free allowance forecast: the daily pools (Gemini), the shared OpenRouter account (50 a day)
  // and Requesty (200 a day) stay with the desk that manages real positions. providers:'ALL' lets everybody forecast.
  const KESIF_WIDE=/^(OVH|KILO):|^ROUTER:(nvidia|nim|kc|cf|cloudflare[a-z-]*|glm|zai)\//i;
  let kesifBusy=false,kesifLastError=null;
  // R2544.149 SANAL ORTAM (kullanıcı 12.11: "sanal ortam oluştur, askerler tecrübe ile deploydan sonra hazır olsun"): before the deploy a
  // sandbox runs this same KEŞİF / İZ code FORWARD on live public data (no past candles, no orders, no keys). After the deploy its state is
  // placed at data/kesif-sanal.json; the core merges it once: scored results (marked src SANAL), the still open forecasts and labels (the
  // core keeps following them on the real candles), and the brain's matrix. The file is then renamed (never deleted).
  const KESIF_SEED=path.join(String(root),'data','kesif-sanal.json');
  function kesifImportSeed(){
    if(!fs.existsSync(KESIF_SEED))return null;const s=kesifInit(),now=clock();let x;
    try{x=JSON.parse(fs.readFileSync(KESIF_SEED,'utf8').replace(/^\uFEFF/,''));}catch{x=null;}
    const moved=KESIF_SEED.replace(/\.json$/,(x?'.imported-':'.invalid-')+now+'.json');
    if(!x||typeof x!=='object'){try{fs.renameSync(KESIF_SEED,moved);}catch{}try{store.journal('KESIF_SEED_INVALID',null,{file:path.basename(moved)});}catch{}return {ok:false,reason:'SEED_JSON_INVALID'};}
    const ids=new Set([...s.open,...s.closed].map(r=>r&&r.id)),mark=r=>({...r,src:'SANAL'});
    const cl=(Array.isArray(x.closed)?x.closed:[]).filter(r=>r&&r.id&&r.model&&!ids.has(r.id)).map(mark);
    const op=(Array.isArray(x.open)?x.open:[]).filter(r=>r&&r.id&&r.model&&!r.done&&!ids.has(r.id)).map(mark);
    s.closed=[...cl,...s.closed].sort((a,b)=>(finite(a.closedAt)??finite(a.at)??0)-(finite(b.closedAt)??finite(b.at)??0)).slice(-KESIF_KEEP);
    const again=!!(s.seed&&x.sanal?.startedAt&&s.seed.from===x.sanal.startedAt); // the same sandbox twice: its matrix is already in
    s.open.push(...op);if(!again){s.matrix=KESIF.matrixMerge(s.matrix||{},x.matrix);if(Array.isArray(x.brainCheck))s.brainCheck=[...(Array.isArray(s.brainCheck)?s.brainCheck:[]),...x.brainCheck].sort((a,b)=>(a.at||0)-(b.at||0)).slice(-3000);}s.karne=KESIF.karne(s.closed,{now});
    if(again){saveKesif();try{fs.renameSync(KESIF_SEED,moved);}catch{}try{store.journal('KESIF_SEED_REPEAT',null,{from:s.seed.from,closed:cl.length,open:op.length});}catch{}return {ok:true,repeat:true,closed:cl.length,open:op.length};}
    s.seed={at:now,from:x.sanal?.startedAt||null,closed:cl.length,scored:cl.filter(r=>Number.isFinite(r.R)).length,open:op.filter(r=>r.model!=='_ETIKET').length,labels:(finite(x.matrix?._total?.n)||0)+op.filter(r=>r.model==='_ETIKET').length};
    saveKesif();try{fs.renameSync(KESIF_SEED,moved);}catch{}
    try{store.journal('KESIF_SEED_IMPORT',null,{...s.seed,file:path.basename(moved)});}catch{}
    return {ok:true,...s.seed};
  }
  const gxHtf=new Map(); // R2544.155 Goxel PRO: 1h / 4h / 1d candles per coin, at most every 15 min
  const gxPk=new Map(); // R2544.163 the chart reading of a coin Goxel watches live, at most every 60 s
  let gxLiveBusy=false;
  // R2544.163: Goxel on the real lots in his OWN loop (every ~30 s, from the entry, never behind a KEŞİF round or a committee poll)
  async function goxelLiveTick(){if(gxLiveBusy)return null;const now=clock();let s;try{s=kesifInit();}catch{return null;}
    if(!readSozConfig().goxelExit||!sozWired()||!Object.keys(top3State.active||{}).length)return null;if(now-(finite(s.lastGoxelLiveAt)||0)<25000)return null;
    gxLiveBusy=true;s.lastGoxelLiveAt=now;try{const r=await goxelLive(now,s);s.goxelLiveError=null;if(r)saveKesif();return r;}
    catch(e){s.goxelLiveError=String(e?.message||e).slice(0,120);return null;}finally{gxLiveBusy=false;}}
  // R2544.158 KEŞİF-SÖZ (kullanıcı 12.11: "bağla; Kurulla CANLI'ya geç de, JEV + Kurul ile CANLI'ya geç de bağlı olsun; eklenen her şey bağlı
  // olsun"; "goxel çıkışlara karar verecek"): own name, own switch (config/kesif-soz.json; no file = ON), own 2 lots, TEST = CANLI.
  // A word holder's fresh forecast opens a real lot through the İlk 3 order path (stop / target on the exchange, the desk, the lessons);
  // the lane follows İlk 3's decision owner (Kurul / JEV + Kurul), so both CANLI buttons carry it. GOXEL PRO decides the exits of EVERY open lot.
  const SOZ_FILE=()=>path.join(root,'config','kesif-soz.json');
  // R2544.159 (kullanıcı 12.11: "uygulamadan marj ne yazarsam onu uygulayacak, 10x min kaldıraç"; sabit kural 1): the lane's margin and leverage are
  // the ones the user wrote for İlk 3 in the app / Office, unless this lane's own file sets its own; 10x floor, 20x top; 2 lots (sabit kural 4).
  function readSozRaw(){try{return JSON.parse(fs.readFileSync(SOZ_FILE(),'utf8'))||{};}catch{return {};}}
  function readSozConfig(){const raw=readSozRaw();let t3={};try{t3=top3Lib.readTop3Config(root)||{};}catch{}
    const own=finite(raw.marginQuote)>=5,app=finite(t3.marginQuote)>=5;
    const legacy={marginQuote:own?finite(raw.marginQuote):app?finite(t3.marginQuote):30,leverage:Math.max(10,Math.min(20,finite(raw.leverage)??finite(t3.leverage)??10))};
    const u=userSizing.readSizing(root,'kesif',legacy);
    return {enabled:raw.enabled!==false,goxelExit:raw.goxelExit!==false,marginQuote:u.marginQuote,marginFrom:u.revision.startsWith('0-')?(own?'KESIF':app?'ILK3':'VARSAYILAN'):'KESIF',
      sizingRevision:u.revision,leverage:u.leverage,maxActive:Math.max(1,Math.min(2,finite(raw.maxActive)??2))};}
  function writeSozConfig(p={}){const raw=readSozRaw();for(const k of ['enabled','goxelExit'])if(typeof p[k]==='boolean')raw[k]=p[k];
    if(finite(p.marginQuote)>=5)raw.marginQuote=finite(p.marginQuote);if(finite(p.leverage)!==null)raw.leverage=Math.max(10,Math.min(20,finite(p.leverage)));
    try{fs.mkdirSync(path.dirname(SOZ_FILE()),{recursive:true});fs.writeFileSync(SOZ_FILE()+'.tmp',JSON.stringify(raw,null,1));fs.renameSync(SOZ_FILE()+'.tmp',SOZ_FILE());}catch{}
    const c=readSozConfig();try{store.journal('KESIF_SOZ_SETTINGS',null,c);}catch{}return c;}
  // the lane lives where KEŞİF lives: the committee's poll wired and KEŞİF on (the old wiring keeps KEŞİF, İZ and KEŞİF-SÖZ off together)
  function sozWired(){return typeof deskJudges?.committee?.poll==='function'&&kesifCfg().enabled===true;}
  function sozGate(c){if(c.enabled!==true)return {ok:false,reason:'KESIF_SOZ_DISABLED'};if(!sozWired())return {ok:false,reason:'KESIF_NOT_WIRED'};if(!armedNow())return {ok:false,reason:'LIVE_NOT_ARMED'};return {ok:true,mode:testModeNow()?'TEST':'LIVE'};}
  // R2544.167: the coins KEŞİF may read, forecast and trade = İlk 3 (#1-#3 of the 24h-change ranking) + ZİRVE-5 (its latest top 5).
  // Kullanıcı 13.11: "sıralama değiştikçe hedef coin de değişecek" -> İlk 3 from the 24h tickers of THIS moment (same ranking as the hourly
  // book, ranksFromTickers; a ticker older than 15 min = not trading), the hourly book only when the tickers are missing; ZİRVE-5 every 15 min
  function kesifUniverse(tick){const out=new Map();
    try{const now=clock(),rows=(Array.isArray(tick)?tick:[]).filter(x=>{const c=finite(x?.closeTime);return c===null||now-c<15*60000;});
      let m=rows.length>=50?top3Lib.ranksFromTickers(rows):null;
      if(!m){const ks=Object.keys(top3Ranks.hours||{}).map(Number).filter(Number.isFinite);m=ks.length?top3Ranks.hours[Math.max(...ks)]||{}:{};}
      for(const [sym,r] of Object.entries(m)){const n=Number(r);if(n>=1&&n<=3)out.set(sym,'İlk 3 (#'+n+')');}}catch{}
    try{for(const x of (z5State().lastScan?.top||[]).slice(0,5))if(x&&x.symbol&&!out.has(x.symbol))out.set(String(x.symbol),'ZİRVE-5 (#'+(finite(x.rank)??'—')+')');}catch{}
    return out;}
  function sozNote(s,n){s.sozRecent=[{...n,at:finite(n.at)||clock()},...(s.sozRecent||[])].slice(0,20);return n;}
  async function sozEnter(sig,s){
    const scfg=readSozConfig(),g=sozGate(scfg),res={symbol:sig.symbol,side:sig.side,model:sig.model,stopPct:sig.stopPct,targetPct:sig.targetPct,horizonH:sig.horizonH,at:clock()};
    // R2544.179 (kullanıcı 16.11: "Zayıf söz gölgeye dönsün"): a weak holder (best candidate, lower bound <= 0) no longer opens a REAL trade.
    // Real money 12.11-16.11: weak 16 trades -0,34R -53,36 $ vs word holders 13 trades -0,13R -16,10 $. The forecast stays in the shadow karne.
    if(sig.weak){try{store.journal('KESIF_ZAYIF_GOLGE',sig.symbol,{...res,record:sig.record||null});}catch{}return sozNote(s,{...res,weak:true,opened:false,reason:'KESIF_ZAYIF_GOLGE'});}
    if(!g.ok)return sozNote(s,{...res,opened:false,reason:g.reason});
    if(Object.values(top3State.active||{}).filter(a=>a?.lane==='KESIF').length>=scfg.maxActive)return sozNote(s,{...res,opened:false,reason:'KESIF_SLOTS_FULL'});
    if(burstCurrentPosition(sig.symbol)||activeBurstFor(sig.symbol)||activeTop3For(sig.symbol)||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===sig.symbol))return sozNote(s,{...res,opened:false,reason:'KESIF_SYMBOL_BUSY'});
    const t3=top3Lib.readTop3Config(root),cfg={...t3,marginQuote:scfg.marginQuote,leverage:sig.weak?10:scfg.leverage};
    let lc={want:sig.weak?10:scfg.leverage,by:sig.weak?'ZAYIF_KANIT_10X':'AYAR'},ge=null;
    // R2544.162: a weak holder's trade (best candidate, nobody holds the word) gets Goxel PRO's look first and stays at 10x
    if(sig.weak){try{ge=KESIF.goxelEntry(sig.side,...Object.values(await gxScreens(sig.symbol,clock())));}catch(e){ge={ok:true,checked:false,reason:String(e?.message||e).slice(0,60)};}
      if(!ge.ok){try{store.journal('KESIF_SOZ_GOXEL_RED',sig.symbol,{...res,goxel:ge});}catch{}return sozNote(s,{...res,weak:true,opened:false,reason:'GOXEL_GIRIS_RED',why:ge.why});}}
    if(t3.committeeMode===true&&!sig.weak){try{const px=await paperPrice(sig.symbol),price=finite(sig.side==='LONG'?px?.ask:px?.bid),pl=price>0?KESIF.sozPlan(price,sig):null;
      if(pl?.ok){const lv=await quickLeverage({symbol:sig.symbol,side:sig.side,rule:'KESIF_SOZ',entry:price,stop:pl.stopPrice,target:pl.tpPrice,context:{why:sig.why,member:sig.model}});lc=leverageChoice(null,lv,cfg);}}catch{}}
    const opened=await top3Open({ok:true,side:sig.side,rule:'KESIF_SOZ',soz:sig,maxHoldMs:sig.horizonH*TOP3_HOUR,advisory:true},sig.symbol,cfg,null,
      {signalKind:'FRESH',entryFeatures:{kesif:{model:sig.model,weak:sig.weak===true,forecastId:sig.forecastId,round:sig.round,record:sig.record,why:sig.why},...(ge?{goxelEntry:ge}:{})},leverageWant:lc.want,leverageBy:lc.by});
    const n=sozNote(s,{...res,weak:sig.weak===true,opened:opened.ok===true,reason:opened.ok?null:opened.reason||null,leverage:opened.active?.leverage??null,id:opened.active?.id??null});
    if(opened.ok)entryCommitteeShadow(opened.active).catch(()=>{});else try{store.journal('KESIF_SOZ_BLOCKED',sig.symbol,{...res,result:opened});}catch{}
    return n;
  }
  // GOXEL PRO on the real lots: after each closed 5m candle every open lot is read from its real fill; "take the money" = a desk EXIT
  // (reduce-only, carried out at once like the desk's own; the stop / target orders are cancelled after the close)
  // R2544.161 İNSAN ÖĞRETMEN: a lot the user closed (Binance = *_EXTERNAL_CLOSE, Office = *_USER_CLOSE) keeps its plan and Goxel's last look
  // R2544.166 (kullanıcı 12.11: "öğrenmiş mi bu işlemi beyin, modeller ve goxel" -> "yap"): EVERY closed lesson keeps Goxel's last look; a lot the
  // desk or Goxel closed keeps its plan too, so "plana bırakılsaydı" is measured for every early exit (the hand closes did it since R2544.161)
  const gxCompact=g=>g?{at:g.at??null,curR:g.curR??null,peakR:g.peakR??null,against:g.against??null,big:g.big??null,close:g.close===true,watching:g.watching===true,screens:Array.isArray(g.screens)?g.screens:null}:null;
  function humanCloseMark(lesson,c,record){const x=String(record?.exitType||lesson?.exitType||'');if(!lesson)return;
    lesson.goxel=gxCompact(c?.goxel);
    if(c?.goxelLoss)lesson.goxelLoss={n:c.goxelLoss.n||0,firstAt:c.goxelLoss.firstAt??null,firstR:c.goxelLoss.firstR??null,firstWhy:c.goxelLoss.firstWhy||null,last:c.goxelLoss.last||null}; // R2544.178
    if(/_(EXTERNAL|USER)_CLOSE$/.test(x)){lesson.userClose={by:/_USER_CLOSE$/.test(x)?'OFFICE':'BINANCE',plan:DESK.planOf(c),goxel:c?.goxel||null,at:clock()};return;}
    if(/_DESK_EXIT$/.test(x)){const last=[...(c?.desk?.decisions||[])].reverse().find(d=>d&&d.action==='EXIT');lesson.exitCheck={by:last?.judge==='GOXEL'?'GOXEL':'MASA',plan:DESK.planOf(c),goxel:c?.goxel||null,at:clock()};}}
  function lessonPlan(l){const e=finite(l?.entryPrice),s=finite(l?.stopPct),g=finite(l?.targetPct),L=l?.side==='LONG';if(!(e>0)||!(s>0)||!(g>0))return null;
    return {side:l.side,entry:e,stop:L?e*(1-s):e*(1+s),tp:L?e*(1+g):e*(1-g),partAtR:0,partShare:0.5,beFee:0.0012,openedAt:finite(l.openedAt),deadline:finite(l.openedAt)+24*3600000};}
  // once the plan's own time is over: the same 5m candles say what the plan would have done (at most 2 lessons a tick; lessons of the last 3 days)
  async function userCloseTick(now){let did=0;
    const pool=[...(top3State.lessons||[]),...(z5State().lessons||[])].filter(l=>l&&finite(l.closedAt)>=now-3*86400000);
    for(const l of pool){if(!l.userClose&&/_(EXTERNAL|USER)_CLOSE$/.test(String(l.exitType||''))){const p=lessonPlan(l);if(p){l.userClose={by:/_USER_CLOSE$/.test(l.exitType)?'OFFICE':'BINANCE',plan:p,goxel:null,approx:true,at:now};did=-1;}}}
    // R2544.166: desk / Goxel exits closed before this version get their record too (who from the lesson's own desk decisions)
    for(const l of pool){if(!l.exitCheck&&!l.userClose&&/_DESK_EXIT$/.test(String(l.exitType||''))){const p=lessonPlan(l),last=[...(l.desk?.decisions||[])].reverse().find(d=>d&&d.action==='EXIT');if(p){l.exitCheck={by:last?.judge==='GOXEL'?'GOXEL':'MASA',plan:p,goxel:null,approx:true,at:now};did=did||-1;}}}
    // R2544.165: a "hand close" Binance itself made (liquidation / ADL) is not the user's - checked once against Binance's force orders (LIVE)
    for(const l of pool){const u=l.userClose;if(!u||u.forceChecked||l.mode!=='LIVE')continue;u.forceChecked=true;did=did||-1;
      try{const creds=currentCredentials();if(!credentialsReady(creds))continue;const fo=await transport._fetchJson('GET','/fapi/v1/forceOrders',{params:{symbol:l.symbol,startTime:String(Math.max(0,finite(l.openedAt)-60000)),endTime:String(finite(l.closedAt)+60000),limit:'10'},credentials:creds,signed:true});
        if(Array.isArray(fo)&&fo.length){u.liquidated=true;l.liquidated=/ADL/i.test(String(fo[fo.length-1]?.autoCloseType||''))?'ADL':'LIQUIDATION';try{store.journal('HUMAN_CLOSE_WAS_LIQUIDATION',l.symbol,{id:l.id,kind:l.liquidated});}catch{}}}catch{u.forceChecked=false;}}
    for(const l of pool){if(did>=2)break;const u=l.userClose||l.exitCheck;if(!u||u.cf||!u.plan||u.liquidated)continue;const end=finite(u.plan.deadline)||finite(l.closedAt)+24*3600000;if(now<end+10*60000)continue;
      try{const st=Math.floor(finite(u.plan.openedAt)/KESIF_M5)*KESIF_M5,k=[];let t=st;
        while(t<end&&k.length<1500){const z=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:l.symbol,interval:'5m',startTime:String(t),endTime:String(end),limit:'1000'}});if(!Array.isArray(z)||!z.length)break;k.push(...z);t=Number(z[z.length-1][0])+KESIF_M5;if(z.length<1000)break;}
        const cf=DESK.counterfactual({plan:u.plan,decisions:[]},k);
        if(cf?.ok){u.cf={planR:cf.ruleR,userR:finite(l.rMultiple),deltaR:Number((finite(l.rMultiple)-cf.ruleR).toFixed(3)),at:now};did=Math.max(did,0)+1;
          try{store.journal(l.userClose?'HUMAN_CLOSE_COUNTERFACTUAL':'EXIT_COUNTERFACTUAL',l.symbol,{id:l.id,rule:l.rule,lane:l.lane||null,by:u.by,userR:u.cf.userR,planR:u.cf.planR,deltaR:u.cf.deltaR,goxel:u.goxel?{against:u.goxel.against,close:u.goxel.close}:null,approx:u.approx===true});}catch{}}
        else u.cfTries=(u.cfTries||0)+1;}catch{u.cfTries=(u.cfTries||0)+1;}
      if((u.cfTries||0)>=5)u.cf={failed:true,at:now};}
    if(did)saveTop3State();return did;}
  // the screens Goxel reads for one coin now (takers, book, open interest + the 5m..1d chart reading)
  async function gxScreens(sym,now,batch=null){const g=async(p,params)=>{try{return await transport._fetchJson('GET',p,{params,...(batch?{publicPriority:'REVIEW'}:{})});}catch{return null;}};
    const fast=batch&&!batch.freshFor&&typeof batch.fastScreenFn==='function'?batch.fastScreenFn(sym,now):null;
    if(fast?.k?.['5m']&&fast.k?.['15m']&&fast.k?.['1h']&&fast.k?.['4h']&&fast.k?.['1d']){
      let pk=null;try{pk=KESIF.packet({k:{m5:fast.k['5m'],m15:fast.k['15m'],h1:fast.k['1h'],h4:fast.k['4h'],d1:fast.k['1d']},t:now});}catch{pk=null;}
      if(pk&&fast.hasFlow)return {sc:fast.sc,pk};
      if(pk){
        const [tk,oi,dp,px]=await Promise.all([g('/futures/data/takerlongshortRatio',{symbol:sym,period:'5m',limit:'2'}),g('/futures/data/openInterestHist',{symbol:sym,period:'5m',limit:'4'}),g('/fapi/v1/depth',{symbol:sym,limit:'500'}),g('/fapi/v1/premiumIndex',{symbol:sym})]);
        const mark=finite(px?.markPrice),oiv=Array.isArray(oi)?oi.map(x=>finite(x?.sumOpenInterestValue)).filter(x=>x>0):[];
        const sc={taker:Array.isArray(tk)&&tk.length?finite(tk[tk.length-1]?.buySellRatio):null,imb1:mark?IZ.book(dp,mark)?.imb1??null:null,oiChgPct:oiv.length>=4?Number(((oiv[oiv.length-1]/oiv[0]-1)*100).toFixed(2)):null};
        return {sc,pk};
      }
    }
    const flowJob= Promise.all([g('/futures/data/takerlongshortRatio',{symbol:sym,period:'5m',limit:'2'}),g('/futures/data/openInterestHist',{symbol:sym,period:'5m',limit:'4'}),g('/fapi/v1/depth',{symbol:sym,limit:'500'}),g('/fapi/v1/premiumIndex',{symbol:sym})]);
    const end=now-1,kl=async(i,n)=>{
      if(batch?.reads&&batch.at===now){
        try{return (await reviewFrame(sym,i,n,batch)).data}catch{/* independent request still respects the original cutoff */}
      }
      const z=await g('/fapi/v1/klines',{symbol:sym,interval:i,endTime:String(end),limit:String(n)});return Array.isArray(z)?z:[];};
    // R337: two bounded waves; no speculative orders, no reuse across an hourly close.
    const hc=gxHtf.get(sym);
    let htf=batch?.freshFor!==sym&&hc&&now>=hc.at&&now-hc.at<15*60000&&Math.floor(now/3600000)===Math.floor(hc.at/3600000)?hc.k:null;
    const lower=Promise.all([flowJob,kl('5m',TB.FETCH.m5),kl('15m',TB.FETCH.m15)]);
    const upper=()=>Promise.all([kl('1h',TB.FETCH.h1),kl('4h',TB.FETCH.h4),kl('1d',TB.FETCH.d1)]);
    // Shared reads already enter the same rate limiter. A slow flow request need not pin them.
    const early=!htf&&batch?.reads&&batch.at===now?upper().catch(()=>null):null;
    const [[tk,oi,dp,px],m5,m15]=await lower;
    const mark=finite(px?.markPrice),oiv=Array.isArray(oi)?oi.map(x=>finite(x?.sumOpenInterestValue)).filter(x=>x>0):[];
    const sc={taker:Array.isArray(tk)&&tk.length?finite(tk[tk.length-1]?.buySellRatio):null,imb1:mark?IZ.book(dp,mark)?.imb1??null:null,oiChgPct:oiv.length>=4?Number(((oiv[oiv.length-1]/oiv[0]-1)*100).toFixed(2)):null};
    let pk=null;try{
      if(!htf){
        const [h1,h4,d1]=await (early||upper());
        htf={h1,h4,d1};
        if(h1.length&&h4.length&&d1.length)gxHtf.set(sym,{at:now,k:htf});
      }
      pk=KESIF.packet({k:{m5,m15,...htf},t:now});}catch{pk=null;}
    return {sc,pk};}
  const advisorCache=new Map(),advisorPending=new Map();
  async function decisionAdvisors({body}={}){
    const req=decisionAdvisory.advisorRequest(body),sym=req.symbol,now=clock();
    if(req.valid===false)return {authority:'EVIDENCE_ONLY',available:false,reason:req.reason};
    if(!/^[A-Z0-9]{1,28}USDT$/.test(sym))return {authority:'EVIDENCE_ONLY',available:false,reason:'GOXEL_SYMBOL_INVALID'};
    const openedAt=finite(req.position?.openedAt)??finite(req.lifecycle?.openedAt);
    const key=JSON.stringify([sym,req.position?.side||null,req.position?.entryPrice||null,req.lifecycle?.initialStop||req.position?.stopPrice||null,openedAt]);
    const cached=advisorCache.get(key);if(cached&&now-cached.at<30000)return {...cached,ageMs:now-cached.at};
    if(advisorPending.has(key))return advisorPending.get(key);
    if(advisorPending.size>=2)return {authority:'EVIDENCE_ONLY',available:false,reason:'GOXEL_ADVISOR_BUSY'};
    const work=(async()=>{
      const {sc,pk}=await gxScreens(sym,now);let candles=null;
      if(req.position&&openedAt>0){try{candles=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:'5m',startTime:String(Math.floor(openedAt/KESIF_M5)*KESIF_M5),limit:'1000'}});}catch{}}
      const out=decisionAdvisory.evaluateGoxel({...req,sc,pk,candles,at:now,openedAt});
      advisorCache.set(key,out);while(advisorCache.size>32)advisorCache.delete(advisorCache.keys().next().value);
      return {...out,ageMs:Math.max(0,clock()-now)};
    })();advisorPending.set(key,work);
    try{return await work;}finally{advisorPending.delete(key);}
  }
  // R2544.175 (Codex bulgusu, BULLA 13.11 16:55 bakışı 15.11'de "şimdi" görünüyordu; görünen = gerçek): only lots still open are live; the rest is history
  function goxelLiveView(g){if(!g||typeof g!=='object')return null;const open=new Set(Object.keys(top3State.active||{}));const lots=Array.isArray(g.lots)?g.lots:[];
    const live=lots.filter(x=>x&&x.id&&open.has(x.id)),gone=lots.filter(x=>x&&!(x.id&&open.has(x.id)));
    return {at:g.at??null,ageSec:finite(g.at)?Math.max(0,Math.round((clock()-g.at)/1000)):null,ordered:g.ordered??0,lots:live,
      ...(gone.length?{closedLook:{at:g.at??null,lots:gone.map(x=>({id:x.id||null,symbol:x.symbol,side:x.side,curR:x.curR??null,close:x.close===true}))}}:{})};}
  // R2544.176: its own small loop (once a minute, never two at once), outside Goxel's loop
  let screenGateBusy=false,screenGateAt=0;
  function screenGateLoop(){if(screenGateBusy||clock()-screenGateAt<60000)return;screenGateBusy=true;screenGateAt=clock();screenGateTick().catch(()=>0).finally(()=>{screenGateBusy=false;});}
  async function goxelLive(now,s){
    const seen=[];let ordered=0;
    for(const a of Object.values(top3State.active||{})){
      if(!a||a.deskOrder||!(finite(a.entryPrice)>0)||!(finite(a.stopPct)>0)||!['LONG','SHORT'].includes(a.side))continue;
      const entryAt=Math.floor(finite(a.openedAt)/KESIF_M5)*KESIF_M5,rec={side:a.side,stopPct:finite(a.stopPct)*100,entryAt,horizonH:999,entryPrice:finite(a.entryPrice),done:false};
      const g=async(p,params)=>{try{return await transport._fetchJson('GET',p,{params});}catch{return null;}};
      const k=await g('/fapi/v1/klines',{symbol:a.symbol,interval:'5m',startTime:String(entryAt),limit:'400'});if(!Array.isArray(k))continue;
      const v0=KESIF.goxelLook(rec,k,null,now,{live:true});if(!v0)continue;
      const lossSide=v0.netR<=KESIF.GOXEL_LOSS.maxNetR; // R2544.178: a losing lot is read too (shadow only)
      if(v0.netR<KESIF.GOXEL.minNetR&&!lossSide){a.goxel={at:now,curR:v0.curR,peakR:v0.peakR,netR:v0.netR,watching:false};seen.push({id:a.id,symbol:a.symbol,side:a.side,lane:a.lane||'ILK3',curR:v0.curR,netR:v0.netR,close:false});continue;}
      const [tk,oi,dp]=await Promise.all([g('/futures/data/takerlongshortRatio',{symbol:a.symbol,period:'5m',limit:'2'}),g('/futures/data/openInterestHist',{symbol:a.symbol,period:'5m',limit:'4'}),g('/fapi/v1/depth',{symbol:a.symbol,limit:'500'})]);
      const lastC=TB.rows(k).filter(x=>x.t+KESIF_M5<=now).slice(-1)[0]?.c,oiv=Array.isArray(oi)?oi.map(x=>finite(x?.sumOpenInterestValue)).filter(x=>x>0):[];
      const sc={taker:Array.isArray(tk)&&tk.length?finite(tk[tk.length-1]?.buySellRatio):null,imb1:lastC?IZ.book(dp,lastC)?.imb1??null:null,oiChgPct:oiv.length>=4?Number(((oiv[oiv.length-1]/oiv[0]-1)*100).toFixed(2)):null};
      let pk=null;const pc=gxPk.get(a.symbol);if(pc&&now-pc.at<60000)pk=pc.pk;else try{const end=now-1,kl=async(i,n)=>{const z=await g('/fapi/v1/klines',{symbol:a.symbol,interval:i,endTime:String(end),limit:String(n)});return Array.isArray(z)?z:[];};
        const hc=gxHtf.get(a.symbol);let htf=hc&&now-hc.at<15*60000?hc.k:null;if(!htf){htf={h1:await kl('1h',TB.FETCH.h1),h4:await kl('4h',TB.FETCH.h4),d1:await kl('1d',TB.FETCH.d1)};gxHtf.set(a.symbol,{at:now,k:htf});}
        pk=KESIF.packet({k:{m5:await kl('5m',TB.FETCH.m5),m15:await kl('15m',TB.FETCH.m15),...htf},t:now});gxPk.set(a.symbol,{at:now,pk});}catch{pk=null;}
      const v=KESIF.goxelLook(rec,k,sc,now,{live:true}),pv=v&&pk?KESIF.goxelPro(rec,v,pk):null;if(!pv)continue;
      if(lossSide){const gl=KESIF.goxelLossLook(pv),z=a.goxelLoss||(a.goxelLoss={n:0,firstAt:null,firstR:null,firstWhy:null});z.last={at:now,curR:pv.curR,netR:pv.netR,against:pv.against,big:pv.big,exit:gl?.exit===true};
        if(gl?.exit){z.n++;if(z.firstAt===null){z.firstAt=now;z.firstR=pv.curR;z.firstWhy=gl.why;try{store.journal('GOXEL_LOSS_SHADOW',a.symbol,{id:a.id,lane:a.lane||'ILK3',mode:a.mode||null,side:a.side,curR:pv.curR,netR:pv.netR,against:pv.against,big:pv.big,why:gl.why});}catch{}}}
        a.goxel={at:now,curR:pv.curR,peakR:pv.peakR,netR:pv.netR,against:pv.against,big:pv.big,close:false,watching:false,lossShadow:true,lossExit:gl?.exit===true,screens:pv.screens.map(x=>({k:x.key,a:x.against}))};
        seen.push({id:a.id,symbol:a.symbol,side:a.side,lane:a.lane||'ILK3',real:true,lossShadow:true,model:a.kesif?.model||a.rule||null,curR:pv.curR,peakR:pv.peakR,netR:pv.netR,against:pv.against,big:pv.big,close:false,lossExit:gl?.exit===true,why:gl?.why||null,
          screens:pv.screens.slice(0,5),raw:pv.raw||null,pro:{screens:pv.screens.slice(5),against:pv.against,big:pv.big,needBig:KESIF.GOXEL_LOSS.needBig,need:KESIF.GOXEL_LOSS.needTotal,support:pv.support,atLevel:pv.atLevel,close:false},
          spark:TB.rows(k).filter(c=>c.t>=entryAt-6*KESIF_M5&&c.t+KESIF_M5<=now).slice(-36).map(c=>[c.o,c.h,c.l,c.c]),entry:finite(a.entryPrice)});
        continue;} // GÖLGE: no desk order, no close
      a.goxel={at:now,curR:pv.curR,peakR:pv.peakR,netR:pv.netR,against:pv.against,big:pv.big,needBig:pv.needBig,need:pv.need,close:pv.close,why:pv.why,watching:true,screens:pv.screens.map(x=>({k:x.key,a:x.against}))};
      // R2544.160: the drawing in Office follows a REAL lot first -> its screens, candles and the big screens travel with it
      seen.push({id:a.id,symbol:a.symbol,side:a.side,lane:a.lane||'ILK3',real:true,model:a.kesif?.model||a.rule||null,curR:pv.curR,peakR:pv.peakR,netR:pv.netR,against:pv.against,big:pv.big,close:pv.close,why:pv.why,
        screens:pv.screens.slice(0,5),raw:pv.raw||null,pro:{screens:pv.screens.slice(5),against:pv.against,big:pv.big,needBig:pv.needBig,need:pv.need,support:pv.support,atLevel:pv.atLevel,close:pv.close},
        spark:TB.rows(k).filter(c=>c.t>=entryAt-6*KESIF_M5&&c.t+KESIF_M5<=now).slice(-36).map(c=>[c.o,c.h,c.l,c.c]),entry:finite(a.entryPrice)});
      if(pv.close){a.deskOrder={action:'EXIT',stopPrice:null,at:now,by:'GOXEL'};ordered++;
        const d=a.desk||(a.desk={decisions:[]});(d.decisions||(d.decisions=[])).push({at:now,mark:lastC??null,R:pv.curR,action:'EXIT',judge:'GOXEL',model:'Goxel PRO',reasonTr:String(pv.why||'').slice(0,240),shadow:false,authority:true});
        try{store.journal('GOXEL_LIVE_EXIT',a.symbol,{id:a.id,lane:a.lane||'ILK3',mode:a.mode||null,side:a.side,curR:pv.curR,peakR:pv.peakR,netR:pv.netR,against:pv.against,big:pv.big,why:pv.why});}catch{}}
    }
    s.goxelLiveLast={at:now,lots:seen.slice(0,8),ordered};
    if(ordered){saveTop3State();kickDeskOrders();}else if(seen.length)saveTop3State();
    return ordered;
  }
  const kesifSlim=r=>({id:r.id,model:r.model,symbol:r.symbol,side:r.side,at:r.at,closedAt:r.closedAt??null,done:true,outcome:r.outcome,R:r.R??null,role:r.role??null,sight:r.sight??null,mirrorOf:r.mirrorOf??null,round:r.round??null,stopPct:r.stopPct??null,targetPct:r.targetPct??null,horizonH:r.horizonH??null,conf:r.conf??null,mfeR:r.mfeR??null,maeR:r.maeR??null,hx:r.hx??null,gx:r.gx??null,gp:r.gp??null,why:String(r.why||'').slice(0,160)});
  async function kesifTick(){
    const cfg=kesifCfg();if(!cfg.enabled||kesifBusy)return null;kesifBusy=true;
    try{
      const s=kesifInit(),now=clock();let changed=false;const out={resolved:0,round:null};
      {const sd=kesifImportSeed();if(sd)out.seed=sd;} // R2544.149 the sandbox's experience, once
      if(!finite(s.goxelSince)){s.goxelSince=now;changed=true;} // R2544.154 Goxel watches the forecasts opened from now on
      if(!finite(s.goxelProSince)){s.goxelProSince=now;changed=true;} // R2544.155 Goxel PRO too
      // 1) outcomes: once per closed 5m candle, one klines call per coin with open forecasts
      if(s.open.some(r=>!r.done)&&Math.floor(now/KESIF_M5)!==Math.floor((finite(s.lastResolveAt)||0)/KESIF_M5)){
        s.lastResolveAt=now;const gxSeen=[],gpOn=r=>r.side!=='NONE'&&!String(r.model||'').startsWith('PUSU:')&&!String(r.model||'').startsWith('_')&&finite(r.entryAt)>=finite(s.goxelProSince),gxOn=r=>r.side!=='NONE'&&!String(r.model||'').startsWith('PUSU:')&&!String(r.model||'').startsWith('_')&&finite(r.entryAt)>=s.goxelSince;
        const bySym=new Map();for(const r of s.open)if(!r.done){if(!bySym.has(r.symbol))bySym.set(r.symbol,[]);bySym.get(r.symbol).push(r);}
        for(const [sym,list] of bySym){const from=Math.min(...list.map(r=>r.entryAt));if(now<from+KESIF_M5)continue;
          let k=[];try{k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:'5m',startTime:String(from),limit:'400'}});}catch{continue;}
          for(const r of list){const o=KESIF.resolve(r,k,now);if(!o)continue;Object.assign(r,o);out.resolved++;changed=true;
            if(gxOn(r)&&!r.gx?.closed)r.gx={closed:true,R:r.R??null,by:'PLAN',at:finite(r.closedAt)||now}; // Goxel did not see a reason to leave: the plan's result is his
            if(gpOn(r)&&!r.gp?.closed)r.gp={closed:true,R:r.R??null,by:'PLAN',at:finite(r.closedAt)||now};
            try{store.journal('KESIF_OUTCOME',sym,{id:r.id,model:r.model,side:r.side,outcome:r.outcome,R:r.R??null,stopPct:r.stopPct,targetPct:r.targetPct,horizonH:r.horizonH,mfeR:r.mfeR??null,maeR:r.maeR??null});}catch{}}
          // R2544.154 GOXEL watches the forecasts still open: the screens are read only for a coin where one of them pays after commission
          const watch=list.filter(r=>!r.done&&((gxOn(r)&&!r.gx?.closed)||(gpOn(r)&&!r.gp?.closed))).map(r=>({r,v:KESIF.goxelLook(r,k,null,now)})).filter(x=>x.v);
          if(watch.some(x=>x.v.netR>=KESIF.GOXEL.minNetR)){
            const g=async(p,params)=>{try{return await transport._fetchJson('GET',p,{params});}catch{return null;}};
            const [tk,oi,dp]=await Promise.all([g('/futures/data/takerlongshortRatio',{symbol:sym,period:'5m',limit:'2'}),g('/futures/data/openInterestHist',{symbol:sym,period:'5m',limit:'4'}),g('/fapi/v1/depth',{symbol:sym,limit:'500'})]);
            const lastC=TB.rows(k).filter(x=>x.t+KESIF_M5<=now).slice(-1)[0]?.c;
            const tkr=Array.isArray(tk)&&tk.length?finite(tk[tk.length-1]?.buySellRatio):null,oiv=Array.isArray(oi)?oi.map(x=>finite(x?.sumOpenInterestValue)).filter(x=>x>0):[];
            const sc={taker:tkr,imb1:lastC?IZ.book(dp,lastC)?.imb1??null:null,oiChgPct:oiv.length>=4?Number(((oiv[oiv.length-1]/oiv[0]-1)*100).toFixed(2)):null};
            // R2544.155 GOXEL PRO: the big timeframes of this coin (5m / 15m each candle, 1h / 4h / 1d at most every 15 min) -> the same chart reading the models get
            let pk=null;if(watch.some(x=>gpOn(x.r)&&!x.r.gp?.closed)){try{const end=now-1,kl=async(i,n)=>{const z=await g('/fapi/v1/klines',{symbol:sym,interval:i,endTime:String(end),limit:String(n)});return Array.isArray(z)?z:[];};
              const hc=gxHtf.get(sym);let htf=hc&&now-hc.at<15*60000?hc.k:null;if(!htf){htf={h1:await kl('1h',TB.FETCH.h1),h4:await kl('4h',TB.FETCH.h4),d1:await kl('1d',TB.FETCH.d1)};gxHtf.set(sym,{at:now,k:htf});}
              pk=KESIF.packet({k:{m5:await kl('5m',TB.FETCH.m5),m15:await kl('15m',TB.FETCH.m15),...htf},t:now});}catch{pk=null;}}
            for(const x of watch){if(x.v.netR<KESIF.GOXEL.minNetR){gxSeen.push({...x.v,model:x.r.model,symbol:sym,side:x.r.side});continue;}
              const v0=KESIF.goxelLook(x.r,k,sc,now);if(!v0)continue;const pv=pk&&gpOn(x.r)&&!x.r.gp?.closed?KESIF.goxelPro(x.r,v0,pk):null;
              if(pv&&pv.close){x.r.gp={closed:true,R:pv.R,by:'PRO',at:now,why:pv.why,curR:pv.curR,peakR:pv.peakR};changed=true;
                try{store.journal('GOXEL_PRO_EXIT',sym,{id:x.r.id,model:x.r.model,side:x.r.side,R:pv.R,curR:pv.curR,peakR:pv.peakR,big:pv.big,against:pv.against,why:pv.why});}catch{}}
              const v={...v0,close:x.r.gx?.closed?false:v0.close,pro:pv?{screens:pv.screens.slice(5),against:pv.against,big:pv.big,needBig:pv.needBig,need:pv.need,support:pv.support,atLevel:pv.atLevel,close:pv.close}:null};
              gxSeen.push({...v,model:x.r.model,symbol:sym,side:x.r.side,spark:TB.rows(k).filter(c=>c.t>=x.r.entryAt-6*KESIF_M5&&c.t+KESIF_M5<=now).slice(-36).map(c=>[c.o,c.h,c.l,c.c]),entry:TB.rows(k).find(c=>c.t===x.r.entryAt)?.o??null});
              if(v.close&&!x.r.gx?.closed&&gxOn(x.r)){x.r.gx={closed:true,R:v.R,by:'GOXEL',at:now,why:v.why,curR:v.curR,peakR:v.peakR};changed=true;
                try{store.journal('GOXEL_EXIT',sym,{id:x.r.id,model:x.r.model,side:x.r.side,R:v.R,curR:v.curR,peakR:v.peakR,why:v.why});}catch{}}}
          } else for(const x of watch)gxSeen.push({...x.v,model:x.r.model,symbol:sym,side:x.r.side});}
        s.goxelLast={at:now,watch:gxSeen.sort((a,b)=>(b.netR??-9)-(a.netR??-9)).slice(0,8)};
      }
      const done=s.open.filter(r=>r.done);
      if(done.length){s.open=s.open.filter(r=>!r.done);
        for(const l of done.filter(r=>r.model==='_ETIKET')){const lb=KESIF.labelOf(l);
          if((lb==='UP'||lb==='DOWN')&&Number.isFinite(l.brainP)&&Number.isFinite(l.baseP)){if(!Array.isArray(s.brainCheck))s.brainCheck=[];s.brainCheck.push({at:finite(l.closedAt)||now,p:l.brainP,...(Number.isFinite(l.brainP2)?{p2:l.brainP2}:{}),b:l.baseP,y:lb==='UP'?1:0,ready:l.brainReady===true});s.brainCheck=s.brainCheck.slice(-3000);}
          if(lb){s.matrix=KESIF.matrixAdd(s.matrix||{},l.feats||[],lb,(finite(l.closedAt)-finite(l.entryAt))/3600000);
          try{store.journal('KESIF_MATRIX',l.symbol,{round:l.round,label:lb,hours:Number(((finite(l.closedAt)-finite(l.entryAt))/3600000).toFixed(2)),formations:(l.feats||[]).length});}catch{}}}
        s.closed=[...s.closed,...done.filter(r=>r.model!=='_ETIKET').map(kesifSlim)].slice(-KESIF_KEEP);s.karne=KESIF.karne(s.closed,{now});changed=true;
        const rd=kesifReadiness(now);if(rd.state!==s.readyState){s.readyState=rd.state;try{store.journal(rd.state==='HAZIR'?'BAKIYE_ZAMANI':'BAKIYE_ZAMANI_DEGIL',null,{tr:rd.tr,ready:rd.ready.map(r=>({model:r.model,n:r.n,avgR:r.avgR,lowerR:r.lowerR,oneR:r.oneR,worstLosingStreak:r.worstLosingStreak}))});}catch{}}}
      // R2544.149 İZ: the footprints of bots and market makers on every candidate coin (public data only). Every trace rule ("iz askeri")
      // that fires writes its own forecast; it is scored on the same candles and karne as the models. One open forecast per rule and coin.
      let tick=null;const tickers=async()=>{if(tick===null){try{const x=await transport._fetchJson('GET','/fapi/v1/ticker/24hr');tick=Array.isArray(x)?x:[];}catch{tick=[];}}return tick;};
      const izCache=new Map();
      const izRead=async sym=>{
        const g=async(p,params)=>{try{return await transport._fetchJson('GET',p,{params});}catch{return null;}};
        const kl=(i,n)=>g('/fapi/v1/klines',{symbol:sym,interval:i,endTime:String(now-1),limit:String(n)});
        const [m5,m15,h1,h4,d1,oi,whale,crowd,taker,depth,pi]=await Promise.all([kl('5m',TB.FETCH.m5),kl('15m',TB.FETCH.m15),kl('1h',TB.FETCH.h1),kl('4h',TB.FETCH.h4),kl('1d',TB.FETCH.d1),
          g('/futures/data/openInterestHist',{symbol:sym,period:'5m',limit:'49'}),g('/futures/data/topLongShortPositionRatio',{symbol:sym,period:'5m',limit:'13'}),g('/futures/data/globalLongShortAccountRatio',{symbol:sym,period:'5m',limit:'13'}),
          g('/futures/data/takerlongshortRatio',{symbol:sym,period:'5m',limit:'12'}),g('/fapi/v1/depth',{symbol:sym,limit:'500'}),g('/fapi/v1/premiumIndex',{symbol:sym})]);
        let liq=null;try{const lh=market?.liquidationHistory;if(lh&&typeof lh.clusters==='function'){const c=lh.clusters(sym,null,{sinceMs:3600000});if(c&&finite(c.coverageFromMs)>=3600000)liq={longQ:finite(c.longLiquidatedQuote)??0,shortQ:finite(c.shortLiquidatedQuote)??0};}}catch{}
        let r=null;try{r=IZ.read({m5,m15,h1,oi,whale,crowd,taker,depth,fundingRate:finite(pi?.lastFundingRate),liq,now});}catch{r=null;}
        if(r){izCache.set(sym,r);izRaw.set(sym,{k:{m5,m15,h1,h4,d1},fund:finite(pi?.lastFundingRate),premium:finite(pi?.markPrice)&&finite(pi?.indexPrice)?Number((finite(pi.markPrice)/finite(pi.indexPrice)-1).toFixed(5)):null});}return r;};
      const izRaw=new Map();let btc1h=null;const btc=async()=>{if(btc1h===null){try{const x=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:'BTCUSDT',interval:'1h',endTime:String(Math.floor(now/3600000)*3600000-1),limit:'40'}});btc1h=Array.isArray(x)?x:[];}catch{btc1h=[];}}return btc1h;};
      // R2544.149 the brain learns from EVERY scanned coin (at most once an hour per coin), its probability written before the outcome
      const labelCoin=async(c,r,fired)=>{const raw=izRaw.get(c.symbol);if(!raw)return null;if(!s.labelled||typeof s.labelled!=='object')s.labelled={};
        if(now-(finite(s.labelled[c.symbol])||0)<3600000||s.open.some(x=>!x.done&&x.model==='_ETIKET'&&x.symbol===c.symbol))return null;
        const pk=KESIF.packet({k:{...raw.k,btc1h:await btc()},t:now,context:{change24hPct:c.change24hPct,why:c.why,fund:raw.fund,premium:raw.premium}});if(!pk)return null;
        const feats=[...KESIF.formations(pk),...IZ.feats(r,fired)].sort(),bd=KESIF.band(pk),call=KESIF.brainCall(s.matrix,feats),t=s.matrix?._total||{UP:0,DOWN:0},at=clock(),rid='l'+now.toString(36)+'-'+c.symbol;
        const lab=KESIF.open({model:'_ETIKET',symbol:c.symbol,forecast:{ok:true,direction:'LONG',stopPct:bd,targetPct:bd,horizonH:KESIF.LABEL_H,confidence:null},at,round:rid});if(!lab)return null;
        const p2=KESIF.brain2P(s.matrix,feats);
        Object.assign(lab,{feats,brainP:call.pUp,brainP2:Number(p2.toFixed(4)),baseP:Number(((t.UP+1)/(t.UP+t.DOWN+2)).toFixed(4)),brainReady:call.ready});s.open.push(lab);s.labelled[c.symbol]=now;
        if(!s.open.some(x=>!x.done&&x.model==='BEYIN2'&&x.symbol===c.symbol)){const f2=KESIF.brain2Forecast(s.matrix,p2,bd);if(f2.direction!=='NONE'){const b2=KESIF.open({model:'BEYIN2',symbol:c.symbol,forecast:f2,at,round:rid});if(b2){s.open.push(b2);const tw=KESIF.mirror(b2);if(tw)s.open.push(tw);}}}
        if(call.ready&&!s.open.some(x=>!x.done&&x.model==='BEYIN'&&x.symbol===c.symbol)){const f=KESIF.brainForecast(call,bd);if(f.direction!=='NONE'){const b=KESIF.open({model:'BEYIN',symbol:c.symbol,forecast:f,at,round:rid});if(b){s.open.push(b);const tw=KESIF.mirror(b);if(tw)s.open.push(tw);}}}
        return lab;};
      const kesifWired=typeof deskJudges?.committee?.poll==='function'; // old wiring (no poll): KEŞİF and İZ stay off together, as in R2544.148
      if(kesifWired&&now-(finite(s.lastIzAt)||0)>=cfg.cadenceMin*60000){
        s.lastIzAt=now;changed=true;const tk0=await tickers(),list=KESIF.candidates(tk0,{now,only:kesifUniverse(tk0)}).slice(0,12),fired=[];
        let labels=0;
        for(let i=0;i<list.length;i+=3)await Promise.all(list.slice(i,i+3).map(async c=>{const r=await izRead(c.symbol);const fr=IZ.fire(r);
          try{if(r&&await labelCoin(c,r,fr))labels++;}catch{}
          for(const f of fr){const model='IZ:'+f.name;if(s.open.some(x=>!x.done&&x.model===model&&x.symbol===c.symbol))continue;
            const rec=KESIF.open({model,symbol:c.symbol,forecast:f.forecast,at:clock(),round:'i'+now.toString(36)+'-'+c.symbol});
            if(rec){s.open.push(rec);const tw=KESIF.mirror(rec);if(tw)s.open.push(tw);fired.push({d:f.name,s:c.symbol,side:rec.side,stop:rec.stopPct,why:rec.why});}}}));
        s.izLast={at:now,coins:list.length,read:izCache.size,fired,labels};out.iz={coins:list.length,read:izCache.size,fired:fired.length,labels};
        if(fired.length)try{store.journal('IZ_FIRE',null,{v:IZ.IZ_VERSION,coins:list.length,fired});}catch{}
      }
      // R2544.177 (16.11 gece: KAVA İZ tahmini 00:32:39 -> emir 00:35:02, TAC 01:18:38 -> 01:20:56; sabit kural 3 "gecikme yok"): the word holder's
      // fresh forecast becomes a trade RIGHT AFTER İZ fired - it no longer waits for the committee round below (up to ~2,5 min). Same pass, same rules.
      async function sozPass(){const fresh=s.open.filter(r=>!r.done&&!r.sozTried&&finite(r.at)>=now-10*60000&&['LONG','SHORT'].includes(r.side));
        if(!fresh.length)return;
        const kr=s.karne||KESIF.karne(s.closed,{now}),uni=kesifUniverse(await tickers());
        for(const r of fresh){r.sozTried=true;changed=true;const sig=KESIF.liveSignal(r,kr);if(!sig)continue;
          if(!uni.has(sig.symbol)){sozNote(s,{symbol:sig.symbol,side:sig.side,model:sig.model,at:clock(),opened:false,reason:'KESIF_SOZ_LISTE_DISI'});continue;} // R2544.167
          try{const n=await sozEnter(sig,s);out.soz=[...(out.soz||[]),n];}catch(e){sozNote(s,{...sig,opened:false,reason:String(e?.message||e).slice(0,80)});}}}
      await sozPass();
      // 2) a new round: never while the desk or the entry committee is at work (real positions come first)
      const cm=deskJudges?.committee;
      if(now-(finite(s.lastRoundAt)||0)>=cfg.cadenceMin*60000&&!deskBusy&&entryCommitteeBusy===0&&cm&&typeof cm.poll==='function'){
        s.lastRoundAt=now;changed=true;
        const tick=await tickers();
        for(const k of Object.keys(s.surveyed))if(now-s.surveyed[k]>24*3600000)delete s.surveyed[k];
        const coin=KESIF.nextCoin(KESIF.candidates(tick,{now,only:kesifUniverse(tick)}),s.surveyed,{now});
        if(coin){
          s.surveyed[coin.symbol]=now;
          const end=now-1,get=async(sym,i,lim,e)=>{try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:i,endTime:String(e),limit:String(lim)}});return Array.isArray(k)?k:[];}catch{return [];}};
          const k={m5:await get(coin.symbol,'5m',TB.FETCH.m5,end),m15:await get(coin.symbol,'15m',TB.FETCH.m15,end),h1:await get(coin.symbol,'1h',TB.FETCH.h1,end),h4:await get(coin.symbol,'4h',TB.FETCH.h4,end),d1:await get(coin.symbol,'1d',TB.FETCH.d1,end),
            btc1h:await get('BTCUSDT','1h',40,Math.floor(now/3600000)*3600000-1)};
          const ctx={change24hPct:coin.change24hPct,why:coin.why};
          try{const pi=await transport._fetchJson('GET','/fapi/v1/premiumIndex',{params:{symbol:coin.symbol}});const fr=finite(pi?.lastFundingRate),mk=finite(pi?.markPrice),ix=finite(pi?.indexPrice);if(fr!==null)ctx.fund=fr;if(mk&&ix)ctx.premium=Number((mk/ix-1).toFixed(5));}catch{}
          const packet=KESIF.packet({k,t:now,context:ctx});
          if(packet){
            // R2544.148 BEYNİN MATRİSİ: formations on the screen, the brain's own call, and what the models are told before they forecast
            const izr=izCache.get(coin.symbol)||await izRead(coin.symbol),izf=IZ.fire(izr);if(izr)packet.traces=IZ.view(izr,izf);
            const feats=[...KESIF.formations(packet),...IZ.feats(izr,izf)].sort(),bd=KESIF.band(packet),call=KESIF.brainCall(s.matrix,feats);
            Object.assign(packet,KESIF.brief(s.matrix,feats,call,s.karne,KESIF.brain2View(s.matrix,feats))); // R2544.152 the models get the learning brain's view
            const roundNo=(finite(s.roundNo)||0)+1;s.roundNo=roundNo;const roles={},sight={};let seat=0;
            // R2544.151 SÜRÜ KIRICI: roles in turn (no lens twice before all 7), blind seats read only the screen and the traces
            const promptFor=id=>{const key=MC.memberKey(id),role=KESIF.seatRole(roundNo,seat++),blind=KESIF.BLIND_ROLES.includes(role.key);roles[key]=role.key;sight[key]=blind?'KOR':'GOREN';
              return JSON.stringify({...(blind?KESIF.blindPacket(packet):packet),yourRole:{name:role.key,lens:role.en,...(blind?{seat:'BLIND: on purpose you do not see the desk brain or how the others did; read only the screen and the traces and form your own view'}:{})},yourRecord:KESIF.selfRecord(s.karne,key)});};
            const r=await cm.poll({system:KESIF.SYSTEM,prompt:promptFor,validate:KESIF.valid,parse:KESIF.parse,filter:cfg.providers==='ALL'?null:id=>KESIF_WIDE.test(String(id))});
            const at=clock(),rid='k'+at.toString(36),votes=(r?.votes||[]),okv=votes.filter(v=>v?.ok&&v.vote);
            const recs=okv.map(v=>{const x=KESIF.open({model:MC.memberKey(v.member),symbol:coin.symbol,forecast:v.vote,at,round:rid,img:v.img===true});if(x){x.role=roles[MC.memberKey(v.member)]||null;x.sight=sight[MC.memberKey(v.member)]||null;}return x;}).filter(Boolean);
            const cons=KESIF.consensus(okv.map(v=>v.vote));if(cons){const c=KESIF.open({model:'ORTAK',symbol:coin.symbol,forecast:cons,at,round:rid});if(c)recs.push(c);}
            if(!s.open.some(x=>!x.done&&x.model==='BEYIN'&&x.symbol===coin.symbol)){const bf=KESIF.open({model:'BEYIN',symbol:coin.symbol,forecast:KESIF.brainForecast(call,bd),at,round:rid});if(bf)recs.push(bf);}
            // the neutral label the matrix learns from (not a forecast, never in the karne): up first / down first by the band within LABEL_H
            const lab=KESIF.open({model:'_ETIKET',symbol:coin.symbol,forecast:{ok:true,direction:'LONG',stopPct:bd,targetPct:bd,horizonH:KESIF.LABEL_H,confidence:null},at,round:rid});
            const tt=s.matrix?._total||{UP:0,DOWN:0};
            if(lab&&!s.open.some(x=>!x.done&&x.model==='_ETIKET'&&x.symbol===coin.symbol)){Object.assign(lab,{feats,brainP:call.pUp,baseP:Number(((tt.UP+1)/(tt.UP+tt.DOWN+2)).toFixed(4)),brainReady:call.ready});s.open.push(lab);if(!s.labelled||typeof s.labelled!=='object')s.labelled={};s.labelled[coin.symbol]=now;}
            s.open.push(...recs);
            // R2544.150 PUSU twins (the exact opposite of every directional forecast) + who voted what goes to the learning brain
            for(const x of recs){const tw=KESIF.mirror(x);if(tw)s.open.push(tw);}
            const hs=KESIF.herd(okv.map(v=>v.vote));
            {const lb=s.open.find(x=>!x.done&&x.model==='_ETIKET'&&x.symbol===coin.symbol);
              if(lb){const vf=KESIF.voteFeats(okv.map(v=>({key:MC.memberKey(v.member),direction:v.vote.direction})),roles,cons?.direction||null,hs);lb.feats=[...new Set([...(lb.feats||[]),...vf])].sort();lb.brainP2=Number(KESIF.brain2P(s.matrix,lb.feats).toFixed(4));
                if(!s.open.some(x=>!x.done&&x.model==='BEYIN2'&&x.symbol===coin.symbol)){const f2=KESIF.brain2Forecast(s.matrix,lb.brainP2,bd);const b2=KESIF.open({model:'BEYIN2',symbol:coin.symbol,forecast:f2,at,round:rid});if(b2){s.open.push(b2);recs.push(b2);if(f2.direction!=='NONE'){const tw=KESIF.mirror(b2);if(tw)s.open.push(tw);}}}}}
            const row={id:rid,at,symbol:coin.symbol,roundNo,herd:hs,why:coin.why,change24hPct:coin.change24hPct,asked:r?.asked??votes.length,answered:okv.length,band:bd,formations:feats.length,
              brain:{ready:call.ready,rounds:call.rounds,pUp:call.pUp,used:call.used.slice(0,4)},errors:votes.filter(v=>!v?.ok).map(v=>({m:MC.memberKey(v.member),e:String(v.error||'').slice(0,60)})).slice(0,12),
              forecasts:recs.map(x=>({m:x.model,d:x.side,s:x.stopPct??null,g:x.targetPct??null,h:x.horizonH??null,c:x.conf??null,why:x.why,r:x.role||null,k:x.sight||null,trap:x.trap||null}))};
            s.rounds=[row,...s.rounds].slice(0,60);out.round={symbol:coin.symbol,answered:okv.length,asked:row.asked};
            try{store.journal('KESIF_FORECAST',coin.symbol,row);}catch{}
          }
        }
      }
      // R2544.158 KEŞİF-SÖZ: a word holder's fresh forecast becomes a real trade at once; GOXEL PRO decides the exits of every open lot
      await sozPass(); // R2544.177: forecasts of the committee round (above) - the İZ forecasts were already taken right after İZ
      // R2544.163: Goxel's live exits run in goxelLiveTick (every ~30 s); the hand-close book once per 5m candle here
      if(sozWired()&&Math.floor(now/KESIF_M5)!==Math.floor((finite(s.lastUserCloseAt)||0)/KESIF_M5)){s.lastUserCloseAt=now;changed=true;try{out.userClose=await userCloseTick(now);}catch{}} // R2544.161
      if(changed)saveKesif();
      kesifLastError=null;return out;
    }catch(e){kesifLastError=String(e?.message||e).slice(0,160);return null;}
    finally{kesifBusy=false;}
  }
  function kesifReadiness(now=clock()){let c={};try{c=top3Lib.readTop3Config(root)||{};}catch{}return KESIF.readiness(kesifInit().closed,{marginQuote:finite(c.marginQuote)??30,leverage:Math.max(10,finite(c.leverage)??10),now});}
  function kesifStatus(){const s=kesifInit(),cfg=kesifCfg(),now=clock();
    return {ok:true,version:KESIF.KESIF_VERSION,shadow:true,enabled:cfg.enabled,cadenceMin:cfg.cadenceMin,providers:cfg.providers,wired:typeof deskJudges?.committee?.poll==='function',
      lastRoundAt:finite(s.lastRoundAt)?new Date(s.lastRoundAt).toISOString():null,nextRoundAt:cfg.enabled?new Date((finite(s.lastRoundAt)||now)+cfg.cadenceMin*60000).toISOString():null,
      counts:{open:s.open.filter(r=>r.model!=='_ETIKET').length,labelsOpen:s.open.filter(r=>r.model==='_ETIKET').length,closed:s.closed.length,scored:s.closed.filter(r=>Number.isFinite(r.R)).length,none:s.closed.filter(r=>r.outcome==='NONE').length,rounds:s.rounds.length},
      karne:s.karne||KESIF.karne(s.closed,{now}),matrix:KESIF.matrixView(s.matrix),open:s.open.filter(r=>r.model!=='_ETIKET').slice(-60).map(r=>({model:r.model,symbol:r.symbol,side:r.side,at:r.at,stopPct:r.stopPct,targetPct:r.targetPct,horizonH:r.horizonH,conf:r.conf,why:r.why})),
      recent:s.closed.filter(r=>Number.isFinite(r.R)).slice(-40).reverse(),rounds:s.rounds.slice(0,8),lastError:kesifLastError,
      iz:{version:IZ.IZ_VERSION,detectors:IZ.DETECTORS,last:s.izLast||null,open:s.open.filter(r=>String(r.model).startsWith('IZ:')).length},seed:s.seed||null,
      learning:KESIF.learningCheck(s.brainCheck),learning2:KESIF.learningCheck(s.brainCheck,'p2'),human:KESIF.humanBook(s.closed),goxel:{since:finite(s.goxelSince)||null,proSince:finite(s.goxelProSince)||null,rules:KESIF.GOXEL,proRules:KESIF.GOXEL_PRO,book:KESIF.goxelBook(s.closed,finite(s.goxelSince)||0),last:s.goxelLast||null},brain2:{n:(s.matrix?._total?.UP||0)+(s.matrix?._total?.DOWN||0),minN:KESIF.B2.minLabels,top:KESIF.brain2Top(s.matrix,10)},
      herd:(()=>{const h=s.rounds.slice(0,20).map(r=>r.herd).filter(Number.isFinite);return h.length?{avg:Number((h.reduce((a,b)=>a+b,0)/h.length).toFixed(2)),n:h.length}:null;})(),
      roles:KESIF.ROLES.map(r=>({key:r.key,tr:r.tr})),
      soz:(()=>{const c=readSozConfig(),kr=s.karne||KESIF.karne(s.closed,{now});return {...c,name:KESIF.SOZ.name,holders:[...KESIF.wordHolders(kr)],weakHolder:KESIF.bestCandidate(kr),minWord:KESIF.MIN_WORD,
        active:Object.values(top3State.active||{}).filter(a=>a?.lane==='KESIF').map(a=>({id:a.id,symbol:a.symbol,side:a.side,mode:a.mode,model:a.kesif?.model||null,entryPrice:a.entryPrice,stopPct:a.stopPct,leverage:a.leverage,openedAt:a.openedAt,goxel:a.goxel||null})),
        recent:(s.sozRecent||[]).slice(0,10),goxelLive:goxelLiveView(s.goxelLiveLast),goxelLiveError:s.goxelLiveError||null};})(),
      // R2544.168: was a second 'human' key that silently replaced the robot-rule book (R2544.153); at 8 hand closes the Office card crashed
      teacher:(()=>{try{return KESIF.humanTeacher([...(top3State.lessons||[]),...(z5State().lessons||[])]);}catch{return null;}})(), // R2544.161
      goxelLoss:(()=>{try{return KESIF.goxelLossBook([...(top3State.lessons||[]),...(z5State().lessons||[])]);}catch{return null;}})(), // R2544.178
      closers:(()=>{try{return KESIF.closerBook([...(top3State.lessons||[]),...(z5State().lessons||[])]);}catch{return null;}})(), // R2544.166
      sight:(()=>{const g=k=>{const l=s.closed.filter(r=>r.sight===k&&Number.isFinite(r.R));return {n:l.length,avgR:l.length?Number((l.reduce((a,r)=>a+r.R,0)/l.length).toFixed(3)):null,hitPct:l.length?Math.round(l.filter(r=>r.R>0).length/l.length*100):null};};return {KOR:g('KOR'),GOREN:g('GOREN')};})(),
      readiness:kesifReadiness(now)};}
  function configureKesif(patch={}){const s=kesifInit(),x=s.settings;
    if(typeof patch.enabled==='boolean')x.enabled=patch.enabled;
    if(finite(patch.cadenceMin)!==null)x.cadenceMin=Math.max(5,Math.min(120,finite(patch.cadenceMin)));
    if(patch.providers==='ALL'||patch.providers==='WIDE')x.providers=patch.providers;
    if(patch.soz&&typeof patch.soz==='object')writeSozConfig(patch.soz); // R2544.158 KEŞİF-SÖZ / Goxel çıkış switches
    saveKesif();try{store.journal('KESIF_SETTINGS',null,{...kesifCfg(),source:String(patch.source||'').slice(0,40)});}catch{}
    return {ok:true,...kesifCfg()};}
  // R2544.176: the entry screen before the order (same TB.entryPacket / screenFacts as the committee photo), at most SCREEN_GATE.timeoutMs
  function screenGateOn(){try{const c=JSON.parse(fs.readFileSync(path.join(String(root),'config','screen-gate.json'),'utf8'));return c?.enabled!==false;}catch{return true;}}
  async function entryScreenFacts({symbol,side,rule,entry,stop,target}){
    if(!(entry>0&&stop>0&&target>0))return null;
    const t=clock(),end=t-1,get=async(sym,i,lim,e)=>{try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:i,endTime:String(e),limit:String(lim)}});return Array.isArray(k)?k:[];}catch{return [];}};
    const work=(async()=>{const [m5,m15,h1,h4,d1,btc1h]=await Promise.all([get(symbol,'5m',TB.FETCH.m5,end),get(symbol,'15m',TB.FETCH.m15,end),get(symbol,'1h',TB.FETCH.h1,end),get(symbol,'4h',TB.FETCH.h4,end),get(symbol,'1d',TB.FETCH.d1,end),get('BTCUSDT','1h',40,Math.floor(t/3600000)*3600000-1)]);
      return TB.screenFacts(TB.entryPacket({k:{m5,m15,h1,h4,d1,btc1h},plan:{side,rule,entry,stop,target},t,trigger:null,management:null,flags:[],experience:null,context:{}}));})();
    let timer=null;return Promise.race([work.finally(()=>clearTimeout(timer)),new Promise(res=>{timer=setTimeout(()=>res(null),top3Lib.SCREEN_GATE.timeoutMs);})]);
  }
  // R2544.176: the blocked plans are measured forward on their own 5m candles (max 2 per call)
  async function screenGateTick(){
    const list=Array.isArray(top3State.screenGate)?top3State.screenGate:[];let did=0;
    for(const c of list){if(did>=2)break;if(c.result||clock()<c.at+10*60000)continue;did++;
      try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:c.symbol,interval:'5m',startTime:String(c.at),limit:'300'}});
        const r=top3Lib.screenGateOutcome(c,Array.isArray(k)?k:[],{now:clock()});if(r){c.result=r;saveTop3State();try{store.journal('ENTRY_SCREEN_GATE_OUTCOME',c.symbol,{id:c.id,...r});}catch{}}}catch{}}
    return did;
  }
  async function entryCommitteeShadow(lot){
    // R2544.118: the entry screen is stored as numbers for the brain even when the committee cannot vote
    if(!lot||(lot.entryFeatures?.committee&&lot.entryFeatures?.screenFacts)||entryCommitteeBusy>=3)return null;
    entryCommitteeBusy++;
    try{
      const t=finite(lot.openedAt)||clock(),end=t-1,get=async(sym,i,lim,e)=>{try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:i,endTime:String(e),limit:String(lim)}});return Array.isArray(k)?k:[];}catch{return [];}};
      const k={m5:await get(lot.symbol,'5m',TB.FETCH.m5,end),m15:await get(lot.symbol,'15m',TB.FETCH.m15,end),h1:await get(lot.symbol,'1h',TB.FETCH.h1,end),h4:await get(lot.symbol,'4h',TB.FETCH.h4,end),d1:await get(lot.symbol,'1d',TB.FETCH.d1,end),
        btc1h:await get('BTCUSDT','1h',40,Math.floor(t/3600000)*3600000-1)};
      const e=finite(lot.entryPrice),st=finite(lot.initialStopPrice)??finite(lot.stopPrice),tp=finite(lot.tpPrice);if(!(e>0&&st>0&&tp>0))return null;
      const rule=lot.lane==='ZIRVE5'?(lot.side==='LONG'?'ZIRVE5_FIBO_LONG':'ZIRVE5_FIBO_SHORT'):lot.rule;
      const f0=lot.entryFeatures||{},z5=lot.lane==='ZIRVE5';let mg=null;try{mg=committeeManagement(z5?z5Lib.readConfig(root):top3Lib.readTop3Config(root),lot.side,z5);}catch{}
      const packet=TB.entryPacket({k,plan:{side:lot.side,rule,entry:e,stop:st,target:tp},t,trigger:f0.trig||null,management:mg,flags:f0.ruleFlags||[],experience:f0.brain||f0.similar||null,
        context:{rank:f0.rank??null,rankName:z5?'volatility rank (top 5)':'24h gainer rank',fund:f0.fund??null,premium:f0.premium??null}});
      {const sf=TB.screenFacts(packet);if(sf){const ef=(lot.entryFeatures||(lot.entryFeatures={}));ef.screenFacts=sf;
        // R2544.173: a KEŞİF-SÖZ lot gets the brain's view the moment its entry screen exists (earlier REAL KEŞİF-SÖZ trades on the same screen +
        // the word holder's REAL record) -> position-desk entryInfo -> desk and JEV management read it. Information only: no veto, no order.
        // Codex M5: only trades CLOSED BEFORE this lot opened (P1); the cases keep their lesson id + times so "which lesson reached which decision" is provable
        if(lot.lane==='KESIF'){try{const pool=top3State.lessons||[],mode=lot.mode==='TEST'?'TEST':'LIVE',sc=top3Lib.kesifScreenCases(pool,lot.side,sf,{before:t,mode});
          ef.similar={...similarKeep(sc),version:sc.version,mode,cases:sc.cases.map(c=>({id:c.id,symbol:c.symbol,R:c.R,exit:c.exit,at:c.at,closedAt:c.closedAt}))};ef.experience=top3Lib.kesifModelBook(pool,ef.kesif&&ef.kesif.model,{before:t});}catch{}}
        saveTop3State();}}
      if(lot.entryFeatures?.committee||!deskJudges?.committee||typeof deskJudges.committee.decide!=='function')return null;
      const r=await deskJudges.committee.decide({system:TB.ENTRY_SYSTEM,prompt:JSON.stringify(packet),validate:TB.validEntry,parse:TB.parseEntry,field:'decision',fallback:'SKIP',roles:TB.ENTRY_ROLES,size:ENTRY_TEAM});
      const slim=a=>(a||[]).map(v=>({m:String(v.member).replace(/^ROUTER:|^FREE:|^OR:/,''),s:v.seat||null,d:v.vote?.decision||'ERR',p:finite(v.vote?.pTarget),why:String(v.vote?.reasonTr||v.error||'').slice(0,220),...(v.img?{img:true}:{}),...(v.compact?{cmp:true}:{}),...(v.imgError?{imgErr:String(v.imgError).slice(0,80)}:{})}));
      const f=lot.entryFeatures||(lot.entryFeatures={});
      f.committee=r?.ok?{at:clock(),decision:r.final,consensus:r.consensus,rounds:r.rounds,votes:slim(r.round2||r.votes),round1:slim(r.votes),shadow:true,version:TB.TB_VERSION}:{at:clock(),error:r?.reason||'FAILED',shadow:true};
      saveTop3State();
      try{store.journal('TRADER_COMMITTEE_ENTRY',lot.symbol,{id:lot.id,rule,lane:lot.lane||'ILK3',...f.committee});}catch{}
      return f.committee;
    }catch{return null;}
    finally{entryCommitteeBusy--;}
  }
  // R2544.89 kurul kapısı: sinyal anında, ŞİMDİYE kadar kapanmış mumlarla aynı ekran; en çok 150 sn. TAKE değilse veto.
  // Kurul cevap veremezse (sağlıklı üye yok / zaman aşımı) kural devam eder: kullanıcı modeller kapalıyken de çalışsın istedi.
  // R2544.114: the committee is told the REAL management of this lot (İlk 3 erken LONG moves the stop to entry at +1R - the old text hid it)
  function committeeManagement(cfg,side,z5){try{
    const p=z5?top3PartialCfg({z5:true,z5cfg:cfg}):top3PartialCfg({v2:true},cfg),be=z5?null:finite((side==='LONG'?cfg.early:cfg.top)?.beAtR),hold=finite(z5?cfg.maxHoldH:(side==='LONG'?cfg.early:cfg.top)?.maxHoldH)??24,out=[];
    if(be>0)out.push(`at +${be}R the stop moves to entry (a later return to entry closes at about 0R)`);
    if(p?.enabled)out.push(`${Math.round((p.share??0.5)*100)}% is closed at +${p.atR}R and the rest moves to break-even`);
    out.push('the rest runs to the target',`exit after ${hold} h at the latest`);return out.join('; ');}catch{return null;}}
  const ENTRY_TEAM=99; // R2544.137 (kullanıcı 09.11: "hedef koyma, ne kadar çok model oturacaksa otursun"): every healthy member; the entry vote never blocks
  // (old:  // R2544.117: 9 -> 5 (03.11 06:00 Gemini günlük kotası bitti, kurul 1/15; giriş oyu artık engellemiyor, öğrenme için) | R2544.115 (kullanıcı 02.11: "resim kabul eden bütün modelleri bu iş için görevlendir"): 9 seats at the entry, image models first
  // R2544.131 (kullanıcı 09.11: "kaldıraç min 10x, üstünü kurul güvene göre belirleyecek; JEV açıkken JEV + kurul, son söz JEV; işlemlerde
  // gecikme istemiyorum"): the fastest healthy committee members get the entry screen (compact) and choose 10..20x; at most LEV_VOTE_MS,
  // one round, a time-out never makes a member sick. No answer -> null (the lane's setting, never below 10x). It runs alongside JEV.
  const LEV_VOTE_MS=8000;
  async function quickLeverage({symbol,side,rule,entry,stop,target,trigger=null,context=null,experience=null,flags=[]}){
    const t0=clock();
    if(!deskJudges?.committee||typeof deskJudges.committee.quick!=='function')return {leverage:null,error:'COMMITTEE_NOT_WIRED',ms:0};
    if(!(entry>0&&stop>0&&target>0))return {leverage:null,error:'PLAN_INVALID',ms:0};
    try{
      const end=t0-1,get=async(sym,i,lim,e)=>{try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:i,endTime:String(e),limit:String(lim)}});return Array.isArray(k)?k:[];}catch{return [];}};
      const [m5,m15,h1]=await Promise.all([get(symbol,'5m',TB.FETCH.m5,end),get(symbol,'15m',TB.FETCH.m15,end),get(symbol,'1h',TB.FETCH.h1,end)]);
      const packet=TB.compactPacket(TB.entryPacket({k:{m5,m15,h1,h4:[],d1:[],btc1h:[]},plan:{side,rule,entry,stop,target},t:t0,trigger,context:context||{},experience,flags}));
      const left=Math.max(1500,LEV_VOTE_MS-(clock()-t0));
      let timer=null;const r=await Promise.race([Promise.resolve(deskJudges.committee.quick({system:TB.LEVERAGE_SYSTEM,prompt:JSON.stringify(packet),validate:TB.validLeverage,parse:TB.parseLeverage,size:3,callTimeoutMs:left})).finally(()=>clearTimeout(timer)),
        new Promise(res=>{timer=setTimeout(()=>res({ok:false,reason:'LEV_VOTE_TIMEOUT',votes:[]}),left+500);})]);
      const votes=(r?.votes||[]).map(v=>({m:String(v.member).replace(/^ROUTER:|^FREE:|^OR:/,''),lev:v.vote?.leverage??null,c:v.vote?.confidence??null,why:String(v.vote?.reasonTr||v.error||'').slice(0,160)}));
      return {leverage:TB.leverageOf(r?.votes),votes,ms:clock()-t0,error:r?.ok?null:(r?.reason||'NO_ANSWER')};
    }catch(e){return {leverage:null,error:String(e?.message||e).slice(0,80),ms:clock()-t0};}
  }
  // the final word: JEV's choice when JEV answered, else the committee's, else the lane setting; always 10..20x before the safety caps
  function leverageChoice(jev,lv,cfg){
    const set=Math.max(TB.LEVERAGE_MIN,finite(cfg?.leverage)??TB.LEVERAGE_MIN);
    if(jev&&jev.ok===true&&finite(jev.leverage)!==null)return {want:Math.max(TB.LEVERAGE_MIN,Math.min(TB.LEVERAGE_MAX,jev.leverage)),by:'JEV'};
    if(lv&&finite(lv.leverage)!==null)return {want:lv.leverage,by:'KURUL'};
    return {want:Math.min(set,TB.LEVERAGE_MAX),by:'AYAR'};
  }
  async function committeeEntryGate({symbol,side,rule,entry,stop,target,trigger=null,management=null,context=null,experience=null,flags=[]}){
    const t0=clock();
    if(!deskJudges?.committee||typeof deskJudges.committee.decide!=='function')return {veto:false,record:{at:t0,error:'COMMITTEE_NOT_WIRED',fallback:'RULE',authority:true}};
    try{
      const end=t0-1,get=async(sym,i,lim,e)=>{try{const k=await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol:sym,interval:i,endTime:String(e),limit:String(lim)}});return Array.isArray(k)?k:[];}catch{return [];}};
      const k={m5:await get(symbol,'5m',TB.FETCH.m5,end),m15:await get(symbol,'15m',TB.FETCH.m15,end),h1:await get(symbol,'1h',TB.FETCH.h1,end),h4:await get(symbol,'4h',TB.FETCH.h4,end),d1:await get(symbol,'1d',TB.FETCH.d1,end),btc1h:await get('BTCUSDT','1h',40,Math.floor(t0/3600000)*3600000-1)};
      if(!(entry>0&&stop>0&&target>0))return {veto:false,record:{at:t0,error:'COMMITTEE_PLAN_INVALID',fallback:'RULE',authority:true}};
      // R2544.115: funding / mark premium for crowding (ZİRVE-5 had none); one light public call, failure = no line
      let ctx={...(context||{})};if(finite(ctx.fund)===null){try{const pi=await transport._fetchJson('GET','/fapi/v1/premiumIndex',{params:{symbol}});const fr=finite(pi?.lastFundingRate),mk=finite(pi?.markPrice),ix=finite(pi?.indexPrice);
        if(fr!==null)ctx.fund=fr;if(mk&&ix)ctx.premium=Number((mk/ix-1).toFixed(5));}catch{}}
      const packet=TB.entryPacket({k,plan:{side,rule,entry,stop,target},t:t0,trigger,management,context:ctx,experience,flags});
      let gateTimer=null; // R2544.90: cleared when the committee answers
      const r=await Promise.race([Promise.resolve(deskJudges.committee.decide({system:TB.ENTRY_SYSTEM,prompt:JSON.stringify(packet),validate:TB.validEntry,parse:TB.parseEntry,field:'decision',fallback:'SKIP',roles:TB.ENTRY_ROLES,size:ENTRY_TEAM})).finally(()=>clearTimeout(gateTimer)),
        new Promise(res=>{gateTimer=setTimeout(()=>res({ok:false,reason:'COMMITTEE_TIMEOUT'}),150000);})]);
      const slim=a=>(a||[]).map(v=>({m:String(v.member).replace(/^ROUTER:|^FREE:|^OR:/,''),s:v.seat||null,d:v.vote?.decision||'ERR',p:finite(v.vote?.pTarget),why:String(v.vote?.reasonTr||v.error||'').slice(0,220),...(v.img?{img:true}:{}),...(v.compact?{cmp:true}:{}),...(v.imgError?{imgErr:String(v.imgError).slice(0,80)}:{})}));
      if(!r?.ok)return {veto:false,record:{at:clock(),error:r?.reason||'FAILED',fallback:'RULE',authority:true,ms:clock()-t0}};
      // R2544.98 "mütabık": only an AGREED skip blocks (unanimous or majority after debate, >= 2 voters); one voter or no majority -> the rule decides
      const agreed=['UNANIMOUS','MAJORITY_AFTER_DEBATE'].includes(r.consensus)&&(r.voters||0)>=2;
      try{const ring=top3State.cmRecent||(top3State.cmRecent=[]);ring.unshift({at:clock(),symbol,side,rule,d:r.final,ag:agreed,c:r.consensus,blocked:agreed&&r.final!=='TAKE',v:slim(r.round2||r.votes).map(x=>({m:x.m,d:x.d}))});if(ring.length>10)ring.length=10;}catch{} // R2544.98 telefon: kurulun son giriş kararları
      // R2544.116 (kullanıcı 03.11: "sen onun boğazını sıkıyorsun"): the desk stops a trade only when its OWN numbers say it loses -
      // the average pTarget of its final votes under the break-even hit rate of this target. A SKIP while its own odds are above
      // break-even does not block (02.11: 65 of 68 exam SKIPs and 6 of 6 live SKIPs were like that).
      const fin=(r.round2&&r.round2.length?r.round2:r.votes)||[],ps=fin.filter(v=>v?.ok&&v.vote).map(v=>finite(v.vote.pTarget)).filter(x=>x!==null);
      const tR=finite(packet.plan?.targetR),pAvg=ps.length?Math.round(ps.reduce((a,b)=>a+b,0)/ps.length):null,breakEven=tR>0?Math.round(100/(1+tR)):null;
      const ownOddsOk=pAvg!==null&&breakEven!==null&&pAvg>=breakEven,skipAgreed=agreed&&r.final!=='TAKE',veto=skipAgreed&&!ownOddsOk;
      return {veto,record:{at:clock(),decision:skipAgreed&&ownOddsOk?'TAKE_BY_OWN_ODDS':agreed?r.final:'RULE',committeeDecision:r.final,ownOdds:{pAvg,breakEven},agreed,consensus:r.consensus,voters:r.voters||null,rounds:r.rounds,plan:{entry,stop,target,targetR:packet.plan?.targetR??null},screenTally:packet.screen?.timeframeTally||null,votes:slim(r.round2||r.votes),round1:slim(r.votes),authority:true,ms:clock()-t0,version:TB.TB_VERSION}};
    }catch(e){return {veto:false,record:{at:clock(),error:String(e?.message||e).slice(0,120),fallback:'RULE',authority:true}};}
  }
  // R2544.117 masa gürültü koruması -> R2544.163 KAPALI (kullanıcı 12.11: "çık, tut, gir emirler anlık uygulanmalı, açık işlemde beklemek olmaz";
  // sabit kural 5: risk azaltan emirler anında). 12.11 PLAY: kurul -0,31R'de ÇIK dedi, koruma tuttu, -0,72R'de kapandı. Yalnız _testDeskGuard açar.
  const DESK_GUARD={enabled:false,minOpenMin:30,failR:-0.6,protectR:1};
  // R2544.127: a lane is JEV + KURUL when both switches are on; the lane's own config
  function jevKurul(c){return c?.jevMode===true&&c?.committeeMode===true;}
  function jevSaysNo(j){return j?.ok===true&&j?.called===true&&j?.decision==='REJECT_ENTRY';} // R2544.189: yalnız JEV'in gerçek cevabı; hata/kredisizlik "hayır" sayılmaz
  function laneCfgOf(a){try{return a?.lane==='ZIRVE5'?z5Lib.readConfig(root):top3Lib.readTop3Config(root);}catch{return null;}}
  function deskAuthority(a){try{return (a?.lane==='ZIRVE5'?z5Lib.readConfig(root):top3Lib.readTop3Config(root)).committeeMode===true;}catch{return false;}}
  // R2544.89 masanın yetkili emri: yalnız AZALTAN (yarısını kapat = kâr korumayı şimdi al + kalan başabaşa, stopu yaklaştır, çık).
  // Bir kez denenir, 10 dk'dan eskiyse düşer; emir yalnız başlatma (arm) varken; stop asla uzaklaşmaz.
  // R2544.142 (kullanıcı 10.11: "Office'te pozisyonu direk kapat butonu ekle; kâr seviyesinde ters bir durum gördüğümde kapatabileyim"):
  // the user's close uses the same order path as the desk's EXIT (market, reduce-only, stop / target / partial orders cancelled),
  // recorded as TOP3_USER_CLOSE (cut short by the user: neither a stop nor a desk decision). TEST = LIVE; LIVE needs confirm 'LIVE'.
  async function userCloseLot({id,confirm}={}){
    const a=Object.values(top3State.active||{}).find(x=>x&&x.id===String(id||''));
    if(!a)return {ok:false,reasons:['LOT_NOT_FOUND']};
    if(a.closing)return {ok:false,reasons:['LOT_ALREADY_CLOSING']};
    if(a.mode==='LIVE'&&String(confirm||'').toUpperCase()!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
    if(a.deskOrder?.by==='USER')return {ok:true,symbol:a.symbol,id:a.id,already:true};
    const now=clock();a.deskOrder={action:'EXIT',stopPrice:null,at:now,by:'USER'};
    const d=a.desk||(a.desk={decisions:[]});(d.decisions||(d.decisions=[])).push({at:now,mark:finite(a.lastMark),R:null,action:'EXIT',judge:'USER',model:'kullanıcı (Office)',reasonTr:'kullanıcı Office’ten kapattı',shadow:false,authority:true});
    try{store.journal('USER_CLOSE_REQUEST',a.symbol,{id:a.id,lane:a.lane||'ILK3',mode:a.mode||null});}catch{}
    saveTop3State();
    // like a fresh desk order (R2544.130): carried out now when no lane tick runs, otherwise right after it
    if(!top3Busy){try{await top3Settle();}catch{}}else kickDeskOrders();
    const gone=!Object.values(top3State.active||{}).some(x=>x&&x.id===a.id);
    return {ok:true,symbol:a.symbol,id:a.id,lane:a.lane||'ILK3',closed:gone};
  }
  async function deskExecute(a,amt,mark,creds){
    const o=a.deskOrder;if(!o)return null;
    // R2544.123 (kullanıcı 04.11: "komut verildikten sonra ekranda kalıyor, emir gerçekleşmedi hissi veriyor"): the decision itself now says
    // what happened to its order (done / failed / skipped / expired, when, at what price) so Office can show it next to the command
    const rec=(a.desk?.decisions||[]).find(d=>d&&d.at===o.at)||null;
    const J=(k,p)=>{try{store.journal(k,a.symbol,{id:a.id,lane:a.lane||'ILK3',action:o.action,...p});}catch{}
      if(rec){const kind=k.replace('POSITION_DESK_',''),ok=['EXIT','PARTIAL','STOP'].includes(kind);rec.done={ok,kind,at:clock(),price:finite(p?.price)??finite(p?.stopPrice)??null,reason:ok?null:String(p?.reason||kind).slice(0,80)};try{saveTop3State();}catch{}}};
    if(clock()-o.at>10*60000){a.deskOrder=null;J('POSITION_DESK_ORDER_EXPIRED',{});return null;}
    // R2544.147 (11.11: the PC restarted at 03:49 with a LIVE lot open; the core came up disarmed and two desk EXITs (07:57 -0,93R, 08:27)
    // waited 10 min for the arm and expired - the lot then hit its stop. The user's own Kapat would have waited the same way).
    // Sabit kural 5: risk-reducing orders are carried out at once. An order on an OPEN lot only reduces it (market reduce-only /
    // a stop moved toward profit), so it runs without the arm when (a) the user sent it, or (b) the arm was lost without the user's
    // will (start-up fail-closed, expiry). After the user's own stop (Durdur / disarm) the desk still waits, as before.
    if(!armedNow()&&!(o.by==='USER'||['STARTUP_FAIL_CLOSED','ARM_EXPIRED'].includes(String(lastDisarmReason||'')))){a.exitWaiting='DESK_WAITING_ARM';return null;}
    a.deskOrder=null;const L=a.side==='LONG',held=Math.min(Math.abs(amt),a.quantity);
    if(o.action==='EXIT'){
      const r=await top3CloseMarket(a,held);if(!r.ok){J('POSITION_DESK_EXIT_FAILED',{reason:r.reason});return null;}
      for(const id of [a.stopAlgoId,a.tpAlgoId,a.part&&!a.part.done?a.part.algoId:null])if(id!==null&&id!==undefined)try{await transport.cancelAlgoOrder({algoId:id,credentials:creds});}catch{}
      J('POSITION_DESK_EXIT',{price:r.avgPrice,mark,by:o.by||null});top3Finish(a,{exitReason:o.by==='USER'?'TOP3_USER_CLOSE':'TOP3_DESK_EXIT',exitPrice:r.avgPrice});return 'CLOSED';
    }
    if(o.action==='TAKE_PARTIAL'){
      const p=a.part;
      if(p&&!p.skipped&&!p.done&&finite(p.qty)>0&&p.qty<held){ // the planned kâr koruma, now: the existing partial logic then moves the rest to break-even
        const r=await top3CloseMarket(a,p.qty);if(!r.ok){J('POSITION_DESK_PARTIAL_FAILED',{reason:r.reason});return null;}
        if(p.algoId!==null&&p.algoId!==undefined)try{await transport.cancelAlgoOrder({algoId:p.algoId,credentials:creds});}catch{}
        Object.assign(p,{done:true,filledAt:clock(),bePending:true,byDesk:true,restQty:Number((held-p.qty).toFixed(12))});a.quantity=p.restQty;
        J('POSITION_DESK_PARTIAL',{qty:p.qty,price:r.avgPrice,rest:a.quantity,how:'PLANNED_PARTIAL_NOW'});return 'PARTIAL';
      }
      const step=finite(a.lotStep);if(!(step>0)){J('POSITION_DESK_PARTIAL_SKIPPED',{reason:'NO_LOT_STEP'});return null;}
      const q=burstFloor(held*0.5,step);if(!(q>0&&held-q>0)){J('POSITION_DESK_PARTIAL_SKIPPED',{reason:'SIZE_TOO_SMALL'});return null;}
      const r=await top3CloseMarket(a,q);if(!r.ok){J('POSITION_DESK_PARTIAL_FAILED',{reason:r.reason});return null;}
      a.quantity=Number((held-q).toFixed(12));J('POSITION_DESK_PARTIAL',{qty:q,price:r.avgPrice,rest:a.quantity,how:'HALF_OF_REST'});return 'PARTIAL';
    }
    if(o.action==='TIGHTEN_STOP'){
      const tick=finite(a.tickSize)||0,px=finite(o.stopPrice),cur=finite(a.stopPrice);
      if(!(px>0&&cur>0&&mark>0)||!(L?px>cur&&px<mark*0.999:px<cur&&px>mark*1.001)){J('POSITION_DESK_STOP_SKIPPED',{reason:'NOT_TIGHTER_OR_THROUGH_PRICE',stopPrice:px,cur,mark});return null;}
      const sp=burstTickPrice(px,tick>0?tick:px*1e-6,L?'down':'up');
      const ns=await transport.placeRunnerStop({symbol:a.symbol,side:a.side,hedgeMode:a.hedge,quantity:a.quantity,triggerPrice:sp,clientAlgoId:('T3D'+a.id).slice(0,36),credentials:creds});
      if(!ns.ok){J('POSITION_DESK_STOP_FAILED',{reason:ns.reason||null});return null;}
      const old=a.stopAlgoId;try{await transport.cancelAlgoOrder({algoId:old,credentials:creds});}catch{}
      Object.assign(a,{initialStopPrice:a.initialStopPrice??a.stopPrice,stopPrice:sp,stopAlgoId:ns.algoId,deskStopAt:clock()});J('POSITION_DESK_STOP',{stopPrice:sp,from:cur});return 'STOP';
    }
    return null;
  }
  function entryCommitteeView(a){const c=a?.entryFeatures?.committee;if(!c)return null;return {...c,atIso:new Date(c.at).toISOString()};}
  async function z5Mtf(symbol,bar,sig,cfg){
    try{
      const rows=k=>(Array.isArray(k)?k:[]).map(x=>({openTime:Number(x[0]),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),quoteVolume:Number(x[7])}));
      const h1=rows(await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'1h',limit:'499'}}));
      const k5=rows(await transport._fetchJson('GET','/fapi/v1/klines',{params:{symbol,interval:'5m',endTime:String(bar+z5Lib.M15-1),limit:'300'}}));
      return z5Lib.mtfInfo({h1,k5,barOpen:bar,zone:{side:sig.side,top:sig.top,bottom:sig.bottom},cfg});
    }catch(e){return {version:z5Lib.MTF_VERSION,error:String(e?.message||e).slice(0,80),informationOnly:true};}
  }
  function z5Note(z,x){z.recent=[{at:new Date(clock()).toISOString(),...x},...z.recent].slice(0,30);}
  async function z5Tick(){
    if(z5Busy)return {ok:true,skipped:true,reason:'ZIRVE5_BUSY'};z5Busy=true;
    try{
      const cfg=z5Lib.readConfig(root),z=z5State();
      if(yalnizFibo()){z.lastGate='YALNIZ_FIBO_HACIM';z.pending=[];return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'};} // R2544.374
      if(cfg.enabled!==true){z.lastGate='ZIRVE5_DISABLED';z.pending=[];return {ok:true,skipped:true,reason:'ZIRVE5_DISABLED'};}
      const gate=z5Gate(cfg);z.lastGate=gate.ok?'OPEN':gate.reason;
      const now=clock(),bar=Math.floor(now/z5Lib.M15)*z5Lib.M15-z5Lib.M15;
      let scanned=false;
      if(now-(bar+z5Lib.M15)>=8000&&z.lastBar!==bar&&!(z.retryBar===bar&&(now<(finite(z.retryAt)||0)||now-(bar+z5Lib.M15)>=180000))){
        z.lastBar=bar;const r=await z5Scan(cfg,bar);z.lastScan=r;scanned=true;
        // R2544.108 (kullanıcı 02.11 "hiç işleme giremedi"): 24 sa listesi gelmezse mum kullanılmış sayılmaz (25.10'da 96 taramanın 73'ü
        // bu yüzden boş geçti); kapanıştan sonraki 3 dk içinde 20 sn arayla yeniden denenir. Sonra mum bırakılır (onay bayatlar, kovalama yok).
        if(r.errors.includes('TICKER_24HR')&&clock()-(bar+z5Lib.M15)<180000){z.lastBar=null;z.retryBar=bar;z.retryAt=clock()+20000;}
        try{store.journal('ZIRVE5_SCAN',null,{bar:r.bar,top:r.top.map(x=>({symbol:x.symbol,rank:x.rank,range24:x.range24,change24:x.change24,zones:x.zones.length,signals:x.signals})),armed:r.armed,signals:r.signals,errors:r.errors.slice(0,6),gate:z.lastGate,version:z5Lib.ZIRVE5_VERSION});}catch{}
        saveTop3State();
      }
      // a confirmation is valid only right after its candle closed: with the lane closed it is noted and dropped, never queued
      // R2544.108 (kullanıcı 02.11 onayı; AKE 10:00 deploy duraklamasında kaçtı): kapı kapalıyken onay en çok 5 dk saklanır (giriş yolundaki
      // ZIRVE5_SIGNAL_STALE ile aynı süre); kapı bu sürede açılırsa girilir, sonra düşer. TEST = CANLI.
      if(!gate.ok){const keep=[];for(const s of z.pending.splice(0)){if(clock()-s.confirmAt<=5*60000){if(!s.held){s.held=true;z5Note(z,{symbol:s.symbol,side:s.side,opened:false,reason:gate.reason,held:true,rank:s.rank});}keep.push(s);}
          else z5Note(z,{symbol:s.symbol,side:s.side,opened:false,reason:'ZIRVE5_SIGNAL_STALE',rank:s.rank});}
        z.pending=keep;if(scanned||keep.length)saveTop3State();return {ok:true,scanned,entries:0,reason:gate.reason,held:keep.length};}
      let entries=0;
      // LIVE keeps a lot limit like İlk 3 (default 2); TEST has none (TEST tests everything)
      const z5Open=()=>Object.values(top3State.active||{}).filter(a=>a?.lane==='ZIRVE5').length;
      for(const sg of z.pending.splice(0)){
        const sym=sg.symbol,side=sg.side,rule=z5Lib.setupFor(side);
        if(!z5SideOn(cfg,side)){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_SIDE_OFF',rank:sg.rank});continue;}
        // R2544.70: no liquidity sweep (SFP) on the zone side in the last 24 closed 15m candles -> no entry (the zone is used up, like the lab)
        const z5Flags=[];if(cfg.requireSweep!==false&&!sg.sweep)z5Flags.push({code:'ZIRVE5_NO_SWEEP'}); // R2544.116: a warning, never a drop
        if(clock()-sg.confirmAt>5*60000){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_SIGNAL_STALE',rank:sg.rank});continue;}
        if(z5Open()>=cfg.maxActive){z.lastGate='ZIRVE5_SLOTS_FULL';z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_SLOTS_FULL',rank:sg.rank});continue;}
        if(activeTop3For(sym)||burstCurrentPosition(sym)||activeBurstFor(sym)||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===sym)){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_SYMBOL_BUSY',rank:sg.rank});continue;}
        const t3=top3Lib.readTop3Config(root);
        // without its OWN margin ZİRVE-5 sizes by risk (riskPct of equity lost at the stop); it never borrows İlk 3's fixed margin
        const sizing={marginQuote:cfg.marginQuote,leverage:cfg.leverage??t3.leverage,riskPct:cfg.riskPct??t3.riskPct};
        const ef={side,rank:sg.rank,range24:sg.range24,change24:sg.change24,top:sg.top,bottom:sg.bottom,equilibrium:sg.equilibrium,liquidity:sg.liquidity,
          confirmBody:sg.confirm?.body??null,confirmVolMult:sg.confirm?.volMult??null,confirmClose:sg.refPrice,zoneAt:new Date(sg.zoneAt).toISOString(),confirmAt:new Date(sg.confirmAt).toISOString(),
          sweep:sg.sweep||null,pa:sg.pa||null,mtf:sg.mtf||null,ind:sg.ind||null}; // R2544.74 mtf / R2544.79 ind: information only (brain, JEV, Office)
        try{ef.entryCtx=AUTOPSY.entryContext(sg.tail2||[],side,sg.refPrice,sg.stopPrice,await btc5Recent());}catch{} // R2544.80
        ef.experience=top3Lib.experienceVerdict(z.lessons,rule,ef); // R2544.79 gölge tecrübe kararı (karar vermez)
        {const sc=top3Lib.similarCases(z.lessons,rule,ef);ef.similar={n:sc.n,wins:sc.wins,losses:sc.losses,avgR:sc.avgR,mixed:sc.mixed,thin:sc.thin,text:sc.text,cases:sc.cases.map(c=>({symbol:c.symbol,R:c.R,causes:c.causes}))};} // R2544.80 karar vermez
        try{ef.brain=top3Lib.brainCase(z.lessons,rule,ef);}catch{} // R2544.125
        const pzL=z5Lib.plan(sg.refPrice,sg,cfg,{advisory:true}),levOn=cfg.committeeMode===true||cfg.jevMode===true; // R2544.131
        const levP=levOn&&pzL?.ok?quickLeverage({symbol:sym,side,rule,entry:sg.refPrice,stop:pzL.stopPrice,target:pzL.tpPrice,trigger:sg,context:{rank:sg.rank,rankName:'volatility rank (top 5)'},experience:ef.brain||ef.similar,flags:pzL.flags||[]}).catch(()=>null):Promise.resolve(null);
        ef.ruleFlags=[...z5Flags,...(pzL?.ok&&Array.isArray(pzL.flags)?pzL.flags:[])];
        let jev=null;
        if(cfg.jevMode===true){
          let chartContext=market?.cachedChartContext?.(sym,clock())||null;
          if(chartContext?.available!==true){try{await Promise.race([market?.warmChartContext?.(sym),new Promise(r=>setTimeout(r,8000))]);}catch{}chartContext=market?.cachedChartContext?.(sym,clock())||null;}
          try{jev=await zirve5Judge({symbol:sym,signal:{ok:true,side,rule,zone:sg,target:'LIQUIDITY_MIN_1R',maxHoldMs:cfg.maxHoldH*TOP3_HOUR,partial:top3PartialCfg({z5:true,z5cfg:cfg}),proposedPlan:pzL?.ok?{...pzL,entryPrice:sg.refPrice,basis:'SIGNAL_CANDLE_CLOSE',maxHoldMs:cfg.maxHoldH*TOP3_HOUR}:null},features:{ok:true,...ef},candle:z.lastBar,chartContext,experience:{...top3Lib.experienceSummary(z.lessons),labPriors:top3Lib.LAB_PRIORS[rule]||null,learning:top3Lib.learningForJev(top3Lib.causeStats(z.lessons,rule)),similar:top3Lib.similarForJev(top3Lib.similarCases(z.lessons,rule,ef))}});}
          catch(e){jev={ok:false,called:false,decision:'REJECT_ENTRY',reason:String(e?.message||e).slice(0,120)};}
          const ev={decision:jev?.decision||'REJECT_ENTRY',called:jev?.called===true,ok:jev?.ok===true,reason:jev?.reason||null,requestSize:jev?.requestSize||null,entryTrace:jev?.entryTrace||null};
          try{store.journal('ZIRVE5_JEV_REVIEW',sym,{...ev,side});}catch{}
          if(top3Lib.entryJevContextInvalid(jev)){ef.jevVote=ev;z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_JEV_CONTEXT_INVALID',jev:ev,rank:sg.rank});
            try{store.journal('ZIRVE5_BLOCKED',sym,{side,reason:'ZIRVE5_JEV_CONTEXT_INVALID',jev:ev,rank:sg.rank});}catch{}continue;}
          ef.jevVote=ev;if(!(jev?.ok===true&&jev.decision==='APPROVE_ENTRY')&&(!jevKurul(cfg)||jevSaysNo(jev))){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_JEV_NOT_APPROVED',jev:ev,rank:sg.rank});continue;} // R2544.189: JEV+KURUL'da da JEV'in "girme"si geçerli; cevapsız JEV oy sayılır
        }
        const z5Adv=true;ef.trig={side,top:sg.top,bottom:sg.bottom,equilibrium:sg.equilibrium,confirm:sg.confirm||null,sweep:sg.sweep||null};
        {const pz0=z5Lib.plan(sg.refPrice,sg,cfg,{advisory:true});const fl=[...z5Flags,...(pz0?.ok&&Array.isArray(pz0.flags)?pz0.flags:[])];if(fl.length)ef.ruleFlags=fl;}
        if(cfg.committeeEntryVeto===true){const pz=z5Lib.plan(sg.refPrice,sg,cfg,{advisory:true}); // R2544.89 kurul kapısı (R2544.116: yalnız committeeEntryVeto ile)
          const flags=[...z5Flags,...(pz?.ok&&Array.isArray(pz.flags)?pz.flags:[])];
          if(pz?.ok){const g=await committeeEntryGate({symbol:sym,side,rule,entry:sg.refPrice,stop:pz.stopPrice,target:pz.tpPrice,trigger:sg,management:committeeManagement(cfg,side,true),context:{rank:sg.rank,rankName:'volatility rank (top 5)'},experience:ef.brain||ef.similar,flags});ef.committee=g.record;
            if(g.veto){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_COMMITTEE_SKIP',rank:sg.rank});try{store.journal('ZIRVE5_COMMITTEE_SKIP',sym,{side,rule,flags,...g.record});}catch{}continue;}
            if(flags.length&&g.record.error){z5Note(z,{symbol:sym,side,opened:false,reason:'ZIRVE5_FLAGGED_NEEDS_COMMITTEE',rank:sg.rank});try{store.journal('ZIRVE5_BLOCKED',sym,{symbol:sym,side,reason:'ZIRVE5_FLAGGED_NEEDS_COMMITTEE',flags,committeeError:g.record.error,rank:sg.rank});}catch{}continue;}
            }}
        const lv=await levP,lc=leverageChoice(jev,lv,sizing);ef.leverageVote={by:lc.by,want:lc.want,jev:finite(jev?.leverage),committee:lv||null};
        const opened=await top3Open({z5:true,side,rule,zone:sg,z5cfg:cfg,maxHoldMs:cfg.maxHoldH*TOP3_HOUR,advisory:z5Adv},sym,sizing,jev,{signalKind:'FRESH',entryFeatures:ef,leverageWant:lc.want,leverageBy:lc.by});
        const res={symbol:sym,side,opened:opened.ok===true,reason:opened.ok?null:opened.reason||null,stopPct:finite(opened.stopPct)??finite(opened.active?.stopPct),rank:sg.rank};
        z5Note(z,res);
        if(opened.ok){entries++;entryCommitteeShadow(Object.values(top3State.active||{}).find(a=>a&&a.symbol===sym&&a.lane==='ZIRVE5')).catch(()=>{});} // R2544.87 gölge kurul
        else try{store.journal('ZIRVE5_BLOCKED',sym,{...res,result:opened});}catch{}
      }
      saveTop3State();
      return {ok:true,scanned,entries};
    }finally{z5Busy=false;}
  }
  function z5Status(){
    const cfg=z5Lib.readConfig(root),z=z5State(),now=clock();
    let closes=z5CloseCache.at&&now-z5CloseCache.at<15000?z5CloseCache.rows:null;
    if(!closes)try{closes=(store.recentJournal?.('POSITION_CLOSED',{limit:400,sinceTs:now-30*86400000})||[]).map(x=>({symbol:x.symbol,...(x.payload||{})})).filter(p=>p.tradeLane==='ZIRVE5');z5CloseCache={at:now,rows:closes};}catch{closes=[];}
    const m=closes.filter(p=>finite(p.netPnl)!==null);
    const sum=xs=>{const rr=xs.map(p=>finite(p.rMultiple)).filter(x=>x!==null);return {closed:xs.length,wins:xs.filter(p=>p.netPnl>0).length,losses:xs.filter(p=>p.netPnl<0).length,
      netPnl:Number(xs.reduce((a,p)=>a+p.netPnl,0).toFixed(4)),avgR:rr.length?Number((rr.reduce((a,b)=>a+b,0)/rr.length).toFixed(3)):null};};
    // results per side; closes before R2544.68 (equilibrium touch, SHORT only) are counted separately as the old rule
    const isNew=p=>p.setup===z5Lib.SETUP_LONG||(p.setup===z5Lib.SETUP_SHORT&&p.entryContext?.entryTiming==='ZONE_VOLUME_CONFIRMATION');
    const bySide=side=>{const xs=m.filter(p=>isNew(p)&&p.side===side);return {test:sum(xs.filter(p=>p.tradingMode!=='LIVE')),live:sum(xs.filter(p=>p.tradingMode==='LIVE'))};};
    const open=new Map((ledgerState.open||[]).map(p=>[p.symbol,p]));
    const gate=cfg.enabled?z5Gate(cfg):{ok:false,reason:'ZIRVE5_DISABLED'};
    return {ok:true,name:'ZİRVE-5',lane:'ZIRVE5',positionDesk:deskStatus(),setup:z5Lib.SETUP,setups:{LONG:z5Lib.SETUP_LONG,SHORT:z5Lib.SETUP_SHORT},version:z5Lib.ZIRVE5_VERSION,tf:'15m',
      tradingMode:testModeNow()?'TEST':'LIVE',switches:{enabled:cfg.enabled,liveEnabled:cfg.liveEnabled,jevMode:cfg.jevMode,committeeMode:cfg.committeeMode===true,longEnabled:cfg.longEnabled,shortEnabled:cfg.shortEnabled,partialEnabled:cfg.partialEnabled,requireSweep:cfg.requireSweep},
      partial:{enabled:cfg.partialEnabled===true,atR:cfg.partAtR,share:cfg.partShare,beFee:cfg.partBeFee},
      jevAvailable:typeof zirve5Judge==='function',decisions:jevKurul(cfg)?'RULE_PLUS_JEV_COMMITTEE':cfg.committeeMode?'RULE_PLUS_COMMITTEE':cfg.jevMode?'RULE_PLUS_JEV':'RULE',
      rules:{k:cfg.k,entry:'VOLUME_CONFIRMATION',volMult:cfg.volMult,bodyMin:cfg.bodyMin,volLookback:cfg.volLookback,target:'LIQUIDITY_MIN_1R',maxHoldH:cfg.maxHoldH,windowBars:cfg.windowBars,topN:cfg.topN,minQuote24h:cfg.minQuote24h,minStopPct:cfg.minStopPct,maxStopPct:cfg.maxStopPct,sides:['LONG','SHORT'],liveAllowed:cfg.liveEnabled,maxActiveLive:cfg.maxActive},
      sizing:(()=>{const t3=top3Lib.readTop3Config(root);return {marginQuote:cfg.marginQuote,leverage:cfg.leverage??t3.leverage,ownLeverage:cfg.leverage,source:cfg.marginQuote!==null?'ZIRVE5':'RISK',automatic:cfg.marginQuote===null,riskPct:cfg.riskPct??t3.riskPct};})(),
      gate:gate.ok?'OPEN':gate.reason,running:gate.ok===true,lastScan:z.lastScan||null,nextScanAt:new Date(Math.floor(now/z5Lib.M15)*z5Lib.M15+z5Lib.M15+8000).toISOString(),
      armed:Object.entries(z.armed||{}).map(([symbol,zs])=>({symbol,rank:zs[0]?.rank??null,zones:zs.map(x=>({side:x.side,equilibrium:x.equilibrium,top:x.top,bottom:x.bottom,liquidity:x.liquidity,expiresAt:new Date(x.expiresAt).toISOString()}))})),
      active:Object.values(top3State.active||{}).filter(a=>a?.lane==='ZIRVE5').map(a=>{const p=open.get(a.symbol);return {id:a.id,quantity:finite(a.quantity),mode:a.mode||null,leverageBy:a.leverageBy||null,deskInfo:deskView(a),entryCommittee:entryCommitteeView(a),symbol:a.symbol,side:a.side,mtf:a.entryFeatures?.mtf?{h1:a.entryFeatures.mtf.h1?.trend??null,h4:a.entryFeatures.mtf.h4?.trend??null,m5:a.entryFeatures.mtf.m5?.confirmed===true?a.entryFeatures.mtf.m5.minutesEarly:null,against1h:a.entryFeatures.mtf.against1h===true,against4h:a.entryFeatures.mtf.against4h===true}:null,ind:a.entryFeatures?.ind?.ok?{text:IND.infoText(a.entryFeatures.ind),obstacle2R:a.entryFeatures.ind.vdpm?.obstacle2R===true}:null,experience:a.entryFeatures?.experience?{verdict:a.entryFeatures.experience.verdict,text:a.entryFeatures.experience.text+(a.entryFeatures.similar?.text?' • '+a.entryFeatures.similar.text:'')}:null,part:a.part||null,beMoved:a.beMoved===true,initialStopPrice:finite(a.initialStopPrice),entryPrice:a.entryPrice,stopPrice:a.stopPrice,tpPrice:a.tpPrice,stopPct:a.stopPct,leverage:a.leverage,marginQuote:a.marginQuote,targetR:finite(a.targetR),openedAt:new Date(a.openedAt).toISOString(),livePath:a.livePath||null,
        markPrice:finite(p?.markPrice)??finite(a.lastMark),unrealizedPnl:finite(p?.unrealizedPnl),remainingMin:Math.max(0,Math.round((a.deadline-now)/60000)),why:top3Why(a)};}),
      recentEntries:(z.recent||[]).slice(0,12),
      recentCloses:closes.slice(0,12).map(p=>({symbol:p.symbol,side:p.side,setup:p.setup||null,exitType:p.exitType,netPnl:finite(p.netPnl),rMultiple:finite(p.rMultiple),closedAt:p.closedAt||null,holdMinutes:finite(p.holdMinutes)})),
      results:{test:sum(m.filter(p=>p.tradingMode!=='LIVE')),live:sum(m.filter(p=>p.tradingMode==='LIVE')),all:sum(m),
        long:bySide('LONG'),short:bySide('SHORT'),oldRule:sum(m.filter(p=>!isNew(p)))},
      learning:{lessons:z.lessons.length,buckets:top3Lib.experienceSummary(z.lessons).buckets,indBackfill:top3State.indBackfill||null,
        causes:{ZIRVE5_FIBO_LONG:top3Lib.causeStats(z.lessons,'ZIRVE5_FIBO_LONG').text,ZIRVE5_FIBO_SHORT:top3Lib.causeStats(z.lessons,'ZIRVE5_FIBO_SHORT').text},
        recent:z.lessons.slice(-5).reverse().map(l=>({symbol:l.symbol,side:l.side,R:l.rMultiple,autopsy:l.autopsy?.ok?l.autopsy.text:null}))}};
  }
  // Office / API switches, like İlk 3: OFF is immediate in any mode (open lots keep their own stop/target/24 h exit);
  // ON in LIVE (the lane or a side while LIVE, or liveEnabled) and a margin/leverage change in LIVE need the explicit 'LIVE'.
  function configureZ5(patch={}){
    const p={};for(const k of ['enabled','liveEnabled','jevMode','longEnabled','shortEnabled','partialEnabled','requireSweep','committeeMode'])if(typeof patch?.[k]==='boolean')p[k]=patch[k];
    // R2544.127 (kullanıcı 04.11: "ister kurul ile ister JEV+kurul+bot ile tek tık canlı"): both in one press = JEV + KURUL; one alone stays exclusive
    if(p.committeeMode===true&&p.jevMode===true){}else if(p.committeeMode===true)p.jevMode=false;else if(p.jevMode===true)p.committeeMode=false; // R2544.89
    for(const k of ['marginQuote','leverage','partAtR','partShare'])if(patch&&Object.prototype.hasOwnProperty.call(patch,k)&&patch[k]!==undefined)p[k]=patch[k];
    if(!Object.keys(p).length)return {ok:false,reasons:['ZIRVE5_SWITCH_MISSING']};
    const live=!testModeNow(),sizingChange=('marginQuote' in p)||('leverage' in p)||('partAtR' in p)||('partShare' in p);
    if((p.liveEnabled===true||(live&&(p.committeeMode===true||p.enabled===true||p.longEnabled===true||p.shortEnabled===true||sizingChange||typeof p.partialEnabled==='boolean'||typeof p.requireSweep==='boolean')))&&patch?.confirm!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
    const before=z5Lib.readConfig(root),after=z5Lib.writeConfig(root,p);
    if(after?.ok===false)return {ok:false,reasons:after.reasons};
    if(after.enabled!==true||(live&&after.liveEnabled!==true)){z5State().armed={};z5State().pending=[];}
    // switching ON rescans the last closed candle on the next tick instead of waiting up to 15 min
    if(p.enabled===true&&before.enabled!==true)z5State().lastBar=null;
    const pick=c=>({enabled:c.enabled,liveEnabled:c.liveEnabled,jevMode:c.jevMode,longEnabled:c.longEnabled,shortEnabled:c.shortEnabled,partialEnabled:c.partialEnabled,requireSweep:c.requireSweep,marginQuote:c.marginQuote,leverage:c.leverage,partAtR:c.partAtR,partShare:c.partShare});
    try{store.journal('ZIRVE5_CONFIG_CHANGED',null,{before:pick(before),after:pick(after),mode:testModeNow()?'TEST':'LIVE',source:String(patch?.source||'OFFICE').slice(0,40)});}catch{}
    saveTop3State();
    return {...z5Status(),changed:p};
  }
  // ===== R2544.65 KAÇAN HAREKET DENETİMİ (user 20.10: JCT +%100 was missed and nothing in the records said why; "testler o
  // anki durumu yakalamıyor"). Every closed 15m candle (+20 s), read-only, no orders: the biggest 24 h gainers / losers and the
  // ZİRVE-5 top 5, and for each coin what every lane saw AT THAT MOMENT - İlk 3 through its live trigger with its live context
  // (top3EarlyCtx, the same hour-old rank the lane uses) and once with the context switched off (did the pattern form at all?),
  // ZİRVE-5 (in the top 5? armed zone?), the normal system (lane on? JEV decides). Journal MOVER_AUDIT + Office table.
  let auditBusy=false,tickerCache={at:0,rows:null};
  async function ticker24(){if(tickerCache.rows&&clock()-tickerCache.at<60000)return tickerCache.rows;const t=await transport._fetchJson('GET','/fapi/v1/ticker/24hr');tickerCache={at:clock(),rows:Array.isArray(t)?t:[]};return tickerCache.rows;}
  const auditState=()=>{const a=top3State.audit||(top3State.audit={});if(!Array.isArray(a.history))a.history=[];return a;};
  function auditReason(tr){if(!tr)return null;if(tr.ok)return 'SIGNAL';return tr.reason==='V2_CONTEXT'?'V2_CONTEXT:'+(tr.reasons||[]).join('+'):tr.reason||null;}
  async function moverAuditTick(){
    if(yalnizFibo())return {ok:true,skipped:true,reason:'YALNIZ_FIBO_HACIM'}; // R2544.374
    if(auditBusy)return {ok:true,skipped:true};auditBusy=true;
    try{
      const now=clock(),a=auditState();
      const b15=Math.floor(now/900000)*900000-900000;
      if(now-(b15+900000)<20000||a.lastBar===b15)return {ok:true,skipped:true,reason:'AUDIT_WAIT'};
      a.lastBar=b15;
      let tk;try{tk=await ticker24();}catch{a.last={at:new Date(now).toISOString(),error:'TICKER_24HR'};saveTop3State();return {ok:false,reason:'TICKER_24HR'};}
      const rows=tk.map(t=>({symbol:String(t?.symbol||'').toUpperCase(),chg:finite(t?.priceChangePercent),qv:finite(t?.quoteVolume)})).filter(r=>top3SymbolOk(r.symbol)&&r.chg!==null&&r.qv>=1e6);
      const gain=[...rows].sort((x,y)=>y.chg-x.chg).slice(0,6),lose=[...rows].sort((x,y)=>x.chg-y.chg).slice(0,4);
      const z5c=z5Lib.readConfig(root),z5top=z5Lib.rankByRange(tk,z5c,z5Tradable.set);
      const pick=new Map();for(const r of gain)pick.set(r.symbol,{symbol:r.symbol,group:'YUKSELEN',chg24:r.chg,qv24:Math.round(r.qv)});
      for(const r of lose)if(!pick.has(r.symbol))pick.set(r.symbol,{symbol:r.symbol,group:'DUSEN',chg24:r.chg,qv24:Math.round(r.qv)});
      for(const r of z5top){const x=pick.get(r.symbol);if(x)x.z5rank=r.rank;else{const t=rows.find(y=>y.symbol===r.symbol);pick.set(r.symbol,{symbol:r.symbol,group:'ZIRVE5',chg24:t?.chg??null,qv24:t?Math.round(t.qv):null,z5rank:r.rank});}}
      const t3=top3Lib.readTop3Config(root),hours=Object.keys(top3Ranks.hours).map(Number).sort((x,y)=>x-y),Tl=hours.at(-1)||null;
      const lanes=laneStatus(),z=z5State(),out=[];
      for(const x of pick.values()){
        const s=x.symbol,row={...x,ilk3:{},zirve5:{},normal:{}};
        // İlk 3: candidacy with the lane's own (hour-old) rank book, then the live triggers on the closed 5m candles
        const rk=Tl?finite(top3Ranks.hours[Tl]?.[s]):null;
        let candL=false;if(Tl)for(const T of [Tl,Tl-TOP3_HOUR,Tl-2*TOP3_HOUR]){const v=finite(top3Ranks.hours[T]?.[s]);if(v!==null&&v>=t3.early.minRank&&v<=t3.early.maxRank)candL=true;}
        const candS=Tl?top3Ranks.countInTop(s,10,Tl-(t3.top.top10WithinH-1)*TOP3_HOUR,Tl+1)>0:false;
        row.ilk3={on:t3.enabled===true,longOn:t3.enabled===true&&t3.early.enabled===true,shortOn:t3.enabled===true&&t3.top.enabled===true,rankUsed:rk,rankHour:Tl?new Date(Tl).toISOString():null,longCandidate:candL,shortCandidate:candS};
        try{
          const k5=await top3K5(s,340),kd=await top3Kd(s);
          if(k5.length>=300){
            const lvAt=t=>top3Lib.dailyLevels(kd,t);
            // live = what the lane saw; day = previous-day highs counted too (live: week/month only), live rank context;
            // pattern = previous-day highs counted and no rank context (did the breakout + retest form at all?)
            const t3day={...t3,early:{...t3.early,htfOnly:false}};
            const live=top3Lib.earlyLongTrigger(k5,lvAt,t=>top3EarlyCtx(s,t,k5,t3),t3),day=top3Lib.earlyLongTrigger(k5,lvAt,t=>top3EarlyCtx(s,t,k5,t3day),t3day),free=top3Lib.earlyLongTrigger(k5,lvAt,()=>({ok:true,reasons:[]}),t3day);
            const sh=top3Lib.topShortTrigger(k5,t3);
            row.ilk3.long=auditReason(live);row.ilk3.longDay=auditReason(day);row.ilk3.longPattern=auditReason(free);row.ilk3.short=auditReason(sh);
            if(free?.level){const L=finite(free.level);row.ilk3.level=L;
              // breakout candle volume vs the previous 24 h median (the trigger's own volume test), for the Office table
              for(let i=k5.length-1;i>=Math.max(1,k5.length-25);i--)if(k5[i-1][4]<=L&&L<k5[i][4]){const w=k5.slice(Math.max(0,i-288),i).map(r=>r[5]).sort((x,y)=>x-y),md=w.length?w[w.length>>1]:0;if(md>0)row.ilk3.volMult=Number((k5[i][5]/md).toFixed(1));break;}}
          }else row.ilk3.long='V2_5M_HISTORY_SHORT';
        }catch{row.ilk3.error='KLINES';}
        row.zirve5={on:z5c.enabled===true,rank:x.z5rank??null,armed:(z.armed?.[s]||[]).length,sides:[...new Set((z.armed?.[s]||[]).map(q=>q.side))],why:x.z5rank?((z.armed?.[s]||[]).length?'ZONE_WAITING_CONFIRMATION':'NO_WAITING_ZONE'):((x.qv24||0)<z5c.minQuote24h?'VOLUME_BELOW_20M':'NOT_IN_TOP5')};
        row.normal={selected:lanes.normal?.selected===true,active:lanes.normal?.active===true,why:lanes.normal?.active?'JEV_DECIDES':lanes.normal?.selected?'RUN_STOPPED':'NORMAL_LANE_OFF'};
        out.push(row);
        await new Promise(r=>setTimeout(r,40));
      }
      const audit={at:new Date(now).toISOString(),bar:new Date(b15).toISOString(),rankHour:Tl?new Date(Tl).toISOString():null,rows:out};
      a.last=audit;a.history=[{at:audit.at,rows:out.map(r=>({symbol:r.symbol,group:r.group,chg24:r.chg24,ilk3:r.ilk3.long,pattern:r.ilk3.longPattern,z5:r.zirve5.why}))},...a.history].slice(0,8);
      try{store.journal('MOVER_AUDIT',null,{bar:audit.bar,rankHour:audit.rankHour,rows:out.map(r=>({s:r.symbol,g:r.group,c:r.chg24,rk:r.ilk3.rankUsed,L:r.ilk3.long,D:r.ilk3.longDay,P:r.ilk3.longPattern,S:r.ilk3.short,lv:r.ilk3.level??null,vm:r.ilk3.volMult??null,z:r.zirve5.why,n:r.normal.why}))});}catch{}
      saveTop3State();
      return {ok:true,audited:out.length};
    }finally{auditBusy=false;}
  }
  function moverAuditStatus(){const a=auditState();return {ok:true,version:'R2544.65-MOVER-AUDIT',last:a.last||null,history:a.history.slice(0,8),nextAt:new Date(Math.floor(clock()/900000)*900000+900000+20000).toISOString()};}
  // R2544.58 sade chart (user 15.10: "grafik çizgilere boğulmasın, baktığımda net göreyim"): the previous day/week/month
  // highs and lows and this lane's own view of the coin (open lot, or the level it is waiting on). Display only.
  async function top3ChartView(symbol){
    const s=String(symbol||'').toUpperCase();if(!top3SymbolOk(s))return {ok:false};
    let levels=null;try{levels=top3Lib.dailyLevels(await top3Kd(s),clock());}catch{levels=null;}
    const a=activeTop3For(s);
    const ls=top3State.lastScan5||{};
    const sig=(ls.signals||[]).find(x=>x.symbol===s)||null,wait=(ls.nearMisses||[]).find(x=>x.symbol===s)||null;
    return {ok:true,symbol:s,levels,
      lot:a?{side:a.side,rule:a.rule,entryPrice:a.entryPrice,stopPrice:a.stopPrice,tpPrice:a.tpPrice,openedAt:a.openedAt,markPrice:finite(a.lastMark),level:finite(a.level),zone:finite(a.zone),top:finite(a.top)}:null,
      waiting:!a&&(sig||wait)?{side:(sig||wait).side,reason:sig?'SIGNAL':wait.reason,level:finite((sig||wait).level),top:finite((sig||wait).top),hl:finite(sig?.hl),at:ls.at||null}:null};
  }
  // R2544.113 (kullanıcı 02.11: "hâlâ işlem yok, SIREN'de takılı kalmış gibi"): son 24 saatin SİNYAL HUNİSİ - her sinyalin ne olduğu
  // (açıldı / kural eledi + neden / kurul GİRME / 5 dk saklandı ama düştü / sonuç yok), saatiyle. Yalnız kayıt okur, karar vermez.
  let funnelCache={at:0,v:null};
  function signalFunnel(){
    const now=clock();if(funnelCache.v&&now-funnelCache.at<20000)return funnelCache.v;
    const since=now-24*TOP3_HOUR,J=k=>{try{return (store.recentJournal?.(k,{limit:300,sinceTs:since})||[]).map(x=>({ts:x.ts,k,symbol:String(x.symbol||x.payload?.symbol||'').toUpperCase(),p:x.payload||{}}));}catch{return [];}};
    const sig=J('TOP3_SIGNAL'),out=[...J('TOP3_ENTRY'),...J('TOP3_BLOCKED'),...J('TOP3_COMMITTEE_SKIP'),...J('TOP3_SIGNAL_EXPIRED')],used=new Set(),rows=[];
    for(const x of sig){const o=out.filter(y=>!used.has(y)&&y.symbol===x.symbol&&y.ts>=x.ts-2000&&y.ts<=x.ts+12*60000).sort((a,b)=>a.ts-b.ts)[0];if(o)used.add(o);
      const fate=!o?'NO_RESULT':o.k==='TOP3_ENTRY'?'OPENED':o.k==='TOP3_COMMITTEE_SKIP'?'COMMITTEE_SKIP':o.k==='TOP3_SIGNAL_EXPIRED'?'EXPIRED':'RULE_BLOCKED';
      rows.push({at:x.ts,mode:x.p.tradingMode||null,lane:'TOP3',symbol:x.symbol,side:x.p.side||null,rule:x.p.rule||null,fate,warn:fate==='OPENED'?((o.p.entryFeatures?.ruleFlags||[]).map(f=>f.code)):undefined,reason:fate==='RULE_BLOCKED'?(o.p.result?.reason||o.p.reason||null):fate==='COMMITTEE_SKIP'?(o.p.consensus||null):fate==='NO_RESULT'?(x.p.gate&&x.p.gate!=='OPEN'?x.p.gate:null):null,stopPct:finite(o?.p?.result?.stopPct)});}
    for(const y of [...J('ZIRVE5_ENTRY'),...J('ZIRVE5_BLOCKED'),...J('ZIRVE5_COMMITTEE_SKIP')])
      rows.push({at:y.ts,mode:y.p.tradingMode||null,lane:'ZIRVE5',symbol:y.symbol,side:y.p.side||null,rule:y.p.rule||null,warn:y.k==='ZIRVE5_ENTRY'?((y.p.entryFeatures?.ruleFlags||[]).map(f=>f.code)):undefined,fate:y.k==='ZIRVE5_ENTRY'?'OPENED':y.k==='ZIRVE5_COMMITTEE_SKIP'?'COMMITTEE_SKIP':'RULE_BLOCKED',reason:y.k==='ZIRVE5_BLOCKED'?(y.p.reason||y.p.result?.reason||null):null,stopPct:finite(y.p.stopPct??y.p.result?.stopPct)});
    // ZİRVE-5 notes that never reach the journal (lane closed: LIVE_NOT_ARMED / deploy pause, stale, side off, busy)
    for(const n of (z5State().recent||[]))if(n&&n.opened===false&&Date.parse(n.at)>=since&&!rows.some(r=>r.lane==='ZIRVE5'&&r.symbol===n.symbol&&Math.abs(r.at-Date.parse(n.at))<120000))
      rows.push({at:Date.parse(n.at),lane:'ZIRVE5',symbol:n.symbol,side:n.side||null,rule:null,fate:n.held?'HELD':/NOT_ARMED|STOPPED|PAUSE|RUN_|DISABLED/.test(String(n.reason||''))?'PAUSED':'RULE_BLOCKED',reason:n.reason||null,stopPct:finite(n.stopPct)});
    rows.sort((a,b)=>b.at-a.at);
    const cnt=f=>rows.filter(r=>r.fate===f).length,reasons={};for(const r of rows)if(r.fate==='RULE_BLOCKED'&&r.reason)reasons[r.reason]=(reasons[r.reason]||0)+1;
    // R2544.115: a committee SKIP shows what the desk believed: average pTarget vs the break-even hit rate of its target, the screen tally, a reason
    for(const r of rows)if(r.fate==='COMMITTEE_SKIP'){const o=[...J('TOP3_COMMITTEE_SKIP'),...J('ZIRVE5_COMMITTEE_SKIP')].find(y=>y.symbol===r.symbol&&Math.abs(y.ts-r.at)<=12*60000);if(!o)continue;
      const vs=(o.p.votes||[]).filter(x=>x&&x.d!=='ERR'),ps=vs.map(x=>finite(x.p)).filter(x=>x!==null),tR=finite(o.p.plan?.targetR);
      r.committee={pAvg:ps.length?Math.round(ps.reduce((a,b)=>a+b,0)/ps.length):null,breakEven:tR>0?Math.round(100/(1+tR)):null,voters:vs.length,img:vs.filter(x=>x.img).length,tally:o.p.screenTally||null,why:String(vs.find(x=>x.why)?.why||'').slice(0,160)||null};}
    const v={since:new Date(since).toISOString(),signals:rows.length,opened:cnt('OPENED'),ruleBlocked:cnt('RULE_BLOCKED'),committeeSkip:cnt('COMMITTEE_SKIP'),expired:cnt('EXPIRED'),paused:cnt('PAUSED'),noResult:cnt('NO_RESULT')+cnt('HELD'),
      reasons,rows:rows.slice(0,30).map(r=>({...r,at:new Date(r.at).toISOString()}))};
    funnelCache={at:now,v};return v;
  }
  // R2544.124: the account ledger for the P&L panel - ONE code path in both modes (TEST: the paper answers GET /fapi/v1/income; LIVE: Binance).
  // Binance doc (Get Income History, 04.11): weight 30, limit <= 1000, startTime/endTime inclusive, data of the last 3 months -> paged, every 5 min.
  const pnlCache={TEST:{at:0,rows:[],error:null},LIVE:{at:0,rows:[],error:null}};let pnlBusy=false;
  async function pnlRefresh(){
    const mode=testModeNow()?'TEST':'LIVE',c=pnlCache[mode];if(pnlBusy||clock()-c.at<5*60000)return c;pnlBusy=true;
    try{const creds=currentCredentials();if(mode==='LIVE'&&!credentialsReady(creds)){c.error='BINANCE_CREDENTIALS_REQUIRED';c.at=clock();return c;}
      if(mode==='LIVE')await transport._syncServerTime();
      const keep=clock()-60*86400000,key=x=>String(x?.incomeType)+':'+String(x?.tranId),seen=new Map(c.rows.map(x=>[key(x),x]));
      let start=c.rows.length?c.rows.reduce((m,x)=>Math.max(m,Number(x.time)||0),0):keep; // R2544.142: no spread over a growing list
      for(let i=0;i<30;i++){const r=await transport._fetchJson('GET','/fapi/v1/income',{params:{startTime:Math.floor(start),endTime:Math.floor(clock()),limit:1000},credentials:creds,signed:true});
        if(!Array.isArray(r))throw new Error('BINANCE_INCOME_UNAVAILABLE');let fresh=0;for(const x of r){if(!seen.has(key(x)))fresh++;seen.set(key(x),x);}
        if(r.length<1000||!fresh)break;start=Math.max(...r.map(x=>Number(x.time)));}
      c.rows=[...seen.values()].filter(x=>Number(x.time)>=keep).sort((a,b)=>Number(a.time)-Number(b.time));c.at=clock();c.error=null;
    }catch(e){c.error=String(e?.message||e).slice(0,120);c.at=clock();}finally{pnlBusy=false;}return c;}
  // a status read only SHOWS the cache: the read runs on its own server timer (a refresh from inside top3Status interleaved with the tick)
  function pnlView(mode,now){const c=pnlCache[mode];
    try{return {...top3Lib.pnlLedger(c.rows,{now,mode,lessons:[...(top3State.lessons||[]),...(z5State().lessons||[])]}),readAt:c.at||null,error:c.error};}catch{return null;}}
  function top3Status(){
    const cfg=top3Lib.readTop3Config(root),gate=cfg.enabled?top3Gate(cfg):{ok:false,reason:'TOP3_DISABLED'};
    const now=clock(),T=Math.floor(now/TOP3_HOUR)*TOP3_HOUR-TOP3_HOUR;
    let closes=top3CloseCache.at&&now-top3CloseCache.at<15000?top3CloseCache.rows:null;
    if(!closes)try{closes=(store.recentJournal?.('POSITION_CLOSED',{limit:400,sinceTs:now-30*86400000})||[]).map(x=>({symbol:x.symbol,...(x.payload||{})})).filter(p=>p.tradeLane==='TOP3_HUNTER');top3CloseCache={at:now,rows:closes};}catch{closes=[];}
    const measured=closes.filter(p=>finite(p.netPnl)!==null),mode=testModeNow()?'TEST':'LIVE';
    const sum=xs=>({closed:xs.length,wins:xs.filter(p=>p.netPnl>0).length,losses:xs.filter(p=>p.netPnl<0).length,netPnl:Number(xs.reduce((a,p)=>a+p.netPnl,0).toFixed(4))});
    const open=new Map((ledgerState.open||[]).map(p=>[p.symbol,p]));
    // R2544.104 KOMUTA MERKEZİ: o anki modun son 30 günü (İlk 3 + ZİRVE-5 dersleri)
    const cc=(()=>{try{return top3Lib.commandSummary([...(top3State.lessons||[]),...(z5State().lessons||[])],{mode,now});}catch{return null;}})();
    let funnel=null;try{funnel=signalFunnel();}catch{}
    const pnl=pnlView(mode,now);
    return {ok:true,version:top3Lib.TOP3_VERSION,tradingMode:mode,positionDesk:deskStatus(),screenGate:(()=>{try{return top3Lib.screenGateBook(top3State.screenGate);}catch{return null;}})(),cc,funnel,pnl, // R2544.176
      switches:{enabled:cfg.enabled,jevMode:cfg.jevMode,committeeMode:cfg.committeeMode===true,liveEnabled:cfg.liveEnabled,partialEnabled:cfg.partial?.enabled===true,topSweep:cfg.top?.requireSweep!==false},partial:{...(cfg.partial||{})},
      subs:Object.values(top3Lib.TOP3_SUBS).map(sb=>{const R=cfg[sb.key],xs=measured.filter(p=>p.setup===sb.setup).map(top3TfView);
        const sumR=ys=>{const rr=ys.map(p=>finite(p.rMultiple)).filter(v=>v!==null);return {...sum(ys),avgR:rr.length?Number((rr.reduce((a,b)=>a+b,0)/rr.length).toFixed(3)):null};};
        return {key:sb.key,name:sb.name,side:sb.side,rule:sb.rule,setup:sb.setup,enabled:R?.enabled===true,jev:top3Lib.subJev(cfg,sb.side),jevSetting:typeof R?.jev==='boolean'?R.jev:null,
          results:{test:sumR(xs.filter(p=>p.tradingMode==='TEST')),live:sumR(xs.filter(p=>p.tradingMode!=='TEST'))}};}),
      rules:{rulesVersion:cfg.rulesVersion,riskPct:cfg.riskPct,leverage:cfg.leverage,maxActive:cfg.maxActive,marginQuote:cfg.marginQuote,long:cfg.long,short:cfg.short,early:cfg.early,top:cfg.top},
      lastScan5:top3State.lastScan5||null,nextScan5At:new Date(Math.floor(now/top3Lib.M5)*top3Lib.M5+top3Lib.M5+8000).toISOString(),
      gate:gate.ok?'OPEN':gate.reason,running:gate.ok===true,jevAvailable:typeof top3Judge==='function',
      // R2544.160 (12.11 17:41 CANLI: the first KEŞİF-SÖZ lot NVDA SHORT was missing from Office - 'kartın dışında 1 pozisyon'): the status list
      // shows the KEŞİF-SÖZ lots too (with their lane); the İlk 3 slot counts still leave them out
      active:Object.values(top3State.active||{}).filter(a=>a?.lane!=='ZIRVE5').map(a=>{const p=open.get(a.symbol);return {...a,deskInfo:deskView(a),entryCommittee:entryCommitteeView(a),indInfo:a.entryFeatures?.ind?.ok?{text:IND.infoText(a.entryFeatures.ind)}:null,experienceInfo:a.entryFeatures?.experience?{verdict:a.entryFeatures.experience.verdict,text:a.entryFeatures.experience.text+(a.entryFeatures.similar?.text?' • '+a.entryFeatures.similar.text:'')}:null,markPrice:finite(p?.markPrice)??finite(a.lastMark),unrealizedPnl:finite(p?.unrealizedPnl),remainingMin:Math.max(0,Math.round((a.deadline-now)/60000)),why:top3Why(a)};}),
      lastScan:top3State.lastScan||null,recentSignals:(top3State.recentSignals||[]).slice(0,12),recentCloses:closes.slice(0,12).map(p=>({symbol:p.symbol,side:p.side,setup:p.setup,exitType:p.exitType,netPnl:finite(p.netPnl),rMultiple:finite(p.rMultiple),closedAt:p.closedAt,tradingMode:p.tradingMode||'LIVE'})),
      results:{test:sum(measured.filter(p=>p.tradingMode==='TEST')),live:sum(measured.filter(p=>p.tradingMode!=='TEST'))},
      testWindow:top3WindowView(now),
      settings:{marginQuote:cfg.marginQuote,marginAuto:cfg.marginQuote===null,leverage:cfg.leverage,safeLeverage:{long:top3Lib.safeLeverage(cfg.long.stopPct),shortMin:top3Lib.safeLeverage(cfg.short.maxStopPct),shortMax:top3Lib.safeLeverage(cfg.short.minStopPct)},effectiveLong:Math.min(cfg.leverage,top3Lib.safeLeverage(cfg.long.stopPct))},
      playbook:(()=>{try{return top3Lib.playbook([...(top3State.lessons||[]),...(z5State().lessons||[])],{mode});}catch{return null;}})(), // R2544.132
      // R2544.147: the memory / report card shown = what an entry recalls from (TEST + LIVE lessons), not only the current mode's
      brain:(()=>{try{const all=[...(top3State.lessons||[]),...(z5State().lessons||[])],sc=top3Lib.brainScore(all,{mode:'ALL'});
        // the latest recall: an open lot's entry recall, else the newest lesson that has one, else the newest lesson replayed on what came before it
        const act=Object.values(top3State.active||{}).filter(a=>a?.entryFeatures?.brain).sort((a,b)=>(b.openedAt||0)-(a.openedAt||0))[0];
        let last=act?{symbol:act.symbol,side:act.side,rule:act.rule,lane:act.lane||'ILK3',openedAt:act.openedAt,status:'OPEN',...act.entryFeatures.brain}:null;
        if(!last){const ls=all.filter(l=>l).sort((a,b)=>(b.openedAt||0)-(a.openedAt||0)),w=ls.find(l=>l.features?.brain),l=w||ls[0];
          if(l){const b=w?w.features.brain:top3Lib.brainCase(all.filter(p=>p&&p.closedAt<l.openedAt),l.rule,{...(l.features||{}),stopPct:l.stopPct});
            last={symbol:l.symbol,side:l.side,rule:l.rule,openedAt:l.openedAt,status:'CLOSED',R:Number(Number(l.rMultiple).toFixed(2)),hit:top3Lib.brainHit(b.lean,Number(l.rMultiple)),replay:!w,...b};}}
        return {score:sc,last};}catch{return null;}})(),
      learning:{...top3Lib.experienceSummary(top3State.lessons),causes:{LONG_EARLY_RETEST:top3Lib.causeStats(top3State.lessons,'LONG_EARLY_RETEST').text,SHORT_TOP_BREAK:top3Lib.causeStats(top3State.lessons,'SHORT_TOP_BREAK').text},
        autopsies:(top3State.lessons||[]).filter(l=>l.autopsy?.ok).slice(-5).reverse().map(l=>({symbol:l.symbol,side:l.side,rule:l.rule,R:l.rMultiple,text:l.autopsy.text})),limitsInTest:{maxActive:cfg.maxActive},limitsInLive:{maxActive:cfg.maxActive,sameSignalBlockH:24,repeatSignals:'NOT_TAKEN'},
        sameCoinPauseH:cfg.rulesVersion===2?{long:cfg.early.cooldownH,short:cfg.top.cooldownH,afterStop:cfg.top.cooldownAfterStopH}:null},
      windowResults:top3State.window?sum(measured.filter(p=>p.tradingMode==='TEST'&&Date.parse(p.openedAt||p.closedAt||'')>=top3State.window.startedAt)):null,
      history:{hours7d:top3Ranks.hoursCovered(T,168*TOP3_HOUR),hours24h:top3Ranks.hoursCovered(T+TOP3_HOUR,24*TOP3_HOUR),bootstrap:top3State.bootstrap||null},
      pendingCloses:(top3State.pendingCloses||[]).length,nextScanAt:new Date(Math.floor(now/TOP3_HOUR)*TOP3_HOUR+TOP3_HOUR+40000).toISOString()};
  }
  function laneStatus(){
    const m=readTradingMode(root,defaultTradingMode),armed=armedNow(),l=readLanes(),t=top3Lib.readTop3Config(root),oto=readLeaderAutoConfig().config?.enabled===true;
    return {mode:m.mode,running:armed,normal:{selected:l.normal,active:armed&&oto,defaulted:l.defaulted,decisions:'JEV',
        sub:{scalp5m:{selected:l.scalp5m,active:armed&&oto&&l.scalp5m},trade15m:{selected:l.trade15m,active:armed&&oto&&l.trade15m},
          burst:{selected:l.burst,active:armed&&oto&&l.burst&&burstAllowedNow(),liveAllowed:readLeaderAutoConfig().config?.burstLiveEnabled===true}}},
      top3:{selected:t.enabled,liveAllowed:t.liveEnabled,active:armed&&t.enabled&&(m.mode==='TEST'||t.liveEnabled),decisions:jevKurul(t)?'RULE_PLUS_JEV_COMMITTEE':t.committeeMode===true?'RULE_PLUS_COMMITTEE':t.jevMode?'RULE_PLUS_JEV':'RULE',
        sub:{early:{name:top3Lib.TOP3_SUBS.early.name,selected:t.early.enabled===true,jev:top3Lib.subJev(t,'LONG')},top:{name:top3Lib.TOP3_SUBS.top.name,selected:t.top.enabled===true,jev:top3Lib.subJev(t,'SHORT')}}},
      kesif:(()=>{const c=readSozConfig(),g=sozGate(c);return {name:'KEŞİF-SÖZ',selected:c.enabled,liveAllowed:c.enabled,active:g.ok===true,
        gate:g.ok?'OPEN':g.reason,newEntriesOnly:true,shadowEnabled:kesifCfg().enabled===true,
        // Claude M6 P2-1 (görünen = gerçek): a KEŞİF-SÖZ entry is the word holder MODEL's forecast (no JEV entry call); the open lot is managed
        // by the position desk (JEV / committee as set) and, when allowed, Goxel. Never borrow the İlk 3 entry label.
        decisions:'MODEL_SOZ_ENTRY_DESK_MANAGED',entryBy:'MODEL',managedBy:c.goxelExit===false?'DESK':'DESK_GOXEL',
        sizing:{marginQuote:c.marginQuote,leverage:c.leverage,revision:c.sizingRevision}};})(),
      zirve5:(()=>{const c=z5Lib.readConfig(root);return {selected:c.enabled,liveAllowed:c.liveEnabled,active:armed&&c.enabled&&(m.mode==='TEST'||c.liveEnabled),decisions:jevKurul(c)?'RULE_PLUS_JEV_COMMITTEE':c.committeeMode===true?'RULE_PLUS_COMMITTEE':c.jevMode?'RULE_PLUS_JEV':'RULE',name:'ZİRVE-5'};})()};
  }
  // R2544.57 lane switches (Office / APK / API). Turning a lane ON in LIVE needs confirm 'LIVE'; OFF is immediate (open lots
  // keep their own exits). The normal lane's OTO follows only while the run is on (never analysis while stopped).
  function selectLanes(patch={}){
    const live=readTradingMode(root,defaultTradingMode).mode==='LIVE',running=armedNow(),p={};
    for(const k of ['normal','top3','zirve5','kesif',...SUB_LANES])if(typeof patch?.[k]==='boolean')p[k]=patch[k];
    if(!Object.keys(p).length)return {ok:false,reasons:['LANE_SWITCH_MISSING']};
    if(live&&Object.values(p).some(v=>v===true)&&patch?.confirm!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
    {const sp={};for(const k of SUB_LANES)if(k in p)sp[k]=p[k];if(Object.keys(sp).length)writeLanes(sp);}
    if('burst' in p&&live){const o=configureLeaderAuto({burstLiveEnabled:p.burst===true});if(!o.ok)return o;} // R2544.142
    if('normal' in p){
      writeLanes({normal:p.normal});
      if(!p.normal||running){const o=configureLeaderAuto({enabled:p.normal&&running});if(!o.ok)return o;}
    }
    if('top3' in p){
      const t=configureTop3({enabled:p.top3,...(live?{liveEnabled:p.top3,confirm:'LIVE'}:{}),source:String(patch?.source||'LANES').slice(0,40)});
      if(t.ok===false)return t;
    }
    // R2544.64 ZİRVE-5 SHORT: its own switch (TEST-only lane; in LIVE the choice is kept but the gate stays closed)
    if('zirve5' in p){const z=configureZ5({enabled:p.zirve5,...(live?{liveEnabled:p.zirve5,confirm:'LIVE'}:{}),source:String(patch?.source||'LANES').slice(0,40)});if(z.ok===false)return z;}
    // Only the entry permission changes: no shadow settings, margin or open-lot management.
    if('kesif' in p){const c=writeSozConfig({enabled:p.kesif});if(c.enabled!==p.kesif)return {ok:false,reasons:['KESIF_SOZ_WRITE_FAILED']};}
    runJournal('LANES_SELECTED',{...p,mode:live?'LIVE':'TEST',running,source:String(patch?.source||'OFFICE').slice(0,40)});
    return {ok:true,lanes:laneStatus()};
  }
  // The APK / old Office OTO switch (POST /live/leader-auto enabled) is the normal lane choice: remember it.
  function rememberNormalLane(enabled){if(typeof enabled!=='boolean')return;writeLanes({normal:enabled});runJournal('LANES_SELECTED',{normal:enabled,source:'LEADER_AUTO_API'});}
  // Only the user's Office buttons call this (server route). LIVE needs the explicit 'LIVE' confirmation.
  function configureTop3(patch={}){
    const p={};for(const k of ['enabled','jevMode','liveEnabled','earlyEnabled','topEnabled','partialEnabled','topSweep','committeeMode'])if(typeof patch?.[k]==='boolean')p[k]=patch[k];
    if(p.committeeMode===true&&p.jevMode===true){}else if(p.committeeMode===true)p.jevMode=false;else if(p.jevMode===true)p.committeeMode=false; // R2544.89 karar sahibi: KURAL / JEV / KURUL; R2544.127 + JEV+KURUL (ikisi birlikte)
    for(const k of ['earlyJev','topJev'])if(patch&&Object.prototype.hasOwnProperty.call(patch,k)&&(typeof patch[k]==='boolean'||patch[k]===null))p[k]=patch[k];
    const restart=patch?.restartWindow===true;if(restart)p.enabled=true;
    // R2544.73: kâr koruma level (R 0,5-5) / share (0,1-0,9); null = default 2R / 50 %. LIVE needs the 'LIVE' confirmation.
    for(const [k,lo,hi] of [['partAtR',0.5,5],['partShare',0.1,0.9]])if(patch&&Object.prototype.hasOwnProperty.call(patch,k)&&patch[k]!==undefined){
      const v=patch[k]===null||patch[k]===''?null:finite(patch[k]);if(v!==null&&!(v>=lo&&v<=hi))return {ok:false,reasons:[k==='partAtR'?'TOP3_PARTIAL_LEVEL_INVALID':'TOP3_PARTIAL_SHARE_INVALID']};p[k]=v;}
    // R2544.67: a sub-strategy switched ON in LIVE needs the explicit 'LIVE' confirmation (OFF is immediate)
    if(!testModeNow()&&(p.earlyEnabled===true||p.topEnabled===true||p.committeeMode===true||typeof p.partialEnabled==='boolean'||typeof p.topSweep==='boolean'||'partAtR' in p||'partShare' in p)&&patch?.confirm!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
    // R2544.57: margin / leverage from Office; in LIVE only with the explicit 'LIVE' confirmation
    const sp={};for(const k of ['marginQuote','leverage'])if(patch&&Object.prototype.hasOwnProperty.call(patch,k)&&patch[k]!==undefined)sp[k]=patch[k];
    if(Object.keys(sp).length){
      if(!testModeNow()&&patch?.confirm!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
      const w=top3Lib.writeTop3Settings(root,sp);if(!w.ok)return w;
      try{store.journal('TOP3_SETTINGS_CHANGED',null,{changed:w.changed,mode:testModeNow()?'TEST':'LIVE',source:String(patch?.source||'OFFICE').slice(0,40)});}catch{}
      if(!Object.keys(p).length)return {...top3Status(),changed:w.changed};
    }
    if(!Object.keys(p).length)return {ok:false,reasons:['TOP3_SWITCH_MISSING']};
    if(p.liveEnabled===true&&patch?.confirm!=='LIVE')return {ok:false,reasons:['EXPLICIT_LIVE_CONFIRMATION_REQUIRED']};
    const before=top3Lib.readTop3Config(root),after=top3Lib.writeTop3Switches(root,p);
    try{store.journal('TOP3_CONFIG_CHANGED',null,{before:{enabled:before.enabled,jevMode:before.jevMode,liveEnabled:before.liveEnabled,early:before.early.enabled,top:before.top.enabled,earlyJev:before.early.jev??null,topJev:before.top.jev??null},after:{enabled:after.enabled,jevMode:after.jevMode,liveEnabled:after.liveEnabled,early:after.early.enabled,top:after.top.enabled,earlyJev:after.early.jev??null,topJev:after.top.jev??null},restartWindow:restart,source:String(patch?.source||'OFFICE').slice(0,40)});}catch{}
    if(testModeNow()&&after.enabled===true&&(restart||(p.enabled===true&&before.enabled!==true)))top3StartWindow(restart?'RESTART':'SWITCHED_ON');
    return {...top3Status(),changed:p};
  }

  restoreCooldownsFromJournal();
  restoreBurstClosesFromJournal();
  return { userSizingStatus, configureUserSizing, kesifStatus, configureKesif, userCloseLot, realWalletSummary, updateCredentials, pnlRefresh, tradingModeStatus, setTradingMode, runControl, runStatus, testSupervisorTick, top3Tick, top3Status, top3ChartView, configureTop3, z5Tick, z5Status, configureZ5, moverAuditTick, moverAuditStatus, _testZ5State:()=>z5State(), _testTop3CloseRecord:(c,inc,path)=>top3CloseRecord(c,inc,path), laneStatus, selectLanes, rememberNormalLane, _testSubLaneGate:subLaneGate,    _testTopUp:testTopUp,_testOpenSnapshot:top3OpenSnapshot,_testArmState:()=>({...armState}),
    decisionAdvisors,
    // R2544.198 ANLIK HAT (gölge): Goxel PRO'nun giriş öncesi 9 ekran okuması, iki yön; yalnız okuma (REST), emir yok
    anlikExec:(anlikExec=createAnlikExecutor({transport,credentials:()=>currentCredentials(),credentialsReady,armed:()=>armedNow(),testMode:()=>testModeNow(),
      readExec:()=>anlikLib.readConfig(root).exec,topUp:m=>testTopUp(m,'ANLIK'),
      // R2544.212 ANLIK HAFIZASI: kapanan her gerçek/kâğıt ANLIK lotu ana beyne ders (kendi hafızası, en çok 500; olay akışı + öğrenim kaydı)
      onLesson:rec=>{const lesson=buildAnlikLesson(rec,top3Lib.buildLesson);
        const file=path.join(root,'data','anlik','anlik-dersler.json');let list=[];try{list=JSON.parse(fs.readFileSync(file,'utf8'));if(!Array.isArray(list))list=[];}catch{}
        if(!list.some(l=>l.id===lesson.id)){list.push(lesson);if(list.length>500)list=list.slice(-500);try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(list));fs.renameSync(file+'.tmp',file);}catch{}}
        try{store.journal('ANLIK_LESSON',rec.sym,lesson);}catch{}
        try{store.recordLearning?.('ANLIK_LESSON',rec.sym,{...lesson,setup:'ANLIK_'+rec.variant,outcomePct:lesson.resultPct!==null?lesson.resultPct*100:null,authority:'ANLIK_LANE_MEMORY'});}catch{}},
      // R2544.203 CANLI'ya hazırlık: bakiye yalnız önbellekten (ağ çağrısı yok); 'CANLI'ya geç' ile hangi hatların da başlayacağı
      balance:()=>{const v=accountSummaryCache.value;return v&&v.ok?{ok:true,kip:testModeNow()?'TEST':'LIVE',available:finite(v.availableBalance),wallet:finite(v.walletBalance),yasSn:Math.round((clock()-accountSummaryCache.at)/1000)}:{ok:false,kip:testModeNow()?'TEST':'LIVE',reason:String((v?.reasons||[])[0]||'HENUZ_OKUNMADI').slice(0,60)};},
      lanes:()=>{const l=readLanes();let t3=false,z5=false,soz=false;try{t3=top3Lib.readTop3Config(root).enabled===true;}catch{}try{z5=z5Lib.readConfig(root).enabled===true;}catch{}try{soz=readSozConfig().enabled===true;}catch{}
        return {normal:l.normal===true,ilk3:t3,zirve5:z5,kesifSoz:soz};},journal:(k,s,p)=>{try{store.journal(k,s,p);}catch{}},clock,dataDir:path.join(root,'data'),
      symbolBusy:sym=>{const s=String(sym||'').toUpperCase();return !!(burstCurrentPosition(s)||activeBurstFor(s)||activeTop3For(s)||(fiboInst&&fiboInst.hasOpen(s))||(alfaInst&&alfaInst.hasOpen(s))||(sepetExec&&sepetExec.hasOpen(s))||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===s));}})),
    // R2544.275 SEPET yürütücüsü: ANLIK ile aynı yürütücü (TEST kâğıt / CANLI Binance, AYNI çağrılar); kendi anahtarları, kendi açık-lot dosyası (data\sepet\anlik)
    sepetExec:(sepetExec=createAnlikExecutor({transport,credentials:()=>currentCredentials(),credentialsReady,armed:()=>armedNow(),testMode:()=>testModeNow(),
      readExec:()=>sepetLib.readConfig(root).exec,topUp:m=>testTopUp(m,'SEPET'),
      onLesson:rec=>{const lesson=sepetLib.buildSepetLesson(rec,top3Lib.buildLesson);
        const file=path.join(root,'data','sepet','sepet-dersler.json');let list=[];try{list=JSON.parse(fs.readFileSync(file,'utf8'));if(!Array.isArray(list))list=[];}catch{}
        if(!list.some(l=>l.id===lesson.id)){list.push(lesson);if(list.length>500)list=list.slice(-500);try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(list));fs.renameSync(file+'.tmp',file);}catch{}}
        try{store.journal('SEPET_LESSON',rec.sym,lesson);}catch{}
        try{store.recordLearning?.('SEPET_LESSON',rec.sym,{...lesson,setup:'SEPET_'+rec.variant,outcomePct:lesson.resultPct!==null?lesson.resultPct*100:null,authority:'SEPET_LANE_MEMORY'});}catch{}},
      balance:()=>{const v=accountSummaryCache.value;return v&&v.ok?{ok:true,kip:testModeNow()?'TEST':'LIVE',available:finite(v.availableBalance),wallet:finite(v.walletBalance),yasSn:Math.round((clock()-accountSummaryCache.at)/1000)}:{ok:false,kip:testModeNow()?'TEST':'LIVE',reason:String((v?.reasons||[])[0]||'HENUZ_OKUNMADI').slice(0,60)};},
      journal:(k,s,p)=>{try{store.journal(String(k).replace(/^ANLIK_/,'SEPET_'),s,p);}catch{}},clock,dataDir:path.join(root,'data','sepet'),
      symbolBusy:sym=>{const s=String(sym||'').toUpperCase();return !!(burstCurrentPosition(s)||activeBurstFor(s)||activeTop3For(s)||(fiboInst&&fiboInst.hasOpen(s))||(alfaInst&&alfaInst.hasOpen(s))||(anlikExec&&anlikExec.hasOpen(s))||(spartacusInst&&spartacusInst.hasOpen(s))||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===s));}})),
    anlikGoxel:async sym=>{if(!/^[A-Z0-9]{1,28}USDT$/.test(String(sym||'')))return null;const {sc,pk}=await gxScreens(sym,clock());return {L:KESIF.goxelEntry('LONG',sc,pk),S:KESIF.goxelEntry('SHORT',sc,pk)};},
    registerSpartacus:sp=>{spartacusInst=sp;},
    // R2544.372 FİBO + HACİM: TEST kâğıt / CANLI Binance aynı çağrılar; açıkken öbür hatların yeni girişi durur (emri 'FBH' ile başlar)
    registerFibo:f=>{fiboInst=f;transport.girisBekcisi=p=>(fiboInst?.tekMi?.()===true&&!/^(FBH|ALF)/.test(String(p.newClientOrderId||'')))?'YALNIZ_FIBO_HACIM':null;},
    registerAlfa:a=>{alfaInst=a;}, // R2544.385 Alfa stratejisi (emri 'ALF' ile başlar)
    // R2544.385: Fibo + hacim ile Alfa aynı motoru, aynı emir yolunu kullanır; birinin işlemi olan coine öbürü girmez ve kaldıracına dokunmaz
    fiboDeps:(ad='FIBO_HACIM',oteki=()=>alfaInst)=>({transport,credentials:()=>currentCredentials(),credentialsReady,armed:()=>armedNow(),testMode:()=>testModeNow(),
      entryAllowed:()=>!['LIVE_WIND_DOWN','CLOSING_TEST','RESETTING_TEST'].includes(runState.liveSwitch?.state)&&!readTradingMode(root,defaultTradingMode).liveWindDownAt,
      topUp:m=>testTopUp(m,ad),
      balance:()=>{const v=accountSummaryCache.value;return v&&v.ok?{ok:true,kip:testModeNow()?'TEST':'LIVE',available:finite(v.availableBalance),wallet:finite(v.walletBalance)}:{ok:false,kip:testModeNow()?'TEST':'LIVE'};},
      komsuMesgul:sym=>oteki()?.hasOpen?.(sym)===true,
      symbolBusy:sym=>{const s=String(sym||'').toUpperCase();return !!(oteki()?.hasOpen?.(s)||burstCurrentPosition(s)||activeBurstFor(s)||activeTop3For(s)||(anlikExec&&anlikExec.hasOpen(s))||(sepetExec&&sepetExec.hasOpen(s))||(spartacusInst&&spartacusInst.hasOpen(s))||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===s));},
      journal:(k,s,p)=>{try{store.journal(k,s,p);}catch{}},
      // kapanan her işlem beyne ders olarak yazılır (giriş/çıkış ve çizim dahil)
      onLesson:r=>{try{store.recordLearning?.(ad+'_LESSON',r.sym,{...r,setup:ad+'_'+(ad==='ALFA'?r.f?.tur:r.tur),outcomePct:r.toplam>0&&r.ort>0?r.net/(r.toplam*r.ort)*100:null,authority:ad+'_MEMORY'});}catch{}},clock}),
    alfaDeps(){return this.fiboDeps('ALFA',()=>fiboInst);},
    spartacusDeps:()=>({tekBaska:()=>fiboInst?.tekMi?.()===true,transport,credentials:()=>currentCredentials(),credentialsReady,armed:()=>armedNow(),testMode:()=>testModeNow(),
      commanderEntryAllowed:()=>!['LIVE_WIND_DOWN','CLOSING_TEST','RESETTING_TEST'].includes(runState.liveSwitch?.state)
        && !readTradingMode(root,defaultTradingMode).liveWindDownAt,
      topUp:m=>testTopUp(m,'SPARTACUS'),
      balance:()=>{const v=accountSummaryCache.value;return v&&v.ok?{ok:true,kip:testModeNow()?'TEST':'LIVE',available:finite(v.availableBalance),wallet:finite(v.walletBalance),yasSn:Math.round((clock()-accountSummaryCache.at)/1000)}:{ok:false,kip:testModeNow()?'TEST':'LIVE',reason:String((v?.reasons||[])[0]||'HENUZ_OKUNMADI').slice(0,60)};},
      symbolBusy:sym=>{const s=String(sym||'').toUpperCase();return !!(burstCurrentPosition(s)||activeBurstFor(s)||activeTop3For(s)||(fiboInst&&fiboInst.hasOpen(s))||(alfaInst&&alfaInst.hasOpen(s))||(anlikExec&&anlikExec.hasOpen(s))||(sepetExec&&sepetExec.hasOpen(s))||(pendingOrders||[]).some(p=>String(p?.symbol||'').toUpperCase()===s));},
      goxelCheck:async(sym,batch)=>{if(!/^[A-Z0-9]{1,28}USDT$/.test(String(sym||'')))return null;const {sc,pk}=await gxScreens(sym,batch?.at??clock(),batch);return {L:KESIF.goxelEntry('LONG',sc,pk),S:KESIF.goxelEntry('SHORT',sc,pk)};},
      journal:(k,s,p)=>{try{store.journal(k,s,p);}catch{}},recordLearning:(k,s,p)=>{try{store.recordLearning?.(k,s,p);}catch{}},clock}),
    _testKesifTick:()=>kesifTick(), _testKesifState:()=>kesifState, _testTop3Settle:()=>top3Settle(), _testUserCloseTick:n=>userCloseTick(n), _testGoxelLive:()=>goxelLiveTick(), _testDeskLooks:()=>deskLooks,
    _testTop3State:()=>top3State, _testDeskTick:()=>positionDeskTick(), _testDeskGuard:o=>Object.assign(DESK_GUARD,o||{}), _testTop3Ranks:()=>top3Ranks, _testTop3Cooldown:(s,side)=>top3Cooldown(s,side,top3Lib.readTop3Config(root)), testModeActive:testModeNow, _testPaper:()=>paper, _testBurstLossPause:()=>{burstLossCache={at:0,value:null};return burstLossPause();}, _testBurstCloseRecord:burstCloseRecord, _testQueueBurstClose:queueBurstClose, _testBurstClosePending:()=>burstClosePending.map(x=>({...x})), _testRestoreBurstCloses:restoreBurstClosesFromJournal, _testLossStreakPause:lossStreakPause, _testNoteClosedForStreak:noteClosedForStreak, _testReentryBlock:reentryBlock, status, accountSummary, binanceRecoveryProbe, liveReadiness, arm, disarm, execute, executeLeader, configureLeaderAuto, leaderAutoStatus, leaderAutoTick, planWorkerTick, activePositionReviewTick, hasPendingUrgentReview, positionManagerStatus, runnerTick, runnerStatus:runnerSummary, guardStatus:guardSummary, _testRegisterRunner:registerRunner, scalpFastLaneTick, fastLaneStatus:fastLaneSummary, burstArmTick, burstScalpTick, burstStatus, positionLedgerTick, positionsStatus, backfillClosedOutcomes, positionRestStatus, _testState:()=>({leaderAnalysisState,runnerState,burst:burstStatus()}), readPolicy:() => publicPolicy(readPolicy(root)),
    // CLAUDE_R2543: saf yardımcılar testten doğrulanabilsin (davranış değiştirmez, salt okunur).
    _testHelpers:{classifyExit,recoverInitialEntry} };
}

module.exports = { LIVE_RESOURCE, LIVE_OWNER, normalizePolicy, resolveCredentials, requestedExecutionSettings, applyDynamicSizingGuards, jevFinalAuthorityPreflight, createLiveController };
