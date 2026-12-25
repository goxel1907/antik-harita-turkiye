param(
    [string]$SourceRoot = 'C:\JEV-Brain\source',
    [string]$OutRoot = 'C:\JEV-Brain\dist-installer',
    [string]$ReleaseTag = 'R2544.384',
    [string]$OfficeVersion = '2.5.324-R2544.384-JEV-Brain',
    [string]$ApkVersion = '9.5.157',
    [string]$ApkSourceRoot = 'C:\JEV-Brain\apk-source'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$bh = Join-Path $SourceRoot 'brainhub'
# R2544.379: etiket ile kaynak kod ayni surum degilse paket uretilmez (25.12: 379 etiketli paketin icinden 377 cikti)
if (-not (Select-String -LiteralPath (Join-Path $bh 'fibo-hacim.js') -SimpleMatch "'$ReleaseTag-" -Quiet)) { throw "Kaynak kod $ReleaseTag degil: $bh" }
$instDir = Join-Path $bh 'installer'
$gdRoot = Join-Path $OutRoot 'jev-spartacus'
$clientOutDir = Join-Path $gdRoot '1-Musteri-PC-Kurulum-EXE'
$updateOutDir = Join-Path $gdRoot '2-Otomatik-Guncelleme-Merkezi-PC-ve-APK'
$adminOutDir = Join-Path $gdRoot '3-SADECE-BENIM-GIZLI-ADMIN-KASA-PAYLASMAYIN'
$legacyAdminVault = Join-Path $OutRoot 'GoogleDrive-Hazir-Paket\2-SADECE-BENIM-ADMIN-KONTROL-GIZLI\JEV-Admin-Kasa.jevvault'
$legacyAdminPub = Join-Path $OutRoot 'GoogleDrive-Hazir-Paket\2-SADECE-BENIM-ADMIN-KONTROL-GIZLI\license-public-key.json'
$staging = Join-Path $OutRoot '_s'
$zipStaging = Join-Path $OutRoot '_zip'

New-Item -ItemType Directory -Force -Path $clientOutDir, $updateOutDir, $adminOutDir | Out-Null

# Migrate existing RSA vault from earlier GoogleDrive-Hazir-Paket so owner keys remain 100% identical
$vaultFile = Join-Path $adminOutDir 'JEV-Admin-Kasa.jevvault'
$adminPubFile = Join-Path $adminOutDir 'license-public-key.json'
if (-not (Test-Path -LiteralPath $vaultFile) -and (Test-Path -LiteralPath $legacyAdminVault)) {
    Copy-Item -LiteralPath $legacyAdminVault -Destination $vaultFile -Force
    if (Test-Path -LiteralPath $legacyAdminPub) { Copy-Item -LiteralPath $legacyAdminPub -Destination $adminPubFile -Force }
}

# 1) Compile JEV-Lisans-Yonetici.exe (standalone .NET WinForms Admin Vault & License Controller)
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw "csc.exe bulunamadi: $csc" }
$adminExe = Join-Path $adminOutDir 'JEV-Lisans-Yonetici.exe'
$csFile = Join-Path $instDir 'JEV-Lisans-Yonetici.cs'
& $csc /nologo /optimize+ /target:winexe /out:$adminExe /r:System.Management.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll $csFile
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $adminExe)) {
    throw "JEV-Lisans-Yonetici.exe derlenemedi (exit $LASTEXITCODE)"
}
Write-Host "ADMIN_EXE_OK $adminExe"

# Self-test admin vault cryptography in isolated temp directory (Start-Process -Wait for winexe)
$selfTestDir = Join-Path $env:TEMP ('jev-admin-selftest-' + [guid]::NewGuid().ToString('N'))
try {
    $pSelf = Start-Process -FilePath $adminExe -ArgumentList @('--self-test', $selfTestDir) -Wait -PassThru -WindowStyle Hidden
    if ($pSelf.ExitCode -ne 0) { throw "JEV-Lisans-Yonetici.exe --self-test basarisiz (exit $($pSelf.ExitCode))" }
    Write-Host "ADMIN_EXE_SELFTEST_OK"
} finally {
    Remove-Item -LiteralPath $selfTestDir -Recurse -Force -ErrorAction SilentlyContinue
}

