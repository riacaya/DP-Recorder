# allow-firewall.ps1 - izinkan shell menerima koneksi LAN.
# Jalankan PowerShell sebagai Administrator.
$ErrorActionPreference = "Stop"
$exe = Join-Path $PSScriptRoot "DualPhoneRecorder.exe"
if (-not (Test-Path $exe)) { throw "DualPhoneRecorder.exe belum ada. Build dulu." }
netsh advfirewall firewall delete rule name="DualPhoneRecorder LAN" | Out-Null
netsh advfirewall firewall add rule name="DualPhoneRecorder LAN" dir=in action=allow program="$exe" enable=yes profile=private
Write-Host "Aturan firewall 'DualPhoneRecorder LAN' ditambahkan untuk jaringan privat."
