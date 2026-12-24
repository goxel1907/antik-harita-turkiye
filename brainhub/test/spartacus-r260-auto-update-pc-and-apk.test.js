'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  normalizeDownloadUrl,
  compareReleaseTag,
  compareDottedVersion,
  verifyUpdateManifest,
  inspectZipEntries,
  createClientUpdater
} = require('../client-updater');
const { mobileStatus } = require('../mobile-status');
const { createLicenseGuard } = require('../license-guard');

// Build a minimal valid uncompressed (STORE) ZIP buffer in pure Node for path-security unit tests
function buildStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content = '' } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(dataBuf.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, dataBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(dataBuf.length, 20);
    ch.writeUInt32LE(dataBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function signManifestWithRsa({ privateKey, pubJwk, fields }) {
  const payload = {
    v: 1,
    kid: pubJwk.kid,
    issuedAtMs: Date.now(),
    pcRelease: 'R2544.261',
    officeVersion: '2.5.211-R2544.261-JEV-Brain',
    pcSha256: 'A'.repeat(64),
    pcSizeBytes: 1024,
    pcUpdateUrl: 'https://example.com/update.zip',
    pcSetupExeUrl: '',
    apkVersion: '9.5.155',
    apkSha256: '',
    apkUrl: 'https://example.com/app.apk',
    driveFolderUrl: 'https://drive.google.com/drive/folders/abc123xyz000',
    notesTr: 'Test guncelleme',
    ...fields
  };
  const payloadB64Url = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64Url = crypto.sign('RSA-SHA256', Buffer.from(payloadB64Url, 'utf8'), privateKey).toString('base64url');
  return { ...payload, payloadB64Url, sigB64Url };
}

test('R2544.260 (1) URL normalizer, semver/release comparison, RSA signature & tamper defense', () => {
  assert.equal(
    normalizeDownloadUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view?usp=sharing'),
    'https://drive.google.com/uc?export=download&confirm=t&id=1AbCdEfGhIjKlMnOpQrStUvWx'
  );
  assert.equal(normalizeDownloadUrl('http://evil.example.com/bad.zip'), '');
  assert.equal(compareReleaseTag('R2544.261', 'R2544.260'), 1);
  assert.equal(compareReleaseTag('R2544.260', 'R2544.260'), 0);
  assert.equal(compareDottedVersion('9.5.151', '9.5.150'), 1);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-r260-test' };
  const validMf = signManifestWithRsa({ privateKey, pubJwk });
  const vOk = verifyUpdateManifest(validMf, pubJwk);
  assert.equal(vOk.ok, true);
  assert.equal(vOk.payload.pcRelease, 'R2544.261');

  const tamperedPayload = Buffer.from(JSON.stringify({ ...vOk.payload, pcUpdateUrl: 'https://evil.com/x.zip' })).toString('base64url');
  const vBad = verifyUpdateManifest({ ...validMf, payloadB64Url: tamperedPayload }, pubJwk);
  assert.equal(vBad.ok, false);
  assert.equal(vBad.reason, 'UPDATE_SIGNATURE_INVALID');
});

test('R2544.260 (2) ZIP entry audit blocks forbidden secret/config/traversal paths', () => {
  const safeZip = buildStoredZip([
    { name: 'server/server.js', content: '// ok' },
    { name: 'office-dashboard/office-server.js', content: '// ok' }
  ]);
  assert.equal(inspectZipEntries(safeZip).ok, true);

  const secretZip = buildStoredZip([
    { name: 'server/server.js', content: '// ok' },
    { name: 'office-dashboard/office-server.js', content: '// ok' },
    { name: 'config/binance-api-key.dpapi', content: 'hijack' }
  ]);
  const bad1 = inspectZipEntries(secretZip);
  assert.equal(bad1.ok, false);
  assert.equal(bad1.reason, 'UPDATE_ZIP_FORBIDDEN_PATH');

  const travZip = buildStoredZip([
    { name: 'server/server.js', content: '// ok' },
    { name: '../outside.cmd', content: 'bad' }
  ]);
  const bad2 = inspectZipEntries(travZip);
  assert.equal(bad2.ok, false);
  assert.equal(bad2.reason, 'UPDATE_ZIP_FORBIDDEN_PATH');
});

test('R2544.260 (3) ClientUpdater verifies SHA-256 + RSA, blocks open LIVE positions & preserves client keys', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jev-upd-test-'));
  try {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-upd-test' };
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'license-public-key.json'), JSON.stringify(pubJwk));
    fs.writeFileSync(path.join(tmpDir, 'config', 'client-edition.json'), JSON.stringify({ edition: 'CLIENT', installerVersion: 'R2544.260' }));
    fs.writeFileSync(path.join(tmpDir, 'config', 'binance-api-key.dpapi'), 'SECRET-STAY-INTACT');

    const bundle = buildStoredZip([
      { name: 'server/server.js', content: '// R2544.261' },
      { name: 'office-dashboard/office-server.js', content: '// R2544.261' },
      { name: 'manage.ps1', content: '# ok\n' }
    ]);
    const shaHex = crypto.createHash('sha256').update(bundle).digest('hex').toUpperCase();
    const signedMf = signManifestWithRsa({
      privateKey,
      pubJwk,
      fields: { pcRelease: 'R2544.261', pcSha256: shaHex, pcSizeBytes: bundle.length, apkVersion: '9.5.151' }
    });

    const guard = createLicenseGuard({ root: tmpDir, dataDir: path.join(tmpDir, 'data') });
    let safety = { liveArmed: true, openLivePositions: 1, spartacusLiveOpen: 1 };

    const updater = createClientUpdater({
      root: tmpDir,
      currentRelease: 'R2544.260',
      currentOfficeVersion: '2.5.210-R2544.260-JEV-Brain',
      currentApkVersion: '9.5.150',
      licenseGuard: guard,
      getSafetyState: () => safety,
      spawnDetached: false,
      fetchImpl: async url => {
        if (String(url).includes('update.zip')) return new Response(bundle, { status: 200 });
        return new Response(JSON.stringify(signedMf), { status: 200 });
      }
    });

    const chk = await updater.checkForUpdates();
    assert.equal(chk.ok, true);
    assert.equal(chk.pcUpdateAvailable, true);
    assert.equal(chk.apkUpdateAvailable, true);
    assert.equal(chk.safeToApply, false);
    assert.equal(chk.blockReason, 'ACIK_CANLI_POZISYON_VAR_BEKLEYIN');

    // Open LIVE position must fail-closed before applying update
    const blockedRes = await updater.downloadAndApply();
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.error, 'ACIK_CANLI_POZISYON_VAR_BEKLEYIN');

    // Tampered ZIP must fail SHA-256 check
    safety = { liveArmed: false, openLivePositions: 0, spartacusLiveOpen: 0 };
    const shaFail = await updater.stageVerifiedBundle({ manifest: signedMf, zipBuffer: Buffer.from('tampered-zip') });
    assert.equal(shaFail.ok, false);
    assert.equal(shaFail.error, 'UPDATE_SHA256_MISMATCH');

    // Safe 0-position apply succeeds
    const applyRes = await updater.downloadAndApply();
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.applying, true);
    assert.equal(applyRes.targetRelease, 'R2544.261');
    assert.equal(fs.existsSync(applyRes.stagedZip), true);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'config', 'binance-api-key.dpapi'), 'utf8'), 'SECRET-STAY-INTACT');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R2544.260 (4) mobileStatus projects appUpdate & jev-spartacus build outputs exist with valid signed manifest', () => {
  const m = mobileStatus({
    appUpdate: {
      pcRelease: 'R2544.260',
      latestPcRelease: 'R2544.260',
      pcUpdateAvailable: false,
      apkVersion: '9.5.150',
      latestApkVersion: '9.5.150',
      apkUpdateAvailable: false,
      apkDownloadUrl: 'https://github.com/goxel1907/antik-harita-turkiye/releases/latest',
      driveFolderUrl: '',
      notesTr: 'Ok'
    }
  });
  assert.equal(m.mobileFeatures, 'R2544.373');
  assert.equal(m.appUpdate.apkVersion, '9.5.150');
  assert.ok(Buffer.byteLength(JSON.stringify(m), 'utf8') < 48000, 'R240 48KB payload cap');

  const rootDir = path.join(__dirname, '..');
  const setupHtml = fs.readFileSync(path.join(rootDir, 'office-dashboard', 'public', 'setup.html'), 'utf8');
  assert.match(setupHtml, /Otomatik Güncelleme Merkezi/);
  assert.match(setupHtml, /btnCheckUpdates/);
  assert.match(setupHtml, /btnApplyPcUpdate/);
  assert.match(setupHtml, /btnUploadUpdateBundle/);

  const clientMod = fs.readFileSync(path.join(rootDir, 'client-updater.js'), 'utf8');
  assert.doesNotMatch(clientMod, /\r\n/, 'client-updater.js must keep LF');

  const updScript = fs.readFileSync(path.join(rootDir, 'jev-brain', 'JEV-CLIENT-UPDATE.ps1'), 'utf8');
  assert.doesNotMatch(updScript, /\r\n/, 'JEV-CLIENT-UPDATE.ps1 must keep LF');

  const suiteDir = path.basename(path.dirname(rootDir))==='source'
    ? path.resolve(rootDir,'../../dist-installer/jev-spartacus')
    : 'C:\\JEV-Brain\\dist-installer\\jev-spartacus';
  const setupExe = path.join(suiteDir, '1-Musteri-PC-Kurulum-EXE', 'JEV-Brain-Kurulum-R2544.373.exe');
  const updZip = path.join(suiteDir, '2-Otomatik-Guncelleme-Merkezi-PC-ve-APK', 'JEV-Brain-Guncelleme-R2544.373.zip');
  const manifestFile = path.join(suiteDir, '2-Otomatik-Guncelleme-Merkezi-PC-ve-APK', 'jev-update-manifest.json');
  const pubKeyFile = path.join(rootDir, 'license-public-key.json');

  assert.ok(fs.existsSync(setupExe), 'Setup EXE must exist: ' + setupExe);
  assert.ok(fs.existsSync(updZip), 'Update ZIP must exist: ' + updZip);
  assert.ok(fs.existsSync(manifestFile), 'Signed manifest must exist: ' + manifestFile);

  const mf = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const pub = JSON.parse(fs.readFileSync(pubKeyFile, 'utf8'));
  const verified = verifyUpdateManifest(mf, pub);
  assert.equal(verified.ok, true, 'Real built jev-update-manifest.json must verify against license-public-key.json');
  assert.equal(verified.payload.pcRelease, 'R2544.373');
  assert.equal(verified.payload.apkVersion, '9.5.155');

  const actualSha = crypto.createHash('sha256').update(fs.readFileSync(updZip)).digest('hex').toUpperCase();
  assert.equal(verified.payload.pcSha256, actualSha, 'Signed manifest SHA-256 must match JEV-Brain-Guncelleme-R2544.260.zip');
  assert.equal(inspectZipEntries(fs.readFileSync(updZip)).ok, true, 'Built update ZIP must pass path & secret safety inspection');
});
