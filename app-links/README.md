# Android App Links (scan QR → buka APK)

QR di halaman kamera berisi:

```
https://riacaya.github.io/DP-Recorder/?cam=KODE
```

Supaya Android membuka APK (bukan Chrome) saat QR discan, file
`assetlinks.json` harus tersedia di **root host**:

```
https://riacaya.github.io/.well-known/assetlinks.json
```

## Cara deploy
1. Buat/clone repo user site: `riacaya.github.io` (harus repo dengan nama itu).
2. Buat folder `.well-known/` di root repo.
3. Salin `app-links/assetlinks.json` ke `.well-known/assetlinks.json`.
4. Commit dan push ke branch `main`, aktifkan GitHub Pages untuk repo itu.
5. Instal ulang APK, lalu cek verifikasi:
   ```
   adb shell pm get-app-links com.dprecorder.app
   ```
   Status harus `verified`.

## Catatan
- Fingerprint di `assetlinks.json` adalah sertifikat release yang sekarang
  (`secrets/dprecorder-release.jks`). Kalau APK ditandatangani ulang dengan
  kunci lain, fingerprint harus diperbarui.
- Tanpa file ini, scan QR tetap membuka halaman di browser (aplikasi tetap
  bisa dipakai lewat browser, hanya tidak otomatis membuka APK).
- File harus di root domain, bukan di `/DP-Recorder/`.
