'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const LEGAL_CONSENT_VERSION = 'JEV-LEGAL-TR-V1';
const LICENSE_TOKEN_PREFIX = 'JEV1';
const CLOCK_ROLLBACK_TOLERANCE_MS = 10 * 60 * 1000;
const REMOTE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const REMOTE_CACHE_GRACE_MS = 72 * 60 * 60 * 1000;

const PLACEHOLDER_HARDWARE_RE = /^(?:TO BE FILLED BY O\.?E\.?M\.?|DEFAULT STRING|SYSTEM SERIAL NUMBER|SYSTEM PRODUCT NAME|NOT APPLICABLE|NOT SPECIFIED|UNKNOWN|NONE|N\/?A|EMPTY|0+|-+|F+|[0-]+|[F-]+)$/i;

const PC_REQUIREMENTS = {
  minimum: {
    os: 'Windows 10 / 11 (64-bit)',
    cpuCores: 4,
    ramGb: 8,
    diskFreeGb: 5,
    network: 'Kesintisiz internet (Binance Futures WebSocket + REST)',
    power: 'Prizde Uyku Modu = Asla (Kapali)'
  },
  recommended: {
    os: 'Windows 11 Pro / Home (64-bit)',
    cpuCores: 6,
    ramGb: 16,
    diskFreeGb: 20,
    network: '25+ Mbps kablolu (Ethernet) veya guclu Wi-Fi, dusuk gecikme',
    power: '7/24 acik + Kesintisiz Guc Kaynagi (UPS) veya mini PC'
  }
};

function cleanHwPart(v) {
  const s = String(v ?? '').trim().toUpperCase();
  if (!s || PLACEHOLDER_HARDWARE_RE.test(s)) return '';
  if (/^0{8}(?:-0{4}){3}-0{12}$/.test(s) || /^F{8}(?:-F{4}){3}-F{12}$/.test(s)) return '';
  return s;
}

