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

New-Item -ItemType Directory -Force -Path $DownloadDir | Out-Null
if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
Compress-Archive -Path (Join-Path $Stage "*") -DestinationPath $OutZip -CompressionLevel Optimal
Remove-Item $Stage -Recurse -Force

Write-Host ""
Write-Host "  ZIP = $OutZip"
Get-Item $OutZip | Select-Object Name, Length
