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
Repo user site `riacaya.github.io` sudah dibuat, berisi
`.well-known/assetlinks.json` dan file `.nojekyll` (wajib, agar folder
tersembunyi `.well-known` ikut dipublikasikan), dan GitHub Pages aktif untuk
branch `main`. Salinan repo lokal ada di `riacaya.github.io/` (di-.gitignore
oleh repo ini).

Setelah Pages selesai build, cek:
```
https://riacaya.github.io/.well-known/assetlinks.json
```
Instal ulang APK, lalu:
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
