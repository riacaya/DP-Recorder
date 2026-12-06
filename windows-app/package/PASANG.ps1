# PASANG.ps1 - pasang Dual Phone Recorder untuk pengguna ini (tanpa admin).
# Jalankan: klik kanan -> "Run with PowerShell", atau:
#   powershell -ExecutionPolicy Bypass -File .\PASANG.ps1
$ErrorActionPreference = "Stop"

$source = $PSScriptRoot
$target = Join-Path $env:LOCALAPPDATA "DualPhoneRecorder\app"
New-Item -ItemType Directory -Force -Path $target | Out-Null

$files = @(
    "DualPhoneRecorder.exe",
    "Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll",
    "dprecorder.ico"
)
foreach ($name in $files) {
    $from = Join-Path $source $name
    if (Test-Path $from) { Copy-Item $from $target -Force }
}
$web = Join-Path $source "web"
if (Test-Path $web) { Copy-Item $web $target -Recurse -Force }

$exe = Join-Path $target "DualPhoneRecorder.exe"
$ico = Join-Path $target "dprecorder.ico"
if (-not (Test-Path $exe)) { throw "DualPhoneRecorder.exe tidak ditemukan di $source" }

$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "Dual Phone Recorder.lnk"
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $target
$shortcut.Description = "Dual Phone Recorder"
if (Test-Path $ico) { $shortcut.IconLocation = "$ico,0" }
$shortcut.Save()

Write-Host ""
Write-Host "  Terpasang di: $target"
Write-Host "  Shortcut desktop: $shortcutPath"
Write-Host "  Membuka aplikasi..."
Start-Process $exe
