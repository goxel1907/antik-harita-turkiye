'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/goxel1907/antik-harita-turkiye/futures15m-alarm-public-build/jev-update-manifest.json';
const DEFAULT_DRIVE_FOLDER_NAME = 'jev-spartacus';
const CURRENT_APK_BASELINE = '9.5.155';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_BUNDLE_BYTES = 25 * 1024 * 1024;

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

function buildPublicKeyObject(pubJwk) {
  if (!pubJwk || pubJwk.kty !== 'RSA' || !pubJwk.n || !pubJwk.e) {
    throw new Error('UPDATE_PUBLIC_KEY_INVALID');
  }
  return crypto.createPublicKey({
    key: { kty: 'RSA', n: String(pubJwk.n), e: String(pubJwk.e) },
    format: 'jwk'
  });
}

function normalizeDownloadUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return '';
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalTest = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (!isHttps && !isLocalTest) return '';
  if (parsed.hostname === 'drive.google.com' || parsed.hostname === 'docs.google.com') {
    const fileMatch = parsed.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
    const idParam = parsed.searchParams.get('id');
    const id = fileMatch ? fileMatch[1] : (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam) ? idParam : '');
    if (id && !parsed.pathname.includes('/folders/')) {
      return `https://drive.google.com/uc?export=download&confirm=t&id=${id}`;
    }
  }
  return parsed.toString();
}

function parseReleaseTuple(tag) {
  const raw = String(tag || '').trim().toUpperCase();
  const m = raw.match(/R(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [Number(m[1] || 0), Number(m[2] || 0), Number(m[3] || 0)];
}

function compareReleaseTag(a, b) {
  const ta = parseReleaseTuple(a);
  const tb = parseReleaseTuple(b);
  for (let i = 0; i < 3; i++) {
    if (ta[i] !== tb[i]) return ta[i] > tb[i] ? 1 : -1;
  }
  return 0;
}

function parseDottedVersion(ver) {
  const clean = String(ver || '').trim().replace(/-.*$/, '');
  if (!clean) return [];
  return clean.split('.').map(part => {
    const n = Number(part.replace(/[^0-9]/g, ''));
    return Number.isFinite(n) ? n : 0;
  });
}

function compareDottedVersion(a, b) {
  const va = parseDottedVersion(a);
  const vb = parseDottedVersion(b);
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const x = va[i] || 0;
    const y = vb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function verifyUpdateManifest(manifest, pubJwk) {
  if (!manifest || typeof manifest !== 'object' || Number(manifest.v) !== 1) {
    return { ok: false, reason: 'UPDATE_MANIFEST_FORMAT_INVALID' };
  }
  const payloadB64Url = String(manifest.payloadB64Url || '').trim();
  const sigB64Url = String(manifest.sigB64Url || '').trim();
  if (!payloadB64Url || !sigB64Url) {
    return { ok: false, reason: 'UPDATE_MANIFEST_SIGNATURE_MISSING' };
  }
  let pubKeyObj;
  try {
    pubKeyObj = buildPublicKeyObject(pubJwk);
  } catch {
    return { ok: false, reason: 'UPDATE_PUBLIC_KEY_MISSING' };
  }
  let sigOk = false;
  try {
    sigOk = crypto.verify(
      'RSA-SHA256',
      Buffer.from(payloadB64Url, 'utf8'),
      pubKeyObj,
      Buffer.from(sigB64Url, 'base64url')
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return { ok: false, reason: 'UPDATE_SIGNATURE_INVALID' };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64Url, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'UPDATE_PAYLOAD_INVALID' };
  }
  if (!payload || Number(payload.v) !== 1 || !payload.pcRelease || !payload.pcSha256) {
    return { ok: false, reason: 'UPDATE_PAYLOAD_INCOMPLETE' };
  }
  return { ok: true, reason: null, payload };
}

function listZipCentralDirectoryEntries(zipBuf) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf || []);
  if (buf.length < 22) return null;
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buf.length) return null;
  const entries = [];
  let pos = cdOffset;
  for (let idx = 0; idx < entryCount && pos + 46 <= cdOffset + cdSize; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) return null;
    entries.push(buf.slice(nameStart, nameEnd).toString('utf8'));
    pos = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function inspectZipEntries(zipBuf) {
  const entries = listZipCentralDirectoryEntries(zipBuf);
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, reason: 'UPDATE_ZIP_CORRUPT_OR_EMPTY', entries: [] };
  }
  let hasServerCore = false;
  let hasOfficeCore = false;
  for (const rawName of entries) {
    const norm = String(rawName || '').replace(/\\/g, '/').trim();
    if (!norm) continue;
    const lower = norm.toLowerCase();
    if (norm.startsWith('/') || norm.includes('..') || /^[A-Za-z]:/.test(norm)) {
      return { ok: false, reason: 'UPDATE_ZIP_FORBIDDEN_PATH', badEntry: norm, entries };
    }
    if (
      lower.startsWith('config/') ||
      lower.startsWith('data/') ||
      lower.startsWith('logs/') ||
      lower.endsWith('.dpapi') ||
      lower.endsWith('.jevvault') ||
      lower.endsWith('.sqlite') ||
      lower.endsWith('.sqlite3') ||
      path.posix.basename(lower) === 'office-key.txt'
    ) {
      return { ok: false, reason: 'UPDATE_ZIP_FORBIDDEN_PATH', badEntry: norm, entries };
    }
    if (lower === 'server/server.js') hasServerCore = true;
    if (lower === 'office-dashboard/office-server.js') hasOfficeCore = true;
  }
  if (!hasServerCore || !hasOfficeCore) {
    return { ok: false, reason: 'UPDATE_ZIP_MISSING_CORE_FILES', entries };
  }
  return { ok: true, reason: null, entries };
}

