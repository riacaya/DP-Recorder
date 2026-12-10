# build-shell.ps1 - kompilasi DualPhoneRecorder.exe (WebView2 + bridge LAN)
# Syarat: .NET Framework 4.x (csc.exe) + runtime Microsoft Edge WebView2.
param(
    [string]$UrlUji = ""
)

$ErrorActionPreference = "Stop"
$RootDir = $PSScriptRoot
$FileCs = Join-Path $RootDir "DualPhoneRecorderShell.cs"
$OutExe = Join-Path $RootDir "DualPhoneRecorder.exe"

$Csc = @(
    (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
    (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Csc) { throw "csc.exe tidak ditemukan - butuh .NET Framework 4.x (Windows)." }

$DllPerlu = @("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll")
foreach ($n in $DllPerlu) {
    if (-not (Test-Path (Join-Path $RootDir $n))) {
        throw "$n belum ada. Salin dari SDK WebView2 / folder windows-app lain."
    }
}
$Loader = Join-Path $RootDir "WebView2Loader.dll"
if (-not (Test-Path $Loader)) {
    $cari = Get-ChildItem (Join-Path $RootDir "runtimes") -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cari) { Copy-Item $cari.FullName $Loader -Force }
    else { throw "WebView2Loader.dll belum ada di $RootDir." }
}

Get-Process -Name DualPhoneRecorder -ErrorAction SilentlyContinue | ForEach-Object {
    try { $_.CloseMainWindow() | Out-Null } catch { }
    Start-Sleep -Milliseconds 300
    if (-not $_.HasExited) { $_.Kill() }
}
Start-Sleep -Milliseconds 400

$Rsp = New-Object System.Collections.Generic.List[string]
$Rsp.Add("/nologo")
$Rsp.Add("/target:winexe")
$Rsp.Add("/platform:anycpu")
$Rsp.Add("/optimize+")
$Rsp.Add('/out:"' + $OutExe + '"')
$FileIco = Join-Path $RootDir "dprecorder.ico"
if (Test-Path $FileIco) { $Rsp.Add('/win32icon:"' + $FileIco + '"') }
$Rsp.Add("/r:System.dll")
$Rsp.Add("/r:System.Core.dll")
$Rsp.Add("/r:System.Drawing.dll")
$Rsp.Add("/r:System.Windows.Forms.dll")

# Wi-Fi Direct = Windows Runtime API; perlu Windows SDK metadata + WinRT bridge.
$FrameworkDir = Split-Path -Parent $Csc
$Rsp.Add('/r:"' + (Join-Path $FrameworkDir "System.Runtime.dll") + '"')
$Rsp.Add('/r:"' + (Join-Path $FrameworkDir "System.Runtime.WindowsRuntime.dll") + '"')
$Rsp.Add('/r:"' + (Join-Path $FrameworkDir "System.Runtime.InteropServices.WindowsRuntime.dll") + '"')

$WindowsKits = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10"
$UnionMetadata = Join-Path $WindowsKits "UnionMetadata"
$WindowsWinMd = Join-Path $UnionMetadata "Facade\Windows.WinMD"
if (-not (Test-Path $WindowsWinMd)) {
    $WindowsWinMd = Get-ChildItem $UnionMetadata -Filter Windows.winmd -Recurse -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $WindowsWinMd -or -not (Test-Path $WindowsWinMd)) {
    throw "Windows.winmd tidak ditemukan. Install Windows SDK untuk build Wi-Fi Direct."
}
$Rsp.Add('/r:"' + $WindowsWinMd + '"')

$UniversalApiContract = Get-ChildItem (Join-Path $WindowsKits "References") `
    -Filter Windows.Foundation.UniversalApiContract.winmd -Recurse -ErrorAction SilentlyContinue |
    Sort-Object FullName | Select-Object -Last 1 -ExpandProperty FullName
if (-not $UniversalApiContract) { throw "Windows.Foundation.UniversalApiContract.winmd tidak ditemukan di Windows SDK." }
$Rsp.Add('/r:"' + $UniversalApiContract + '"')

$FoundationContract = Get-ChildItem (Join-Path $WindowsKits "References") `
    -Filter Windows.Foundation.FoundationContract.winmd -Recurse -ErrorAction SilentlyContinue |
    Sort-Object FullName | Select-Object -Last 1 -ExpandProperty FullName
if (-not $FoundationContract) { throw "Windows.Foundation.FoundationContract.winmd tidak ditemukan di Windows SDK." }
$Rsp.Add('/r:"' + $FoundationContract + '"')

foreach ($n in $DllPerlu) { $Rsp.Add('/r:"' + (Join-Path $RootDir $n) + '"') }
$Rsp.Add('"' + $FileCs + '"')
$RspFile = Join-Path $env:TEMP "dprecorder-csc.rsp"
Set-Content -Path $RspFile -Value $Rsp -Encoding Unicode

& $Csc ("@" + $RspFile)
$kode = $LASTEXITCODE
Remove-Item $RspFile -Force -ErrorAction SilentlyContinue
if ($kode -ne 0 -or -not (Test-Path $OutExe)) { throw "Kompilasi gagal (exit=$kode)." }

Write-Host ""
Write-Host "  OK = $OutExe"
Write-Host "  WebView2 memuat: $UrlUji (kosong = URL produksi)"
Write-Host "  Log: %LOCALAPPDATA%\DualPhoneRecorder\shell.log"
