# build-zip.ps1 - build shell Windows lalu kemas ZIP instalasi.
# Hasil: ..\download\DP-Recorder-Windows.zip
$ErrorActionPreference = "Stop"

$RootDir = $PSScriptRoot
$AppRoot = Split-Path -Parent $RootDir
$DownloadDir = Join-Path $AppRoot "download"
$Stage = Join-Path $env:TEMP "dprecorder-zip"
$OutZip = Join-Path $DownloadDir "DP-Recorder-Windows.zip"

& (Join-Path $RootDir "build-shell.ps1")

if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Stage | Out-Null

$files = @(
    "DualPhoneRecorder.exe",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "dprecorder.ico"
)
foreach ($name in $files) {
    $file = Join-Path $RootDir $name
    if (Test-Path $file) { Copy-Item $file $Stage -Force }
}
Copy-Item (Join-Path $RootDir "package\PASANG.ps1") $Stage -Force
Copy-Item (Join-Path $RootDir "package\BACA.txt") $Stage -Force

# Halaman web dibundel agar shell Windows bisa jalan offline (mode LAN).
$WebStage = Join-Path $Stage "web"
New-Item -ItemType Directory -Force -Path $WebStage | Out-Null
Copy-Item (Join-Path $AppRoot "index.html") $WebStage -Force
Copy-Item (Join-Path $AppRoot "panduan.html") $WebStage -Force
Copy-Item (Join-Path $AppRoot "manifest.webmanifest") $WebStage -Force
Copy-Item (Join-Path $AppRoot "scripts") $WebStage -Recurse -Force
Copy-Item (Join-Path $AppRoot "assets") $WebStage -Recurse -Force

# Setup.exe: pemasang sekali klik (shortcut desktop + ikon logo).
$Csc = @(
    (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
    (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Csc) { throw "csc.exe tidak ditemukan." }
$SetupRsp = New-Object System.Collections.Generic.List[string]
$SetupRsp.Add("/nologo")
$SetupRsp.Add("/target:winexe")
$SetupRsp.Add("/platform:anycpu")
$SetupRsp.Add("/optimize+")
$SetupRsp.Add('/out:"' + (Join-Path $Stage "Setup.exe") + '"')
$Ico = Join-Path $RootDir "dprecorder.ico"
if (Test-Path $Ico) { $SetupRsp.Add('/win32icon:"' + $Ico + '"') }
$SetupRsp.Add("/r:System.dll")
$SetupRsp.Add("/r:System.Core.dll")
$SetupRsp.Add("/r:System.Windows.Forms.dll")
$SetupRsp.Add('"' + (Join-Path $RootDir "package\Setup.cs") + '"')
$SetupRspFile = Join-Path $env:TEMP "dprecorder-setup-csc.rsp"
Set-Content -Path $SetupRspFile -Value $SetupRsp -Encoding Unicode
& $Csc ("@" + $SetupRspFile)
$setupCode = $LASTEXITCODE
Remove-Item $SetupRspFile -Force -ErrorAction SilentlyContinue
if ($setupCode -ne 0 -or -not (Test-Path (Join-Path $Stage "Setup.exe"))) { throw "Kompilasi Setup.exe gagal (exit=$setupCode)." }

New-Item -ItemType Directory -Force -Path $DownloadDir | Out-Null
if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
Compress-Archive -Path (Join-Path $Stage "*") -DestinationPath $OutZip -CompressionLevel Optimal
Remove-Item $Stage -Recurse -Force

Write-Host ""
Write-Host "  ZIP = $OutZip"
Get-Item $OutZip | Select-Object Name, Length