function createClientUpdater({
  root,
  currentRelease = 'R2544.279',
  currentOfficeVersion = '2.5.229-R2544.279-JEV-Brain',
  currentApkVersion = CURRENT_APK_BASELINE,
  licenseGuard = null,
  getSafetyState = null,
  fetchImpl = global.fetch,
  spawnDetached = true,
  log = () => {}
} = {}) {
  const cfgDir = path.join(root, 'config');
  const dataDir = path.join(root, 'data');
  const updatesDir = path.join(dataDir, 'updates');
  const channelPath = path.join(cfgDir, 'update-channel.json');
  const cachePath = path.join(dataDir, 'update-status-cache.json');
  const lastResultPath = path.join(dataDir, 'last-update-result.json');

  function resolvePubJwk() {
    const candidates = [
      path.join(cfgDir, 'license-public-key.json'),
      path.join(root, 'server', 'license-public-key.json'),
      path.join(__dirname, 'license-public-key.json')
    ];
    for (const p of candidates) {
      const j = readJsonSafe(p);
      if (j && j.kty === 'RSA' && j.n && j.e) return j;
    }
    return null;
  }

  function readChannel() {
    const saved = readJsonSafe(channelPath) || {};
    const manifestUrl = normalizeDownloadUrl(saved.manifestUrl) || DEFAULT_MANIFEST_URL;
    const driveFolderUrl = normalizeDownloadUrl(saved.driveFolderUrl) || '';
    return {
      manifestUrl,
      driveFolderUrl,
      driveFolderName: DEFAULT_DRIVE_FOLDER_NAME,
      autoCheckEnabled: saved.autoCheckEnabled !== false
    };
  }

  function saveChannel(patch = {}) {
    const cur = readChannel();
    const nextManifestRaw = patch.manifestUrl !== undefined ? String(patch.manifestUrl || '').trim() : cur.manifestUrl;
    const nextDriveRaw = patch.driveFolderUrl !== undefined ? String(patch.driveFolderUrl || '').trim() : cur.driveFolderUrl;
    const nextManifest = nextManifestRaw ? normalizeDownloadUrl(nextManifestRaw) : DEFAULT_MANIFEST_URL;
    if (nextManifestRaw && !nextManifest) {
      return { ok: false, error: 'UPDATE_MANIFEST_URL_INVALID' };
    }
    const nextDrive = nextDriveRaw ? normalizeDownloadUrl(nextDriveRaw) : '';
    if (nextDriveRaw && !nextDrive) {
      return { ok: false, error: 'UPDATE_DRIVE_URL_INVALID' };
    }
    const next = {
      manifestUrl: nextManifest,
      driveFolderUrl: nextDrive,
      driveFolderName: DEFAULT_DRIVE_FOLDER_NAME,
      autoCheckEnabled: patch.autoCheckEnabled !== undefined ? patch.autoCheckEnabled === true : cur.autoCheckEnabled,
      updatedAt: new Date().toISOString()
    };
    writeJsonAtomic(channelPath, next);
    return { ok: true, channel: next, status: status() };
  }

  function resolveSafety() {
    const s = typeof getSafetyState === 'function' ? (getSafetyState() || {}) : {};
    const liveArmed = s.liveArmed === true;
    const openLivePositions = Math.max(0, Number(s.openLivePositions || 0));
    const spartacusLiveOpen = Math.max(0, Number(s.spartacusLiveOpen || 0));
    const blocked = (liveArmed && openLivePositions > 0) || spartacusLiveOpen > 0;
    return {
      safeToApply: !blocked,
      blockReason: blocked ? 'ACIK_CANLI_POZISYON_VAR_BEKLEYIN' : null,
      liveArmed,
      openLivePositions,
      spartacusLiveOpen
    };
  }

  function readCached() {
    return readJsonSafe(cachePath) || null;
  }

  function status() {
    const lic = licenseGuard?.status ? licenseGuard.status() : { edition: 'OWNER' };
    const edition = lic.edition || 'OWNER';
    const channel = readChannel();
    const cached = readCached();
    const latest = cached?.payload || null;
    const pcUpdateAvailable = Boolean(latest?.pcRelease && compareReleaseTag(latest.pcRelease, currentRelease) > 0);
    const apkUpdateAvailable = Boolean(latest?.apkVersion && compareDottedVersion(latest.apkVersion, currentApkVersion) > 0);
    const safety = resolveSafety();
    const lastResult = readJsonSafe(lastResultPath);
    return {
      ok: true,
      edition,
      currentPcRelease: currentRelease,
      currentOfficeVersion,
      currentApkVersion,
      channel,
      latest: latest
        ? {
            pcRelease: latest.pcRelease,
            officeVersion: latest.officeVersion || null,
            pcSha256: latest.pcSha256,
            pcSizeBytes: Number(latest.pcSizeBytes || 0),
            pcUpdateUrl: latest.pcUpdateUrl || null,
            pcSetupExeUrl: latest.pcSetupExeUrl || null,
            apkVersion: latest.apkVersion || null,
            apkSha256: latest.apkSha256 || null,
            apkUrl: latest.apkUrl || null,
            driveFolderUrl: latest.driveFolderUrl || channel.driveFolderUrl || null,
            notesTr: latest.notesTr || '',
            issuedAtMs: Number(latest.issuedAtMs || 0),
            verifiedSignature: true
          }
        : null,
      pcUpdateAvailable,
      apkUpdateAvailable,
      pcUpdateUrl: latest?.pcUpdateUrl || null,
      apkDownloadUrl: latest?.apkUrl || null,
      driveFolderUrl: latest?.driveFolderUrl || channel.driveFolderUrl || null,
      safeToApply: safety.safeToApply,
      blockReason: safety.blockReason,
      lastCheckedAt: cached?.checkedAt || null,
      lastError: cached?.lastError || null,
      lastAppliedResult: lastResult
    };
  }

  function compactAppUpdate() {
    const st = status();
    return {
      pcRelease: st.currentPcRelease,
      latestPcRelease: st.latest?.pcRelease || st.currentPcRelease,
      pcUpdateAvailable: st.pcUpdateAvailable,
      apkVersion: st.currentApkVersion,
      latestApkVersion: st.latest?.apkVersion || st.currentApkVersion,
      apkUpdateAvailable: st.apkUpdateAvailable,
      apkDownloadUrl: st.apkDownloadUrl,
      driveFolderUrl: st.driveFolderUrl,
      notesTr: st.latest?.notesTr || ''
    };
  }

  async function checkForUpdates({ manifestOverride = null } = {}) {
    const channel = readChannel();
    let manifest = manifestOverride;
    if (!manifest) {
      if (typeof fetchImpl !== 'function') {
        return { ok: false, error: 'FETCH_UNAVAILABLE', status: status() };
      }
      const targetUrl = normalizeDownloadUrl(channel.manifestUrl);
      if (!targetUrl) {
        return { ok: false, error: 'UPDATE_MANIFEST_URL_INVALID', status: status() };
      }
      try {
        const res = await fetchImpl(targetUrl, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) {
          const prev = readCached() || {};
          writeJsonAtomic(cachePath, { ...prev, checkedAt: new Date().toISOString(), lastError: `HTTP_${res.status}` });
          return { ok: false, error: `UPDATE_MANIFEST_HTTP_${res.status}`, status: status() };
        }
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
          return { ok: false, error: 'UPDATE_MANIFEST_TOO_LARGE', status: status() };
        }
        manifest = JSON.parse(text);
      } catch (e) {
        const errCode = String(e?.message || e || 'FETCH_ERROR').slice(0, 120);
        const prev = readCached() || {};
        writeJsonAtomic(cachePath, { ...prev, checkedAt: new Date().toISOString(), lastError: errCode });
        return { ok: false, error: 'UPDATE_MANIFEST_FETCH_FAILED', detail: errCode, status: status() };
      }
    }
    const verified = verifyUpdateManifest(manifest, resolvePubJwk());
    if (!verified.ok) {
      const prev = readCached() || {};
      writeJsonAtomic(cachePath, { ...prev, checkedAt: new Date().toISOString(), lastError: verified.reason });
      return { ok: false, error: verified.reason, status: status() };
    }
    writeJsonAtomic(cachePath, {
      checkedAt: new Date().toISOString(),
      lastError: null,
      payload: verified.payload,
      rawManifest: manifest
    });
    return { ok: true, ...status() };
  }

  function findUpdateScriptPath() {
    const candidates = [
      path.join(path.dirname(root), 'JEV-CLIENT-UPDATE.ps1'),
      path.join(root, 'JEV-CLIENT-UPDATE.ps1'),
      path.join(__dirname, 'jev-brain', 'JEV-CLIENT-UPDATE.ps1')
    ];
    return candidates.find(p => fs.existsSync(p)) || candidates[0];
  }

  async function stageVerifiedBundle({ manifest, zipBuffer, allowOwnerApply = false } = {}) {
    const verified = verifyUpdateManifest(manifest, resolvePubJwk());
    if (!verified.ok) {
      return { ok: false, error: verified.reason };
    }
    const payload = verified.payload;
    const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer || []);
    if (!buf.length || buf.length > MAX_BUNDLE_BYTES) {
      return { ok: false, error: 'UPDATE_BUNDLE_SIZE_INVALID' };
    }
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    const expectedSha = String(payload.pcSha256 || '').trim().toUpperCase();
    if (!expectedSha || actualSha !== expectedSha) {
      return { ok: false, error: 'UPDATE_SHA256_MISMATCH', actualSha, expectedSha };
    }
    const zipAudit = inspectZipEntries(buf);
    if (!zipAudit.ok) {
      return { ok: false, error: zipAudit.reason, badEntry: zipAudit.badEntry || null };
    }
    const safety = resolveSafety();
    if (!safety.safeToApply) {
      return { ok: false, error: safety.blockReason, safety };
    }

    fs.mkdirSync(updatesDir, { recursive: true });
    const safeTag = String(payload.pcRelease || 'R0').replace(/[^A-Za-z0-9._-]/g, '_');
    const stagedZip = path.join(updatesDir, `JEV-Brain-Guncelleme-${safeTag}.zip`);
    const stagedManifest = path.join(updatesDir, `JEV-Brain-Guncelleme-${safeTag}.manifest.json`);
    fs.writeFileSync(stagedZip, buf);
    writeJsonAtomic(stagedManifest, manifest);
    writeJsonAtomic(cachePath, {
      checkedAt: new Date().toISOString(),
      lastError: null,
      payload,
      rawManifest: manifest
    });

    const edition = licenseGuard?.status ? licenseGuard.status().edition : 'OWNER';
    if (edition !== 'CLIENT' && !allowOwnerApply) {
      return {
        ok: true,
        stagedOnly: true,
        targetRelease: payload.pcRelease,
        stagedZip,
        message: 'OWNER surumunde paket dogrulandi; guncelleme JEV-DEPLOY.cmd ile uygulanir.'
      };
    }

    const scriptPath = findUpdateScriptPath();
    if (spawnDetached && process.platform === 'win32' && fs.existsSync(scriptPath)) {
      try {
        const child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            scriptPath,
            '-RuntimeRoot',
            root,
            '-ZipPath',
            stagedZip,
            '-TargetRelease',
            payload.pcRelease
          ],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        child.unref();
      } catch (e) {
        log(`CLIENT_UPDATE_SPAWN_ERROR ${String(e?.message || e).slice(0, 140)}`);
        return { ok: false, error: 'UPDATE_WORKER_SPAWN_FAILED' };
      }
    }

    log(`CLIENT_UPDATE_TRIGGERED release=${payload.pcRelease} entries=${zipAudit.entries.length}`);
    return {
      ok: true,
      applying: true,
      targetRelease: payload.pcRelease,
      stagedZip,
      entryCount: zipAudit.entries.length
    };
  }

  async function downloadAndApply({ allowOwnerApply = false } = {}) {
    const chk = await checkForUpdates();
    if (!chk.ok) return chk;
    const cached = readCached();
    const rawManifest = cached?.rawManifest;
    const payload = cached?.payload;
    if (!rawManifest || !payload?.pcUpdateUrl) {
      return { ok: false, error: 'UPDATE_URL_MISSING_IN_MANIFEST' };
    }
    const dlUrl = normalizeDownloadUrl(payload.pcUpdateUrl);
    if (!dlUrl) {
      return { ok: false, error: 'UPDATE_DOWNLOAD_URL_INVALID' };
    }
    try {
      const res = await fetchImpl(dlUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(45000)
      });
      if (!res.ok) {
        return { ok: false, error: `UPDATE_DOWNLOAD_HTTP_${res.status}` };
      }
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      return await stageVerifiedBundle({ manifest: rawManifest, zipBuffer: buf, allowOwnerApply });
    } catch (e) {
      return { ok: false, error: 'UPDATE_DOWNLOAD_FAILED', detail: String(e?.message || e).slice(0, 140) };
    }
  }

  return {
    DEFAULT_MANIFEST_URL,
    status,
    compactAppUpdate,
    readChannel,
    saveChannel,
    checkForUpdates,
    stageVerifiedBundle,
    downloadAndApply
  };
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  CURRENT_APK_BASELINE,
  normalizeDownloadUrl,
  compareReleaseTag,
  compareDottedVersion,
  verifyUpdateManifest,
  listZipCentralDirectoryEntries,
  inspectZipEntries,
  createClientUpdater
};