function formatHwidFromParts(parts = {}) {
  const guid = cleanHwPart(parts.machineGuid);
  const uuid = cleanHwPart(parts.csUuid);
  const bios = cleanHwPart(parts.biosSerial);
  const material = (guid || uuid || bios)
    ? `JEV-HWID-V1|${guid}|${uuid}|${bios}`
    : `JEV-HWID-FALLBACK-V1|${String(parts.hostname || os.hostname()).trim().toUpperCase()}|${process.platform}|${process.arch}`;
  const hex = crypto.createHash('sha256').update(material, 'utf8').digest('hex').toUpperCase();
  return `JEV-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

function readWindowsHardwareParts() {
  if (process.platform !== 'win32') return {};
  let machineGuid = '';
  try {
    const regOut = execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 }
    );
    const m = regOut.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    if (m) machineGuid = m[1].trim();
  } catch {}
  let csUuid = '';
  let biosSerial = '';
  try {
    const psOut = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$u=(Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty UUID);$b=(Get-CimInstance -ClassName Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty SerialNumber);[Console]::Out.Write(($u -as [string])+"|"+($b -as [string]))'
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 4500 }
    );
    const parts = String(psOut || '').split('|');
    csUuid = (parts[0] || '').trim();
    biosSerial = (parts[1] || '').trim();
  } catch {}
  return { machineGuid, csUuid, biosSerial };
}

function computeHardwareId({ rawParts = null } = {}) {
  const parts = rawParts || readWindowsHardwareParts();
  return formatHwidFromParts(parts);
}

function readJsonSafe(file) {
  try {
    if (!file || !fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeConfirmText(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/İ/g, 'I')
    .replace(/\s+/g, ' ');
}

function decodeBase64UrlJson(b64Url) {
  const text = Buffer.from(String(b64Url || ''), 'base64url').toString('utf8');
  return JSON.parse(text);
}

function buildPublicKeyObject(pubJwk) {
  if (!pubJwk || pubJwk.kty !== 'RSA' || !pubJwk.n || !pubJwk.e) {
    throw new Error('LICENSE_PUBLIC_KEY_INVALID');
  }
  return crypto.createPublicKey({
    key: { kty: 'RSA', n: String(pubJwk.n), e: String(pubJwk.e) },
    format: 'jwk'
  });
}

function verifyRsaPayload(payloadB64Url, sigB64Url, pubKeyObj) {
  if (!payloadB64Url || !sigB64Url || !pubKeyObj) return false;
  try {
    return crypto.verify(
      'RSA-SHA256',
      Buffer.from(String(payloadB64Url), 'utf8'),
      pubKeyObj,
      Buffer.from(String(sigB64Url), 'base64url')
    );
  } catch {
    return false;
  }
}

function verifySignedToken(token, { pubJwk, expectedHwid = null, nowMs = Date.now() } = {}) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_TOKEN_PREFIX) {
    return { valid: false, reason: 'SPARTACUS_LICENSE_FORMAT_INVALID' };
  }
  let pubKeyObj;
  try {
    pubKeyObj = buildPublicKeyObject(pubJwk);
  } catch {
    return { valid: false, reason: 'SPARTACUS_PUBLIC_KEY_MISSING' };
  }
  const [, payloadB64Url, sigB64Url] = parts;
  if (!verifyRsaPayload(payloadB64Url, sigB64Url, pubKeyObj)) {
    return { valid: false, reason: 'SPARTACUS_LICENSE_SIGNATURE_INVALID' };
  }
  let payload;
  try {
    payload = decodeBase64UrlJson(payloadB64Url);
  } catch {
    return { valid: false, reason: 'SPARTACUS_LICENSE_PAYLOAD_INVALID' };
  }
  if (!payload || payload.v !== 1 || !Number.isFinite(Number(payload.exp))) {
    return { valid: false, reason: 'SPARTACUS_LICENSE_PAYLOAD_INVALID' };
  }
  const tier = String(payload.tier || 'CLIENT').toUpperCase();
  const hwid = String(payload.hwid || '').trim().toUpperCase();
  if (tier !== 'OWNER_UNLIMITED') {
    if (!hwid || (expectedHwid && hwid !== String(expectedHwid).trim().toUpperCase())) {
      return { valid: false, reason: 'SPARTACUS_LICENSE_HWID_MISMATCH', payload };
    }
  }
  const exp = Number(payload.exp);
  if (Number.isFinite(Number(nowMs)) && Number(nowMs) >= exp) {
    return { valid: false, reason: 'SPARTACUS_LICENSE_EXPIRED', payload };
  }
  return { valid: true, reason: null, payload };
}

function verifyRevocationManifest(manifest, { pubJwk, minIssuedAtMs = 0 } = {}) {
  if (!manifest || manifest.v !== 1 || !manifest.payloadB64Url || !manifest.sigB64Url) {
    return { valid: false, reason: 'MANIFEST_FORMAT_INVALID' };
  }
  let pubKeyObj;
  try {
    pubKeyObj = buildPublicKeyObject(pubJwk);
  } catch {
    return { valid: false, reason: 'PUBLIC_KEY_MISSING' };
  }
  if (!verifyRsaPayload(manifest.payloadB64Url, manifest.sigB64Url, pubKeyObj)) {
    return { valid: false, reason: 'MANIFEST_SIGNATURE_INVALID' };
  }
  let payload;
  try {
    payload = decodeBase64UrlJson(manifest.payloadB64Url);
  } catch {
    return { valid: false, reason: 'MANIFEST_PAYLOAD_INVALID' };
  }
  const issuedAtMs = Number(payload?.issuedAtMs);
  if (!Number.isFinite(issuedAtMs) || issuedAtMs < Number(minIssuedAtMs || 0)) {
    return { valid: false, reason: 'MANIFEST_STALE_REPLAY' };
  }
  return { valid: true, reason: null, payload };
}

function inspectSleepSettingWin32() {
  if (process.platform !== 'win32') return { sleepAcMinutes: null, hibernateAcMinutes: null, ok: true };
  try {
    const out = execFileSync('powercfg.exe', ['/query', 'SCHEME_CURRENT', 'SUB_SLEEP'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000
    });
    const matches = [...out.matchAll(/STANDBYIDLE[\s\S]{0,600}?AC\s+Power\s+Setting\s+Index:\s+0x([0-9a-fA-F]+)/gi)];
    let standbySec = null;
    if (matches.length) {
      standbySec = parseInt(matches[0][1], 16);
    } else {
      const m2 = out.match(/AC\s+(?:G[uü][çc]|Power)\s+Setting\s+Index:\s+0x([0-9a-fA-F]+)/i)
        || out.match(/(?:Geçerli\s+)?AC\s+Güç\s+Ayarı\s+Dizini:\s+0x([0-9a-fA-F]+)/i);
      if (m2) standbySec = parseInt(m2[1], 16);
    }
    const sleepAcMinutes = Number.isFinite(standbySec) ? Math.round(standbySec / 60) : null;
    return {
      sleepAcMinutes,
      ok: sleepAcMinutes === null ? true : sleepAcMinutes === 0
    };
  } catch {
    return { sleepAcMinutes: null, ok: true };
  }
}

function readWindowsDiskFreeGb(targetPath) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(targetPath);
      const freeBytes = Number(st.bavail) * Number(st.bsize);
      if (Number.isFinite(freeBytes)) return Math.round((freeBytes / (1024 ** 3)) * 10) / 10;
    }
  } catch {}
  return null;
}

async function inspectSystemReadiness({ root, fetchImpl = globalThis.fetch } = {}) {
  const cpus = os.cpus() || [];
  const cpuCores = cpus.length || 0;
  const cpuModel = cpus[0]?.model ? String(cpus[0].model).trim() : null;
  const ramTotalGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const is64Bit = process.arch === 'x64' || process.arch === 'arm64';
  const targetDir = root && fs.existsSync(root) ? root : process.cwd();
  const diskFreeGb = readWindowsDiskFreeGb(targetDir);
  const sleep = inspectSleepSettingWin32();

  let binanceReachable = false;
  let binancePingMs = null;
  let clockDriftMs = null;
  let binanceError = null;
  if (typeof fetchImpl === 'function') {
    const t0 = Date.now();
    try {
      const r = await fetchImpl('https://fapi.binance.com/fapi/v1/time', {
        method: 'GET',
        signal: AbortSignal.timeout(5000)
      });
      binancePingMs = Date.now() - t0;
      if (r.ok) {
        const j = await r.json();
        const st = Number(j?.serverTime);
        binanceReachable = true;
        if (Number.isFinite(st)) clockDriftMs = Math.round(Date.now() - st);
      } else {
        binanceError = `HTTP ${r.status}`;
      }
    } catch (e) {
      binanceError = String(e?.cause?.code || e?.message || e).slice(0, 100);
    }
  }

  const checks = [
    {
      id: 'os64',
      label: 'İşletim Sistemi (64-bit)',
      status: is64Bit ? 'PASS' : 'FAIL',
      measured: `${os.platform()} ${os.release()} (${process.arch})`,
      required: PC_REQUIREMENTS.minimum.os
    },
    {
      id: 'cpu',
      label: 'İşlemci (CPU Çekirdek)',
      status: cpuCores >= 6 ? 'PASS' : (cpuCores >= 4 ? 'WARN' : 'FAIL'),
      measured: `${cpuCores} çekirdek${cpuModel ? ' • ' + cpuModel.slice(0, 48) : ''}`,
      required: `Min ${PC_REQUIREMENTS.minimum.cpuCores} / Önerilen ${PC_REQUIREMENTS.recommended.cpuCores}+ çekirdek`
    },
    {
      id: 'ram',
      label: 'Bellek (RAM)',
      status: ramTotalGb >= 15 ? 'PASS' : (ramTotalGb >= 7.5 ? 'WARN' : 'FAIL'),
      measured: `${ramTotalGb} GB`,
      required: `Min ${PC_REQUIREMENTS.minimum.ramGb} GB / Önerilen ${PC_REQUIREMENTS.recommended.ramGb} GB`
    },
    {
      id: 'disk',
      label: 'Boş Disk Alanı',
      status: diskFreeGb === null ? 'WARN' : (diskFreeGb >= 5 ? 'PASS' : 'FAIL'),
      measured: diskFreeGb === null ? 'Ölçülemedi' : `${diskFreeGb} GB boş`,
      required: `Min ${PC_REQUIREMENTS.minimum.diskFreeGb} GB boş alan`
    },
    {
      id: 'sleep',
      label: 'Windows Uyku Modu (7/24 Çalışma)',
      status: sleep.ok ? 'PASS' : 'WARN',
      measured: sleep.sleepAcMinutes === null ? 'Kontrol edilemedi' : (sleep.sleepAcMinutes === 0 ? 'KAPALI (Asla - 7/24 hazır)' : `${sleep.sleepAcMinutes} dk sonra uyuyor!`),
      required: 'Prizde Uyku Modu = KAPALI (0 dk)'
    },
    {
      id: 'binance',
      label: 'Binance Futures Bağlantısı & Saat',
      status: binanceReachable ? (clockDriftMs !== null && Math.abs(clockDriftMs) > 5000 ? 'WARN' : 'PASS') : 'FAIL',
      measured: binanceReachable
        ? `Bağlı (${binancePingMs} ms${clockDriftMs !== null ? `, saat farkı ${clockDriftMs} ms` : ''})`
        : `Ulaşılamadı (${binanceError || 'hata'})`,
      required: 'fapi.binance.com erişimi ve <1000 ms saat sapması'
    }
  ];

  const ready = checks.every(c => c.status !== 'FAIL');
  return {
    ok: true,
    ready,
    minimumSpec: PC_REQUIREMENTS.minimum,
    recommendedSpec: PC_REQUIREMENTS.recommended,
    measured: {
      arch: process.arch,
      platform: process.platform,
      osRelease: os.release(),
      is64Bit,
      cpuModel,
      cpuCores,
      ramTotalGb,
      diskFreeGb,
      nodeVersion: process.version,
      sleepAcMinutes: sleep.sleepAcMinutes,
      sleepWarning: !sleep.ok,
      binanceReachable,
      binancePingMs,
      clockDriftMs
    },
    checks
  };
}

function createLicenseGuard({
  root,
  dataDir = null,
  clock = () => Date.now(),
  fetchImpl = globalThis.fetch,
  hardwareParts = null,
  publicKeyOverride = null
} = {}) {
  const cfgDir = path.join(root, 'config');
  const effectiveDataDir = dataDir || path.join(root, 'data');
  const editionFile = path.join(cfgDir, 'client-edition.json');
  const licenseFile = path.join(cfgDir, 'client-license.json');
  const legalFile = path.join(cfgDir, 'legal-consent.json');
  const pubKeyFile = path.join(cfgDir, 'license-public-key.json');
  const fallbackPubKeyFile = path.join(__dirname, 'license-public-key.json');
  const clockStateFile = path.join(effectiveDataDir, 'license-clock-state.json');
  const remoteCacheFile = path.join(effectiveDataDir, 'license-remote-cache.json');

  const hwid = computeHardwareId({ rawParts: hardwareParts });
  let cachedClockState = null;
  let lastExchangeTimeMs = null;
  let clockRollbackDetected = false;
  let remoteRefreshTimer = null;

  function loadPublicKey() {
    if (publicKeyOverride) return publicKeyOverride;
    return readJsonSafe(pubKeyFile) || readJsonSafe(fallbackPubKeyFile);
  }

  function readEdition() {
    const raw = readJsonSafe(editionFile);
    const edition = String(raw?.edition || 'OWNER').trim().toUpperCase() === 'CLIENT' ? 'CLIENT' : 'OWNER';
    return {
      edition,
      enforcementRequired: edition === 'CLIENT',
      remoteControlUrl: typeof raw?.remoteControlUrl === 'string' ? raw.remoteControlUrl.trim() : ''
    };
  }

  function clockHmac(valMs) {
    return crypto.createHmac('sha256', `JEV-CLOCK-V1|${hwid}`).update(String(valMs), 'utf8').digest('hex');
  }

  function readClockWatermark() {
    if (cachedClockState) return cachedClockState;
    const disk = readJsonSafe(clockStateFile);
    if (disk && Number.isFinite(Number(disk.maxObservedUtcMs)) && typeof disk.sig === 'string') {
      const expected = clockHmac(Number(disk.maxObservedUtcMs));
      if (disk.sig === expected) {
        cachedClockState = { maxObservedUtcMs: Number(disk.maxObservedUtcMs), tampered: false };
        return cachedClockState;
      }
      cachedClockState = { maxObservedUtcMs: 0, tampered: true };
      return cachedClockState;
    }
    cachedClockState = { maxObservedUtcMs: 0, tampered: false };
    return cachedClockState;
  }

  function persistClockWatermark(ms) {
    const num = Math.floor(Number(ms));
    if (!Number.isFinite(num) || num <= 0) return;
    const prev = readClockWatermark();
    if (num <= prev.maxObservedUtcMs && !prev.tampered) return;
    const nextMs = Math.max(num, prev.maxObservedUtcMs || 0);
    cachedClockState = { maxObservedUtcMs: nextMs, tampered: false };
    try {
      writeJsonAtomic(clockStateFile, { maxObservedUtcMs: nextMs, sig: clockHmac(nextMs) });
    } catch {}
  }

  function observeExchangeTime(tsMs) {
    const ts = Number(tsMs);
    if (!Number.isFinite(ts) || ts < 1_700_000_000_000) return;
    lastExchangeTimeMs = lastExchangeTimeMs === null ? ts : Math.max(lastExchangeTimeMs, ts);
    const local = clock();
    if (Number.isFinite(local) && ts - local > CLOCK_ROLLBACK_TOLERANCE_MS) {
      clockRollbackDetected = true;
    } else if (Number.isFinite(local) && Math.abs(ts - local) <= CLOCK_ROLLBACK_TOLERANCE_MS) {
      clockRollbackDetected = false;
    }
    persistClockWatermark(ts);
  }

  function trustedNowMs() {
    const local = Number(clock());
    const wm = readClockWatermark();
    if (wm.maxObservedUtcMs > 0 && Number.isFinite(local) && wm.maxObservedUtcMs - local > CLOCK_ROLLBACK_TOLERANCE_MS) {
      clockRollbackDetected = true;
    }
    if (Number.isFinite(local) && local >= 1_700_000_000_000 && !clockRollbackDetected) {
      if (local > wm.maxObservedUtcMs + 60_000 && readEdition().enforcementRequired) {
        persistClockWatermark(local);
      }
    }
    return Math.max(
      Number.isFinite(local) ? local : 0,
      Number.isFinite(lastExchangeTimeMs) ? lastExchangeTimeMs : 0,
      wm.maxObservedUtcMs || 0
    );
  }

  function readLegalConsent() {
    const raw = readJsonSafe(legalFile);
    if (!raw || raw.accepted !== true || raw.version !== LEGAL_CONSENT_VERSION) {
      return { accepted: false, version: LEGAL_CONSENT_VERSION, acceptedAt: null, checks: null };
    }
    const c = raw.checks || {};
    const allChecked = c.notInvestmentAdvice === true && c.highLeverageLossRisk === true && c.apiWithdrawalsDisabled === true && c.fullUserResponsibility === true;
    return {
      accepted: allChecked,
      version: raw.version,
      acceptedAt: raw.acceptedAt || null,
      checks: c
    };
  }

  function acceptLegalConsent(body = {}) {
    const checks = {
      notInvestmentAdvice: body?.checks?.notInvestmentAdvice === true || body?.notInvestmentAdvice === true,
      highLeverageLossRisk: body?.checks?.highLeverageLossRisk === true || body?.highLeverageLossRisk === true,
      apiWithdrawalsDisabled: body?.checks?.apiWithdrawalsDisabled === true || body?.apiWithdrawalsDisabled === true,
      fullUserResponsibility: body?.checks?.fullUserResponsibility === true || body?.fullUserResponsibility === true
    };
    const confirmNorm = normalizeConfirmText(body?.confirmText);
    if (!checks.notInvestmentAdvice || !checks.highLeverageLossRisk || !checks.apiWithdrawalsDisabled || !checks.fullUserResponsibility) {
      return { ok: false, error: 'LEGAL_CHECKBOXES_REQUIRED', legal: readLegalConsent() };
    }
    if (confirmNorm !== 'OKUDUM KABUL EDIYORUM') {
      return { ok: false, error: 'LEGAL_CONFIRM_TEXT_REQUIRED', legal: readLegalConsent() };
    }
    const record = {
      version: LEGAL_CONSENT_VERSION,
      accepted: true,
      acceptedAt: new Date(trustedNowMs() || Date.now()).toISOString(),
      hwid,
      confirmText: confirmNorm,
      checks
    };
    writeJsonAtomic(legalFile, record);
    return { ok: true, legal: readLegalConsent() };
  }

  function readRemoteCache() {
    const raw = readJsonSafe(remoteCacheFile);
    if (!raw || !raw.payload) return null;
    const pubJwk = loadPublicKey();
    if (raw.manifest && pubJwk) {
      const check = verifyRevocationManifest(raw.manifest, { pubJwk, minIssuedAtMs: 0 });
      if (!check.valid) return null;
      return { ...raw, payload: check.payload };
    }
    return raw;
  }

  async function refreshRemoteManifest({ url = null } = {}) {
    const ed = readEdition();
    const saved = readJsonSafe(licenseFile);
    const targetUrl = String(url || saved?.remoteControlUrl || ed.remoteControlUrl || '').trim();
    if (!targetUrl || typeof fetchImpl !== 'function') return { ok: false, skipped: true, reason: 'NO_REMOTE_URL' };
    try {
      const r = await fetchImpl(targetUrl, { method: 'GET', signal: AbortSignal.timeout(7000) });
      if (!r.ok) return { ok: false, reason: `HTTP_${r.status}` };
      const manifest = await r.json();
      const prev = readJsonSafe(remoteCacheFile);
      const minIssuedAtMs = Number(prev?.payload?.issuedAtMs || 0);
      const pubJwk = loadPublicKey();
      const check = verifyRevocationManifest(manifest, { pubJwk, minIssuedAtMs });
      if (!check.valid) return { ok: false, reason: check.reason };
      writeJsonAtomic(remoteCacheFile, {
        fetchedAtMs: trustedNowMs() || Date.now(),
        url: targetUrl,
        manifest,
        payload: check.payload
      });
      return { ok: true, issuedAtMs: check.payload.issuedAtMs };
    } catch (e) {
      return { ok: false, reason: String(e?.message || e).slice(0, 120) };
    }
  }

  function evaluateLicense({ enforceClock = true } = {}) {
    const now = enforceClock ? trustedNowMs() : Date.now();
    const saved = readJsonSafe(licenseFile);
    if (!saved || typeof saved.token !== 'string' || !saved.token.trim()) {
      return { present: false, valid: false, reason: 'SPARTACUS_LICENSE_REQUIRED', hwid };
    }
    const pubJwk = loadPublicKey();
    // Verify signature + HWID first ignoring expiry so remote extension manifest can extend expiry if valid
    const sigCheck = verifySignedToken(saved.token, { pubJwk, expectedHwid: hwid, nowMs: NaN });
    if (!sigCheck.valid) {
      return {
        present: true,
        valid: false,
        reason: sigCheck.reason,
        hwid,
        customer: sigCheck.payload?.customer || null,
        plan: sigCheck.payload?.plan || null
      };
    }
    const p = sigCheck.payload;
    let effectiveExp = Number(p.exp);
    let suspended = false;
    let remoteNote = null;

    const remoteCache = readRemoteCache();
    if (remoteCache?.payload) {
      const rp = remoteCache.payload;
      const revHwids = Array.isArray(rp.revokedHwids) ? rp.revokedHwids.map(x => String(x).toUpperCase()) : [];
      const revLids = Array.isArray(rp.revokedLicenseIds) ? rp.revokedLicenseIds.map(x => String(x)) : [];
      if (revHwids.includes(hwid) || (p.lid && revLids.includes(String(p.lid)))) {
        suspended = true;
      }
      const ov = rp.overridesByHwid?.[hwid];
      if (ov && typeof ov === 'object') {
        if (ov.suspended === true) suspended = true;
        if (ov.suspended === false) suspended = false;
        if (Number.isFinite(Number(ov.exp)) && Number(ov.exp) > 0) effectiveExp = Number(ov.exp);
        if (ov.note) remoteNote = String(ov.note);
      }
    }

    if (suspended) {
      return {
        present: true,
        valid: false,
        revoked: true,
        reason: 'SPARTACUS_LICENSE_REVOKED',
        hwid,
        lid: p.lid || null,
        customer: p.customer || null,
        plan: p.plan || null,
        tier: p.tier || 'CLIENT',
        expiresAt: new Date(effectiveExp).toISOString(),
        expiresAtMs: effectiveExp,
        remainingDays: 0,
        remoteNote
      };
    }

    const tier = String(p.tier || 'CLIENT').toUpperCase();
    const expired = tier !== 'OWNER_UNLIMITED' && now >= effectiveExp;
    const remainingMs = Math.max(0, effectiveExp - now);
    const remainingDays = Math.ceil(remainingMs / 86_400_000);
    return {
      present: true,
      valid: !expired,
      expired,
      revoked: false,
      reason: expired ? 'SPARTACUS_LICENSE_EXPIRED' : null,
      hwid,
      lid: p.lid || null,
      customer: p.customer || null,
      plan: p.plan || null,
      tier,
      issuedAt: Number.isFinite(Number(p.iat)) ? new Date(Number(p.iat)).toISOString() : null,
      expiresAt: new Date(effectiveExp).toISOString(),
      expiresAtMs: effectiveExp,
      remainingMs,
      remainingDays,
      remoteControlUrl: saved.remoteControlUrl || p.remoteUrl || null,
      remoteCacheAgeMs: remoteCache?.fetchedAtMs ? Math.max(0, now - remoteCache.fetchedAtMs) : null,
      remoteStaleWarning: Boolean(saved.remoteControlUrl && remoteCache?.fetchedAtMs && now - remoteCache.fetchedAtMs > REMOTE_CACHE_GRACE_MS),
      remoteNote
    };
  }

  async function syncTimeFromBinanceIfPossible() {
    if (typeof fetchImpl !== 'function') return null;
    try {
      const r = await fetchImpl('https://fapi.binance.com/fapi/v1/time', { method: 'GET', signal: AbortSignal.timeout(4000) });
      if (!r.ok) return null;
      const j = await r.json();
      const st = Number(j?.serverTime);
      if (Number.isFinite(st)) {
        observeExchangeTime(st);
        return st;
      }
    } catch {}
    return null;
  }

  async function activateLicense({ licenseKey, remoteControlUrl = '' } = {}) {
    await syncTimeFromBinanceIfPossible();
    const token = String(licenseKey || '').trim();
    const pubJwk = loadPublicKey();
    const now = trustedNowMs();
    const check = verifySignedToken(token, { pubJwk, expectedHwid: hwid, nowMs: now });
    if (!check.valid) {
      return { ok: false, error: check.reason, status: status() };
    }
    const cleanRemoteUrl = String(remoteControlUrl || check.payload?.remoteUrl || '').trim();
    writeJsonAtomic(licenseFile, {
      token,
      activatedAt: new Date(now).toISOString(),
      remoteControlUrl: cleanRemoteUrl
    });
    if (cleanRemoteUrl) {
      await refreshRemoteManifest({ url: cleanRemoteUrl });
    }
    const ev = evaluateLicense();
    if (!ev.valid) {
      return { ok: false, error: ev.reason, status: status() };
    }
    return { ok: true, status: status() };
  }

  function canOpenNewTrades() {
    const ed = readEdition();
    if (!ed.enforcementRequired) {
      return { ok: true, edition: 'OWNER', reason: null };
    }
    const legal = readLegalConsent();
    if (!legal.accepted) {
      return { ok: false, edition: 'CLIENT', reason: 'SPARTACUS_LEGAL_CONSENT_REQUIRED' };
    }
    const wm = readClockWatermark();
    if (wm.tampered && lastExchangeTimeMs === null) {
      return { ok: false, edition: 'CLIENT', reason: 'SPARTACUS_LICENSE_CLOCK_SYNC_REQUIRED' };
    }
    const lic = evaluateLicense();
    if (!lic.valid) {
      return {
        ok: false,
        edition: 'CLIENT',
        reason: lic.reason || 'SPARTACUS_LICENSE_REQUIRED',
        expiresAt: lic.expiresAt || null
      };
    }
    return {
      ok: true,
      edition: 'CLIENT',
      reason: null,
      remainingDays: lic.remainingDays,
      expiresAt: lic.expiresAt
    };
  }

  function status() {
    const ed = readEdition();
    const legal = readLegalConsent();
    const lic = evaluateLicense();
    const gate = canOpenNewTrades();
    return {
      edition: ed.edition,
      enforcementRequired: ed.enforcementRequired,
      hwid,
      legal,
      license: lic,
      canOpenNewTrades: gate.ok,
      blockReason: gate.reason,
      clockRollbackDetected,
      trustedNowIso: new Date(trustedNowMs()).toISOString()
    };
  }

  function startBackgroundSync() {
    if (remoteRefreshTimer) return;
    if (readEdition().enforcementRequired) {
      syncTimeFromBinanceIfPossible().catch(() => {});
      refreshRemoteManifest().catch(() => {});
    }
    remoteRefreshTimer = setInterval(() => {
      if (!readEdition().enforcementRequired) return;
      syncTimeFromBinanceIfPossible().catch(() => {});
      refreshRemoteManifest().catch(() => {});
    }, REMOTE_REFRESH_INTERVAL_MS);
    if (typeof remoteRefreshTimer.unref === 'function') remoteRefreshTimer.unref();
  }

  function stopBackgroundSync() {
    if (remoteRefreshTimer) {
      clearInterval(remoteRefreshTimer);
      remoteRefreshTimer = null;
    }
  }

  return {
    hwid,
    readEdition,
    readLegalConsent,
    acceptLegalConsent,
    activateLicense,
    refreshRemoteManifest,
    observeExchangeTime,
    syncTimeFromBinanceIfPossible,
    trustedNowMs,
    canOpenNewTrades,
    status,
    startBackgroundSync,
    stopBackgroundSync,
    inspectSystemReadiness: opts => inspectSystemReadiness({ root, fetchImpl, ...opts })
  };
}

module.exports = {
  LEGAL_CONSENT_VERSION,
  LICENSE_TOKEN_PREFIX,
  PC_REQUIREMENTS,
  computeHardwareId,
  formatHwidFromParts,
  verifySignedToken,
  verifyRevocationManifest,
  inspectSystemReadiness,
  createLicenseGuard
};
