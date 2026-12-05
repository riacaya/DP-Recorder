/*
 * Dual Phone Recorder - tahap UI.
 * Halaman pilih peran (mic/kamera), visual halaman mic, dan visual halaman
 * kamera dengan preview lokal. Koneksi PeerJS dan perekaman gabungan belum
 * diaktifkan pada tahap ini.
 */
(function () {
  "use strict";

  const shell = document.querySelector(".recorder-shell");
  if (!shell) return;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const views = $$(".view", shell);

  let activeView = "role";

  /* ------------------------------------------------------------------ */
  /* Navigasi antar halaman                                             */
  /* ------------------------------------------------------------------ */
  const showView = (name) => {
    if (activeView === name) return;
    activeView = name;
    views.forEach((view) => view.classList.toggle("is-active", view.dataset.view === name));
    shell.dataset.view = name;
    if (name !== "mic") stopMic();
    if (name !== "camera") {
      stopCamera();
      stopTimer();
      closeSheet();
    }
    if (name === "mic") void startMic();
    if (name === "camera") void startCamera();
  };

  $$("[data-role]").forEach((button) =>
    button.addEventListener("click", () => showView(button.dataset.role)));
  $$("[data-back]").forEach((button) =>
    button.addEventListener("click", () => showView("role")));

  /* ------------------------------------------------------------------ */
  /* Bantuan pesan error media                                          */
  /* ------------------------------------------------------------------ */
  const mediaErrorMessage = (error) => {
    const name = String(error?.name || "");
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") return "Izin ditolak. Izinkan akses lalu coba lagi.";
    if (name === "NotFoundError" || name === "DevicesNotFoundError") return "Perangkat tidak ditemukan.";
    if (name === "NotReadableError" || name === "TrackStartError") return "Perangkat sedang dipakai aplikasi lain.";
    if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") return "Pengaturan tidak didukung perangkat.";
    if (name === "AbortError") return "Akses media dibatalkan.";
    if (!navigator.mediaDevices?.getUserMedia) return "Browser tidak mendukung akses kamera/mikrofon.";
    return name ? `Gagal membuka media (${name}).` : "Gagal membuka media.";
  };

  /* ------------------------------------------------------------------ */
  /* Halaman Mic                                                       */
  /* ------------------------------------------------------------------ */
  const mic = { stream: null, ctx: null, analyser: null, raf: 0, muted: false, request: 0 };

  const updateMicUi = (state, detail = "") => {
    const orb = $("[data-mic-toggle]");
    const level = $("[data-mic-level]");
    const title = $("[data-mic-title]");
    const sub = $("[data-mic-sub]");
    const dot = $("[data-mic-dot]");
    const status = $("[data-mic-status]");
    const live = state === "live";

    orb.classList.toggle("is-muted", state === "muted");
    orb.classList.toggle("is-denied", state === "denied");
    level.classList.toggle("is-live", live);
    level.classList.toggle("is-paused", !live);
    dot.classList.toggle("is-on", live);
    dot.classList.toggle("is-off", !live);

    if (live) {
      title.textContent = "Mikrofon aktif";
      sub.textContent = "Suara HP ini akan dikirim ke HP kamera.";
      status.textContent = "Mikrofon aktif";
    } else if (state === "muted") {
      title.textContent = "Mikrofon dibisukan";
      sub.textContent = "Ketuk ikon mikrofon untuk mengaktifkan lagi.";
      status.textContent = "Dibisukan (mute)";
    } else if (state === "denied") {
      title.textContent = "Mikrofon tidak tersedia";
      sub.textContent = detail;
      status.textContent = "Akses mikrofon gagal";
    } else {
      title.textContent = "Menunggu mikrofon";
      sub.textContent = "Menyiapkan akses mikrofon…";
      status.textContent = "Menyiapkan…";
    }
  };

  const stopMic = () => {
    mic.request++;
    cancelAnimationFrame(mic.raf);
    mic.raf = 0;
    mic.analyser = null;
    mic.stream?.getTracks().forEach((track) => track.stop());
    mic.stream = null;
    try { mic.ctx?.close?.(); } catch (_) {}
    mic.ctx = null;
    mic.muted = false;
    const level = $("[data-mic-level]");
    level?.classList.remove("is-live");
    level?.classList.add("is-paused");
    $$("[data-mic-level] span").forEach((bar) => { bar.style.height = ""; });
  };

  const startMic = async () => {
    if (mic.stream) {
      updateMicUi(mic.muted ? "muted" : "live");
      return;
    }
    const request = ++mic.request;
    updateMicUi("idle");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (request !== mic.request || activeView !== "mic") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mic.stream = stream;
      mic.muted = false;
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      try { await ctx.resume?.(); } catch (_) {}
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      mic.ctx = ctx;
      mic.analyser = analyser;

      const bars = $$("[data-mic-level] span");
      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        if (!mic.analyser) return;
        mic.analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let index = 0; index < data.length; index++) {
          peak = Math.max(peak, Math.abs(data[index] - 128));
        }
        const level = Math.min(1, peak / 70);
        bars.forEach((bar, index) => {
          const shape = 0.45 + (index / Math.max(1, bars.length - 1)) * 0.55;
          bar.style.height = `${6 + Math.round(level * shape * 34)}px`;
        });
        mic.raf = requestAnimationFrame(tick);
      };
      tick();
      updateMicUi("live");
    } catch (error) {
      if (request !== mic.request) return;
      updateMicUi("denied", mediaErrorMessage(error));
    }
  };

  $("[data-mic-toggle]").addEventListener("click", () => {
    if (!mic.stream) { void startMic(); return; }
    mic.muted = !mic.muted;
    mic.stream.getAudioTracks().forEach((track) => { track.enabled = !mic.muted; });
    updateMicUi(mic.muted ? "muted" : "live");
  });

  $("[data-mic-reconnect]").addEventListener("click", () => {
    stopMic();
    void startMic();
  });

  /* ------------------------------------------------------------------ */
  /* Halaman Kamera                                                    */
  /* ------------------------------------------------------------------ */
  const RESOLUTIONS = { "720p": [1280, 720], "1080p": [1920, 1080], "4K": [3840, 2160] };
  const camera = {
    stream: null,
    facing: "environment",
    request: 0,
    settings: { resolution: "1080p", fps: "30", format: "webm", bitrate: "128" },
  };
  const video = $("#recorder-camera");
  const placeholder = $("[data-cam-placeholder]");
  const placeholderText = $("[data-cam-placeholder-text]");

  const stopCamera = () => {
    camera.request++;
    camera.stream?.getTracks().forEach((track) => track.stop());
    camera.stream = null;
    if (video) video.srcObject = null;
  };

  const startCamera = async () => {
    if (camera.stream) return;
    const request = ++camera.request;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const [width, height] = RESOLUTIONS[camera.settings.resolution] || RESOLUTIONS["1080p"];
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: camera.facing,
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: Number(camera.settings.fps) || 30 },
        },
        audio: false,
      });
      if (request !== camera.request || activeView !== "camera") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      camera.stream = stream;
      video.srcObject = stream;
      placeholder.classList.add("hidden");
      video.play().catch(() => {});
    } catch (error) {
      if (request !== camera.request) return;
      placeholder.classList.remove("hidden");
      placeholderText.textContent = `Kamera tidak bisa dibuka. ${mediaErrorMessage(error)}`;
    }
  };

  $("[data-flip]").addEventListener("click", async () => {
    camera.facing = camera.facing === "environment" ? "user" : "environment";
    stopCamera();
    await startCamera();
  });

  /* Timer rekaman (visual tahap UI). */
  let timerId = 0;
  let timerStart = 0;
  const timerEl = $("[data-timer]");
  const recButton = $("[data-rec]");

  const formatDuration = (milliseconds) => {
    const total = Math.floor(milliseconds / 1000);
    const hours = String(Math.floor(total / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const seconds = String(total % 60).padStart(2, "0");
    return `${hours}:${minutes}:${seconds}`;
  };

  const stopTimer = () => {
    if (!timerId) return;
    clearInterval(timerId);
    timerId = 0;
    timerEl.classList.add("hidden");
    timerEl.textContent = "00:00:00";
    recButton.classList.remove("is-recording");
  };

  recButton.addEventListener("click", () => {
    if (timerId) { stopTimer(); return; }
    timerStart = Date.now();
    timerEl.textContent = "00:00:00";
    timerEl.classList.remove("hidden");
    recButton.classList.add("is-recording");
    timerId = setInterval(() => {
      timerEl.textContent = formatDuration(Date.now() - timerStart);
    }, 250);
  });

  /* Sheet pengaturan. */
  const sheet = $("[data-sheet]");
  const sheetBackdrop = $("[data-sheet-backdrop]");
  const openSheet = () => {
    sheet.inert = false;
    sheet.removeAttribute("aria-hidden");
    sheet.classList.add("is-open");
    sheetBackdrop.classList.add("is-open");
  };
  const closeSheet = () => {
    sheet.classList.remove("is-open");
    sheetBackdrop.classList.remove("is-open");
    sheet.inert = true;
    sheet.setAttribute("aria-hidden", "true");
  };
  $("[data-settings]").addEventListener("click", openSheet);
  $("[data-sheet-close]").addEventListener("click", closeSheet);
  sheetBackdrop.addEventListener("click", closeSheet);

  $$("[data-group]").forEach((group) => {
    group.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-value]");
      if (!button) return;
      const key = group.dataset.group;
      const value = button.dataset.value;
      if (camera.settings[key] === value) return;
      camera.settings[key] = value;
      $$("button", group).forEach((item) => item.classList.toggle("is-active", item === button));
      if (key === "resolution") $("[data-cam-res]").textContent = value;
      if ((key === "resolution" || key === "fps") && camera.stream && !timerId) {
        stopCamera();
        void startCamera();
      }
    });
  });
})();
