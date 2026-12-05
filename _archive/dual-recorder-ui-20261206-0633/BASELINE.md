# Baseline snapshot — Dual Phone Recorder UI

- Waktu: 2026-12-06 06:33
- Baseline: `github-pages/app/` sebelum penambahan halaman Dual Phone Recorder.
- Perubahan: PENAMBAHAN file baru saja (tidak ada file lama diubah):
  - `github-pages/app/recorder.html`
  - `github-pages/app/scripts/media/recorder.js`
- Alasan: membuat halaman pertama (pilih Mic/Kamera) + visual halaman Mic dan Kamera sesuai desain "Dual Phone Recorder".
- Rollback: cukup hapus kedua file baru di atas; aplikasi CallMe lama tidak tersentuh.

## Verifikasi (2026-12-06)

- `node --check scripts/media/recorder.js` → lolos.
- Uji browser (Chromium in-app, http://127.0.0.1:4173/recorder.html):
  - Halaman peran tampil dengan tombol MODE KAMERA dan MODE MICROPHONE.
  - Klik Mic → halaman mic tampil; klik Kamera → halaman kamera tampil; tombol kembali berfungsi.
  - Timer REC berjalan (00:00:01) dan reset/tersembunyi setelah kembali.
  - Sheet pengaturan buka/tutup; pilihan 720p memperbarui chip resolusi; sheet `inert` saat tertutup.
  - Tidak ada error console.
- Catatan lingkungan: izin kamera/mikrofon di browser uji tetap menunggu (tidak ada perangkat), jadi preview belum tampil di uji ini. Di HP/browser nyata izin akan diminta.

## Keputusan

- DIPERTAHANKAN. Halaman berdiri sendiri; aplikasi CallMe lama tidak berubah. Entry point dari aplikasi utama belum ditambahkan.

## Relokasi (2026-12-06)

- Seluruh file hasil perubahan dipindahkan dari `D:\CallMe` ke `D:\Dual Phone Recorder`:
  - `recorder.html`
  - `scripts/media/recorder.js`
  - `_archive/dual-recorder-ui-20261206-0633/BASELINE.md`
- Folder kerja sesi dipindahkan ke `D:\Dual Phone Recorder`.
