# Windows shell (WebView2) untuk Dual Phone Recorder

Cangkang ringan berbasis WebView2 yang memuat
`https://riacaya.github.io/DP-Recorder/` dan menyediakan bridge LAN
(`window.DPLan`) ke halaman web.

## Build
```
powershell -ExecutionPolicy Bypass -File windows-app\build-shell.ps1
```
Butuh .NET Framework 4.x (`csc.exe`), WebView2 Runtime (bawaan Windows 11),
dan Windows SDK (metadata `Windows.winmd` untuk API Wi-Fi Direct).
Hasil: `windows-app/DualPhoneRecorder.exe`.

## Paket instalasi ZIP
```
powershell -ExecutionPolicy Bypass -File windows-app\build-zip.ps1
```
Hasil: `download/DP-Recorder-Windows.zip`. Ekstrak, lalu jalankan
`Setup.exe`. Shortcut desktop dibuat dengan ikon logo. Alternatif manual:
klik kanan `PASANG.ps1` → *Run with PowerShell*.

## Menjalankan
```
windows-app\DualPhoneRecorder.exe
```
Bisa juga diarahkan ke URL lain untuk pengujian:
```
windows-app\DualPhoneRecorder.exe http://127.0.0.1:4174/
```

## Mode LAN
- Saat halaman kamera memilih **Mode koneksi: LAN**, shell menjalankan
  WebSocket server di port **8765**, mengiklankannya lewat mDNS
  (`_dprecorder._tcp`), dan menampilkan IP-nya di log kamera.
- Saat halaman mic memilih **Mode koneksi: LAN**, shell mencari layanan itu
  lewat mDNS lalu menyambung otomatis.
- Input **Host LAN** di pengaturan mic tetap tersedia sebagai cadangan:
  isi IP kamera (mis. `192.168.0.102`) lalu tekan **Sambung**.
- Kedua perangkat harus di Wi-Fi yang sama dan router tidak boleh memakai
  *AP isolation*.
- Saat pertama dijalankan, Windows Firewall mungkin meminta izin untuk
  `DualPhoneRecorder.exe`; izinkan untuk jaringan privat.

## Mode Wi-Fi Direct (P2P tanpa router)
- Saat halaman kamera memilih **Mode koneksi: Wi-Fi Direct**, shell
  mempublikasikan grup Wi-Fi Direct (`WiFiDirectAdvertisementPublisher`
  dengan *autonomous group owner*) dan mengirim IP grup ke halaman lewat
  event `dplan:p2p-ready` — tanpa router, tanpa internet.
- Saat halaman mic memilih mode yang sama, shell mencari perangkat yang
  mengiklankan diri (`WiFiDirectDevice`), menyambung, lalu mengirim IP
  kamera lewat `dplan:p2p-ready`; halaman mic langsung tersambung ke
  WebSocket port 8765 di IP tersebut.
- Transport setelahnya sama dengan mode LAN: signaling WebSocket +
  WebRTC lokal tanpa STUN/TURN.
- Metode bridge: `window.DPLan.startWifiDirect("camera"|"mic")` dan
  `stopWifiDirect()`.

## Log
```
%LOCALAPPDATA%\DualPhoneRecorder\shell.log
```
