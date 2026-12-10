# APK Dual Phone Recorder (WebView shell)

Shell Android kecil yang membuka `https://riacaya.github.io/DP-Recorder/`
di WebView, menangani izin kamera/mikrofon/lokasi, dan menerima App Links
`?cam=KODE` dari QR.

## Build
```
cd android-app
.\gradlew.bat assembleRelease
```
Hasil: `app/build/outputs/apk/release/app-release.apk` (sudah disalin ke
`download/DP-Recorder.apk`).

Kunci release ada di `secrets/dprecorder-release.jks` (lokal, tidak di-repo).

## Instal
```
adb install -r download/DP-Recorder.apk
```
atau salin APK ke HP dan buka.

## Scan QR langsung membuka APK
Butuh App Links di root domain. Lihat `app-links/README.md`.

## Catatan
- Izin kamera/mikrofon/lokasi diminta saat pertama dibuka.
- Mode **Wi-Fi Direct** (P2P tanpa router) memakai `WifiP2pManager` di
  `LanBridge.kt`; izin `NEARBY_WIFI_DEVICES` (Android 13+) dan
  `ACCESS_FINE_LOCATION` (Android 10–12) diminta saat aplikasi dibuka.
- Rekaman diunduh lewat WebView. Di WebView Android, unduhan blob bisa
  berbeda dari browser biasa; jika file tidak tersimpan, jalankan halaman
  di Chrome atau tambahkan penanganan unduhan native nanti.