# 2) Preserve existing JEV-Admin-Kasa.jevvault if already initialized; otherwise bootstrap clean setup-pending vault
$srcPubFile = Join-Path $bh 'license-public-key.json'
if (-not (Test-Path -LiteralPath $vaultFile)) {
    $pBoot = Start-Process -FilePath $adminExe -ArgumentList @('--bootstrap-vault', $vaultFile, $adminPubFile) -Wait -PassThru -WindowStyle Hidden
    if ($pBoot.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $vaultFile)) { throw "Admin vault bootstrap basarisiz (exit $($pBoot.ExitCode))." }
    Write-Host "ADMIN_VAULT_CREATED $vaultFile"
} else {
    Write-Host "ADMIN_VAULT_PRESERVED $vaultFile"
}
if (Test-Path -LiteralPath $adminPubFile) {
    $pubRaw = (Get-Content -LiteralPath $adminPubFile -Raw -Encoding UTF8).Trim()
    [IO.File]::WriteAllText($srcPubFile, $pubRaw + "`n", [Text.UTF8Encoding]::new($false))
}
if (-not (Test-Path -LiteralPath $srcPubFile)) { throw "license-public-key.json bulunamadi: $srcPubFile" }

# Write Admin guide next to JEV-Lisans-Yonetici.exe
$adminGuide = @'
JEV-BRAIN YONETICI LISANS MERKEZI - GOOGLE DRIVE VE EV PC KULLANIM KILAVUZU
==========================================================================

1. GUVENLIK KURALI:
   Bu klasoru ("2-SADECE-BENIM-ADMIN-KONTROL-GIZLI") SADECE KENDI ozel Google Drive
   hesabiniza yukleyin ve ASLA musteriyle paylasmayin! Musteriye yalnizca
   "1-MUSTERIYE-GONDERILECEK-KURULUM" klasorundeki .exe ve HTML rehberi gonderilir.

2. EV PC'NIZI VEYA ISTEDIGINIZ PC'YI YETKILI KONTROL MERKEZI YAPMAK:
   a) Google Drive'daki bu klasoru evdeki bilgisayariniza indirin (veya Google Drive
      masaüstü esitlemesinden acin).
   b) "JEV-Lisans-Yonetici.exe" programini calistirin.
   c) Ilk acilista kendi belirleyeceginiz guclu "Yonetici Ana Sifresi"ni yazin ve
      "Bu bilgisayari Yetkili Kontrol Merkezi olarak kaydet" kutusunu isaretleyin.
   d) Isyerindeki PC'nin yetkisini kaldirmak isterseniz program icindeki
      "3. Yetkili Kontrol Bilgisayarlari" sekmesinden "Sadece Bu PC Yetkili Kalsin"
      dugmesine basin. Boylece yalnizca ev PC'niz + ana sifreniz yetkili kalir.

3. MUSTERIYE 1 AYLIK / SURELI UYELIK VERMEK:
   - Musteri kurulumdan sonra Sihirbazdaki Cihaz Kodunu (JEV-XXXX-XXXX-XXXX) size atar.
   - Programdan "1. Lisans Anahtari Uret" sekmesine girip musteri adini, Cihaz Kodunu
     ve gun sayisini (orn. 30 Gun) secip "Imzali Lisans Anahtari Uret & Kopyala"ya basin.
   - Olusan JEV1.... anahtarini musteriye gonderin. Musterinin bilgisayari baska PC'ye
     kopyalasa da calismaz, Windows saatini geri alsa da Binance saatinden yakalanir.
   - Uzaktan iptal / sure uzatma icin "2. Musteri Listesi -> uzaktan-kontrol.json Disa Aktar"
     dosyasini herkesin okuyabilecegi sabit bir URL'ye (GitHub Gist / Google Drive linki)
     koyup lisans uretirken "Uzaktan Kontrol URL" alanina o linki verebilirsiniz.
