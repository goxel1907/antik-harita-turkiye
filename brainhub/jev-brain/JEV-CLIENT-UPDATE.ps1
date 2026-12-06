param(
    [Parameter(Mandatory = $true)][string]$RuntimeRoot,
    [Parameter(Mandatory = $true)][string]$ZipPath,
    [string]$TargetRelease = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$rt = [IO.Path]::GetFullPath($RuntimeRoot)
$parentRoot = Split-Path -Parent $rt
$backupRoot = Join-Path $parentRoot 'BrainHubBackups'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$bakDir = Join-Path $backupRoot ("client-update-$stamp")
$tmpDir = Join-Path $env:TEMP ("jev-client-upd-" + [guid]::NewGuid().ToString('N'))
$resultPath = Join-Path $rt 'data\last-update-result.json'

function Find-NodeExe {
    $candidates = @(
        (Join-Path $parentRoot 'deps\portable-node\node.exe'),
        'C:\Users\adm\AppData\Local\OpenClaw\deps\portable-node\node.exe'
    )
    foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw 'node.exe bulunamadi'
}

function Write-Result([bool]$ok, [string]$message) {
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $resultPath) | Out-Null
        $obj = @{
            ok = $ok
            targetRelease = $TargetRelease
            appliedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
            backupDir = $bakDir
            message = $message
        } | ConvertTo-Json -Depth 4
        [IO.File]::WriteAllText($resultPath, $obj + "`n", [Text.UTF8Encoding]::new($false))
    } catch {}
}

$node = Find-NodeExe
$manage = Join-Path $rt 'manage.ps1'
$startOffice = Join-Path $rt 'office-dashboard\START-OFFICE.ps1'

Start-Sleep -Seconds 2

try {
    if (-not (Test-Path -LiteralPath $ZipPath)) { throw "Guncelleme arsivi bulunamadi: $ZipPath" }
    New-Item -ItemType Directory -Force -Path $tmpDir, $bakDir | Out-Null
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $tmpDir -Force

    foreach ($rel in @('server\server.js', 'server\spartacus.js', 'office-dashboard\office-server.js')) {
        $chk = Join-Path $tmpDir $rel
        if (-not (Test-Path -LiteralPath $chk)) { throw "Arsiv icinde cekirdek modul eksik: $rel" }
        & $node --check $chk
        if ($LASTEXITCODE -ne 0) { throw "Sozdizimi hatasi: $rel" }
    }

    # Backup ONLY code directories; NEVER overwrite user DPAPI secrets, license, consent or sqlite data
    foreach ($d in @('server', 'office-dashboard', 'docs')) {
        $src = Join-Path $rt $d
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $bakDir $d) -Recurse -Force }
    }
    if (Test-Path -LiteralPath $manage) { Copy-Item -LiteralPath $manage -Destination (Join-Path $bakDir 'manage.ps1') -Force }

    # Stop Office (8790) & Core (8787)
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and $_.CommandLine -like '*office-server.js*'
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $manage) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Stop -Root $rt | Out-Null
    }
    Start-Sleep -Milliseconds 1200

    # Apply code files only
    foreach ($d in @('server', 'office-dashboard', 'docs')) {
        $upSrc = Join-Path $tmpDir $d
        $upDst = Join-Path $rt $d
        if (Test-Path -LiteralPath $upSrc) {
            New-Item -ItemType Directory -Force -Path $upDst | Out-Null
            Copy-Item -Path (Join-Path $upSrc '*') -Destination $upDst -Recurse -Force
        }
    }
    foreach ($f in @('manage.ps1')) {
        $fSrc = Join-Path $tmpDir $f
        if (Test-Path -LiteralPath $fSrc) { Copy-Item -LiteralPath $fSrc -Destination (Join-Path $rt $f) -Force }
    }
    $upGuide = Join-Path $tmpDir 'KURULUM-REHBERI.html'
    if (Test-Path -LiteralPath $upGuide) {
        Copy-Item -LiteralPath $upGuide -Destination (Join-Path $parentRoot 'KURULUM-REHBERI.html') -Force
    }
    $upClientScript = Join-Path $tmpDir 'JEV-CLIENT-UPDATE.ps1'
    if (Test-Path -LiteralPath $upClientScript) {
        Copy-Item -LiteralPath $upClientScript -Destination (Join-Path $parentRoot 'JEV-CLIENT-UPDATE.ps1') -Force
    }

    $edPath = Join-Path $rt 'config\client-edition.json'
    if ($TargetRelease -and (Test-Path -LiteralPath $edPath)) {
        try {
            $ed = Get-Content -LiteralPath $edPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $ed.installerVersion = $TargetRelease
            $ed | Add-Member -NotePropertyName updatedAtUtc -NotePropertyValue ((Get-Date).ToUniversalTime().ToString('o')) -Force
            [IO.File]::WriteAllText($edPath, ($ed | ConvertTo-Json -Depth 4) + "`n", [Text.UTF8Encoding]::new($false))
        } catch {}
    }

    # Restart Core + Office
    & powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Start -Root $rt | Out-Null
    if (Test-Path -LiteralPath $startOffice) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $startOffice -BrainRoot $rt -BackupRoot $backupRoot -NoBrowser | Out-Null
    }

    $healthy = $false
    for ($i = 0; $i -lt 15; $i++) {
        try {
            $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 3
            if ($h.ok -eq $true) { $healthy = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 800
    }
    if (-not $healthy) { throw 'Guncelleme sonrasi Core /health yanit vermedi' }

    Write-Result $true ("Guncelleme tamamlandi: " + $TargetRelease)
    Write-Host ("JEV_CLIENT_UPDATE_OK " + $TargetRelease)
} catch {
    $errMsg = $_.Exception.Message
    try {
        if (Test-Path -LiteralPath $manage) {
            & powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Stop -Root $rt | Out-Null
        }
        foreach ($d in @('server', 'office-dashboard', 'docs')) {
            $bSrc = Join-Path $bakDir $d
            if (Test-Path -LiteralPath $bSrc) { Copy-Item -LiteralPath $bSrc -Destination $rt -Recurse -Force }
        }
        if (Test-Path -LiteralPath (Join-Path $bakDir 'manage.ps1')) {
            Copy-Item -LiteralPath (Join-Path $bakDir 'manage.ps1') -Destination $manage -Force
        }
        if (Test-Path -LiteralPath $manage) {
            & powershell -NoProfile -ExecutionPolicy Bypass -File $manage -Action Start -Root $rt | Out-Null
        }
        if (Test-Path -LiteralPath $startOffice) {
            & powershell -NoProfile -ExecutionPolicy Bypass -File $startOffice -BrainRoot $rt -BackupRoot $backupRoot -NoBrowser | Out-Null
        }
    } catch {}
    Write-Result $false ("Guncelleme geri alindi: " + $errMsg)
    throw
} finally {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