'@
[IO.File]::WriteAllText((Join-Path $adminOutDir 'BENI-OKU-GOOGLE-DRIVE-VE-EV-PC-KILAVUZU.txt'), ($adminGuide -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($true))

# 3) Prepare clean client staging directory (ZERO secrets, ZERO .dpapi, ZERO personal runtime logs/db)
if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
$rt = Join-Path $staging 'runtime'
$rtSrv = Join-Path $rt 'server'
$rtCfg = Join-Path $rt 'config'
$rtData = Join-Path $rt 'data'
$rtLogs = Join-Path $rt 'logs'
$rtDocs = Join-Path $rt 'docs'
$rtOffice = Join-Path $rt 'office-dashboard'
$rtBackups = Join-Path $staging 'BrainHubBackups'
$depsNode = Join-Path $staging 'deps\portable-node'
New-Item -ItemType Directory -Force -Path $rtSrv, $rtCfg, $rtData, $rtLogs, $rtDocs, $rtOffice, $rtBackups, $depsNode | Out-Null

# Extract exact $files list from manage.ps1 so server dependencies stay 100% in sync
$manageRaw = Get-Content -LiteralPath (Join-Path $bh 'manage.ps1') -Raw
$mFiles = [regex]::Match($manageRaw, '\$files\s*=\s*@\(([^)]*)\)')
if (-not $mFiles.Success) { throw 'manage.ps1 $files listesi okunamadi.' }
$serverFiles = @([regex]::Matches($mFiles.Groups[1].Value, "'([^']+\.js)'") | ForEach-Object { $_.Groups[1].Value })
foreach ($f in $serverFiles) {
    $src = Join-Path $bh $f
    if (-not (Test-Path -LiteralPath $src)) { throw "Eksik sunucu modulu: $src" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $rtSrv $f) -Force
}
Copy-Item -LiteralPath $srcPubFile -Destination (Join-Path $rtSrv 'license-public-key.json') -Force
Copy-Item -LiteralPath $srcPubFile -Destination (Join-Path $rtCfg 'license-public-key.json') -Force

# Docs & clean knowledge (if available in source/docs, optional)
Copy-Item -LiteralPath (Join-Path $bh 'docs\JEV-PRO-TRADER-CORTEX-R2534.md') -Destination (Join-Path $rtDocs 'JEV-PRO-TRADER-CORTEX-R2534.md') -Force
Copy-Item -LiteralPath (Join-Path $bh 'docs\JEV-OPEN-SOURCE-REFERENCE-R2536.md') -Destination (Join-Path $rtDocs 'JEV-OPEN-SOURCE-REFERENCE-R2536.md') -Force

# Clean Office dashboard (no logs, no office.pid, no office-key.txt)
Copy-Item -Path (Join-Path $bh 'office-dashboard\*.js') -Destination $rtOffice -Force
Copy-Item -Path (Join-Path $bh 'office-dashboard\*.ps1') -Destination $rtOffice -Force
New-Item -ItemType Directory -Force -Path (Join-Path $rtOffice 'public') | Out-Null
Copy-Item -Path (Join-Path $bh 'office-dashboard\public\*') -Destination (Join-Path $rtOffice 'public') -Recurse -Force
foreach ($ex in @('demo-snapshot.json', 'demo-sim-v109.json')) {
    $pEx = Join-Path $bh ('office-dashboard\' + $ex)
    if (Test-Path -LiteralPath $pEx) { Copy-Item -LiteralPath $pEx -Destination (Join-Path $rtOffice $ex) -Force }
}

# Clean base configs from *.example.json
foreach ($cfgPair in @(@('models.example.json','models.json'), @('committee.example.json','committee.json'), @('claude-v109.example.json','claude-v109.json'), @('claude-v111.example.json','claude-v111.json'))) {
    Copy-Item -LiteralPath (Join-Path $bh $cfgPair[0]) -Destination (Join-Path $rtCfg $cfgPair[1]) -Force
}
[IO.File]::WriteAllText((Join-Path $rtCfg 'client-edition.json'), (@{ edition = 'CLIENT'; installerVersion = $ReleaseTag; builtAtUtc = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Depth 4) + "`n", [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $rtCfg 'trading-mode.json'), (@{ mode = 'TEST'; liveAutoRun = $false } | ConvertTo-Json -Depth 4) + "`n", [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $rtCfg 'spartacus.json'), (@{ enabled = $true; test = $true; live = $false; longEnabled = $true; shortEnabled = $true; jevEnabled = $true; commanderScan = $true; top3IgnitionEnabled = $false; committeeEnabled = $true; marginQuote = 10; leverage = 10; maxPositions = 2; entryMode = 'SMART_LIMIT'; minStopPct = 0.012 } | ConvertTo-Json -Depth 4) + "`n", [Text.UTF8Encoding]::new($false))
# R2544.375 (kullanici 24.12): baska bilgisayar kullanicinin Fibo ayariyla baslar; CANLI kapali gelir
[IO.File]::WriteAllText((Join-Path $rtCfg 'fibo-hacim.json'), ([ordered]@{ test = $true; live = $false; tek = $true; long = $false; marginQuote = 50; leverage = 10; maxPositions = 2; zararSiniriUsd = 50; liveAt = $null } | ConvertTo-Json -Depth 4) + "`n", [Text.UTF8Encoding]::new($false))

# Runtime root manage.ps1 + portable launchers (%~dp0 so install drive is flexible)
Copy-Item -LiteralPath (Join-Path $bh 'manage.ps1') -Destination (Join-Path $rt 'manage.ps1') -Force
Copy-Item -LiteralPath (Join-Path $bh 'jev-brain\JEV-OTOMATIK-BASLAT.ps1') -Destination (Join-Path $staging 'JEV-OTOMATIK-BASLAT.ps1') -Force
Copy-Item -LiteralPath (Join-Path $bh 'jev-brain\JEV-CLIENT-UPDATE.ps1') -Destination (Join-Path $staging 'JEV-CLIENT-UPDATE.ps1') -Force
Copy-Item -LiteralPath $instDir\MUSTERI-KURULUM-VE-PC-GEREKSINIMLERI.html -Destination (Join-Path $staging 'KURULUM-REHBERI.html') -Force
Copy-Item -LiteralPath $instDir\MUSTERI-KURULUM-VE-PC-GEREKSINIMLERI.html -Destination (Join-Path $clientOutDir 'JEV-Brain-PC-Gereksinimleri-ve-Kurulum-Rehberi.html') -Force

$cmdOffice = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\office-dashboard\START-OFFICE.ps1`" -BrainRoot `"%~dp0runtime`" -BackupRoot `"%~dp0BrainHubBackups`"`r`n"
$cmdWizard = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\manage.ps1`" -Action Start -Root `"%~dp0runtime`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\office-dashboard\START-OFFICE.ps1`" -BrainRoot `"%~dp0runtime`" -BackupRoot `"%~dp0BrainHubBackups`" -NoBrowser`r`nstart `"`" `"http://127.0.0.1:8790/kurulum`"`r`n"
$cmdStart  = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\manage.ps1`" -Action Start -Root `"%~dp0runtime`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\office-dashboard\START-OFFICE.ps1`" -BrainRoot `"%~dp0runtime`" -BackupRoot `"%~dp0BrainHubBackups`"`r`npause`r`n"
$cmdDisarm = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\manage.ps1`" -Action LiveDisarm -Root `"%~dp0runtime`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0runtime\manage.ps1`" -Action LiveStatus -Root `"%~dp0runtime`"`r`ntimeout /t 8`r`n"
[IO.File]::WriteAllText((Join-Path $staging 'JEV-OFFICE.cmd'), $cmdOffice, [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $staging 'JEV-KURULUM-SIHIRBAZI.cmd'), $cmdWizard, [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $staging 'JEV-BASLAT.cmd'), $cmdStart, [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $staging 'LIVE-KAPAT.cmd'), $cmdDisarm, [Text.Encoding]::ASCII)

# 4) Bundle Portable Node.js 22+ + 9Router (excluding @openai, @opencode, openclaw, @railway)
$pnSrc = 'C:\Users\adm\AppData\Local\OpenClaw\deps\portable-node'
if (-not (Test-Path -LiteralPath (Join-Path $pnSrc 'node.exe'))) { throw "Portable node.exe bulunamadi: $pnSrc" }
Copy-Item -LiteralPath (Join-Path $pnSrc 'node.exe') -Destination (Join-Path $depsNode 'node.exe') -Force
foreach ($item in @('npm', 'npm.cmd', 'npm.ps1', '9router', '9router.cmd', '9router.ps1', 'LICENSE')) {
    $sp = Join-Path $pnSrc $item
    if (Test-Path -LiteralPath $sp) { Copy-Item -LiteralPath $sp -Destination (Join-Path $depsNode $item) -Force }
}
$dstNm = Join-Path $depsNode 'node_modules'
New-Item -ItemType Directory -Force -Path $dstNm | Out-Null
foreach ($pkg in @('9router', 'npm', 'better-sqlite3', 'sql.js', 'corepack')) {
    $pkgSrc = Join-Path $pnSrc ('node_modules\' + $pkg)
    if (Test-Path -LiteralPath $pkgSrc) {
        Copy-Item -LiteralPath $pkgSrc -Destination (Join-Path $dstNm $pkg) -Recurse -Force
    }
}
# Purge any upstream build-home or overly-long route-cache artifacts inside 9router package so zero sqlite/auth/MAX_PATH issues exist
Get-ChildItem -LiteralPath $dstNm -Recurse -Force -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -in '.build-home', '.9router', 'route-cache' } | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
}

# 5) STRICT ZERO-SECRET AUDIT before compiling .exe
$forbidden = @(Get-ChildItem -LiteralPath $staging -Recurse -Force -File | Where-Object {
    $_.Extension -in '.dpapi', '.jevvault', '.sqlite', '.sqlite3', '.jsonl' -or
    $_.Name -in 'office-key.txt', 'binance-api-key.dpapi', 'binance-api-secret.dpapi', 'openrouter-api-key.dpapi', 'router-key.dpapi', 'client-token.dpapi' -or
    $_.FullName -match '\\\.git\\'
})
if ($forbidden.Count -gt 0) {
    throw ('GUVENLIK IHLALI: client staging icinde gizli/kisisel dosya tespit edildi: ' + (($forbidden | Select-Object -First 5 | ForEach-Object { $_.FullName }) -join ', '))
}
Write-Host 'ZERO_SECRET_AUDIT_OK'

# 6) Stage UTF-8 BOM texts for Inno Setup Turkish dialog rendering & compile setup.exe
$licTxt = Get-Content -LiteralPath (Join-Path $instDir 'YASAL-UYARI-VE-SOZLESME.txt') -Raw -Encoding UTF8
$sysTxt = Get-Content -LiteralPath (Join-Path $instDir 'PC-SISTEM-GEREKSINIMLERI.txt') -Raw -Encoding UTF8
[IO.File]::WriteAllText((Join-Path $instDir 'stage-license-bom.txt'), ($licTxt -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($true))
[IO.File]::WriteAllText((Join-Path $instDir 'stage-sysreq-bom.txt'), ($sysTxt -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($true))

$iscc = 'C:\Program Files (x86)\Inno Setup 6\ISCC.exe'
if (-not (Test-Path -LiteralPath $iscc)) { throw "Inno Setup ISCC.exe bulunamadi: $iscc" }
$iss = Join-Path $instDir 'jev-brain-setup.iss'
if ($OfficeVersion -notmatch '^(\d+\.\d+\.\d+)-' -or $ReleaseTag -notmatch '^R\d+\.\d+$') { throw 'Installer version identity invalid' }
$installerVersion = ([regex]::Match($OfficeVersion, '^\d+\.\d+\.\d+').Value) + '.' + ($ReleaseTag.Split('.')[-1])
& $iscc "/DReleaseTag=$ReleaseTag" "/DAppVersion=$installerVersion" "/DOutputDir=$clientOutDir" "/DStagingDir=$staging" "/DOutputExeName=JEV-Brain-Kurulum-$ReleaseTag" $iss
if ($LASTEXITCODE -ne 0) { throw "ISCC.exe derleme hatasi (exit $LASTEXITCODE)" }

Remove-Item -LiteralPath (Join-Path $instDir 'stage-license-bom.txt'), (Join-Path $instDir 'stage-sysreq-bom.txt') -Force -ErrorAction SilentlyContinue
$setupExe = Join-Path $clientOutDir "JEV-Brain-Kurulum-$ReleaseTag.exe"
if (-not (Test-Path -LiteralPath $setupExe)) { throw "Kurulum EXE olusmadi: $setupExe" }

# 7) Build lightweight code-only update archive (JEV-Brain-Guncelleme-<tag>.zip) + signed jev-update-manifest.json
if (Test-Path -LiteralPath $zipStaging) { Remove-Item -LiteralPath $zipStaging -Recurse -Force }
New-Item -ItemType Directory -Force -Path $zipStaging | Out-Null
foreach ($sub in @('server', 'office-dashboard', 'docs')) {
    Copy-Item -LiteralPath (Join-Path $rt $sub) -Destination (Join-Path $zipStaging $sub) -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $rt 'manage.ps1') -Destination (Join-Path $zipStaging 'manage.ps1') -Force
Copy-Item -LiteralPath (Join-Path $staging 'JEV-CLIENT-UPDATE.ps1') -Destination (Join-Path $zipStaging 'JEV-CLIENT-UPDATE.ps1') -Force
Copy-Item -LiteralPath (Join-Path $staging 'KURULUM-REHBERI.html') -Destination (Join-Path $zipStaging 'KURULUM-REHBERI.html') -Force

$zipForbidden = @(Get-ChildItem -LiteralPath $zipStaging -Recurse -Force -File | Where-Object {
    $_.Extension -in '.dpapi', '.jevvault', '.sqlite', '.sqlite3', '.jsonl' -or
    $_.Name -in 'office-key.txt' -or
    $_.FullName -match '\\(config|data|logs)\\'
})
if ($zipForbidden.Count -gt 0) { throw 'GUNCELLEME ZIP ICINDE YASAKLI DOSYA TESPIT EDILDI' }

$updateZip = Join-Path $updateOutDir "JEV-Brain-Guncelleme-$ReleaseTag.zip"
if (Test-Path -LiteralPath $updateZip) { Remove-Item -LiteralPath $updateZip -Force }
Compress-Archive -Path (Join-Path $zipStaging '*') -DestinationPath $updateZip -CompressionLevel Optimal -Force
if (-not (Test-Path -LiteralPath $updateZip)) { throw "Guncelleme zip olusmadi: $updateZip" }

$manifestOut = Join-Path $updateOutDir 'jev-update-manifest.json'
$defaultPcUrl = "https://github.com/goxel1907/antik-harita-turkiye/releases/latest/download/JEV-Brain-Guncelleme-$ReleaseTag.zip"
$defaultApkUrl = 'https://github.com/goxel1907/antik-harita-turkiye/releases/latest'
$notesTr = "SPARTACUS $ReleaseTag + APK ${ApkVersion}: RSA-2048 imzali tek tikla PC/APK guncelleme sistemi ve canli giris kalkanlari."
$pSign = Start-Process -FilePath $adminExe -ArgumentList @(
    '--sign-update-manifest', $vaultFile, $manifestOut, $ReleaseTag, $OfficeVersion, $updateZip, $ApkVersion,
    $defaultPcUrl, $defaultApkUrl, '-', "`"$notesTr`""
) -Wait -PassThru -WindowStyle Hidden
if ($pSign.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $manifestOut)) {
    Write-Warning "jev-update-manifest.json otomatik imzalanamadi (kasa sifreliyse JEV-Lisans-Yonetici.exe -> Sekme 4 ile imzalayin)."
} elseif ($ApkSourceRoot -and (Test-Path -LiteralPath $ApkSourceRoot)) {
    Copy-Item -LiteralPath $manifestOut -Destination (Join-Path $ApkSourceRoot 'jev-update-manifest.json') -Force
}

$updGuide = @"
JEV-BRAIN OTOMATIK GUNCELLEME SISTEMI (PC + ANDROID APK)
=========================================================
Bu klasor ("2-Otomatik-Guncelleme-Merkezi-PC-ve-APK") sonraki tum guncellemeler icindir:

1. PC GUNCELLEME (.zip):
   - JEV-Brain-Guncelleme-$ReleaseTag.zip yalnizca kod dosyalarini icerir.
   - Musterinin API anahtarlari (DPAPI), lisansi, yasal onayi ve SQLite gecmisi ASLA silinmez.
   - Musteri /kurulum ekranindan tek tikla indirip kurabilir veya .zip + jev-update-manifest.json
     dosyalarini secip cevrimdisi yukleyebilir.

2. ANDROID APK ($ApkVersion):
   - Imzali APK dosyasi Codemagic'te uretilir: JEV-Brain-APK-$ApkVersion-$ReleaseTag.apk
   - Telefonda eskisinin ustune kurulur. Uygulama Office ile ayni bolumleri gosterir:
     durum, canli grafik, sonuclar, beyin ve ayarlar. Emirleri yalniz bilgisayar gonderir.

3. GOOGLE DRIVE LINKI ILE MANIFEST GUNCELLEME:
   - Bu dosyayi Google Drive jev-spartacus klasorune yukledikten sonra yeni bir surum cikardiginizda
     "3-SADECE-BENIM-GIZLI-ADMIN-KASA-PAYLASMAYIN\JEV-Lisans-Yonetici.exe" -> "4. Guncelleme Yayinla"
     sekmesinden Google Drive indirme linklerini yazip jev-update-manifest.json dosyasini yenileyebilirsiniz.
"@
[IO.File]::WriteAllText((Join-Path $updateOutDir 'GUNCELLEME-SISTEMI-NASIL-CALISIR.txt'), ($updGuide -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($true))

Remove-Item -LiteralPath $staging, $zipStaging -Recurse -Force -ErrorAction SilentlyContinue
$mb = [math]::Round((Get-Item -LiteralPath $setupExe).Length / 1MB, 1)
$zipKb = [math]::Round((Get-Item -LiteralPath $updateZip).Length / 1KB, 1)
Write-Host "BUILD_COMPLETE setup=$setupExe (${mb} MB) updateZip=$updateZip (${zipKb} KB) admin=$adminExe"
