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
    if (name !== "role") setGuide(false);
    activeView = name;
    views.forEach((view) => view.classList.toggle("is-active", view.dataset.view === name));
    shell.dataset.view = name;
    if (name !== "mic") { stopScan(); stopMicPeer(); stopMic(); setMicSheet(false); clearTimeout(lan.fallbackTimer); stopLan(); }
    if (name !== "camera") {
      stopRecording();
      stopCameraPeer();
      stopCamera();
      stopLocalMic();
      closeSheet();
      setCameraNotice("");
      stopLan();
    }
    if (name === "mic") {
      const input = $("[data-room-input]");
      if (input && !input.value && room.code) input.value = room.code;
      void startMic();
    }
    if (name === "camera") {
      ensureRoomCode();
      void startCamera();
      applyAudioSource(camera.settings.audioSource);
      if (connMode === "p2p") startCameraP2p();
      else if (connMode !== "internet") startCameraLan();
      if (connMode !== "lan" && connMode !== "p2p") void connectCameraPeer();
      updateGuide();
    }
  };

  $$("[data-role]").forEach((button) =>
    button.addEventListener("click", () => showView(button.dataset.role)));
  $$("[data-back]").forEach((button) =>
    button.addEventListener("click", () => showView("role")));

  /* Panel panduan di halaman depan. */
  const guideSheet = $("[data-guide-sheet]");
  const guideBackdrop = $("[data-guide-backdrop]");
  const setGuide = (open) => {
    if (!guideSheet) return;
    if (open) {
      const frame = $("[data-guide-frame]");
      if (frame) frame.src = "panduan.html?v=" + Date.now();
    }
    guideSheet.classList.toggle("is-open", open);
    guideBackdrop?.classList.toggle("is-open", open);
    guideSheet.inert = !open;
    guideSheet.setAttribute("aria-hidden", String(!open));
  };
  $("[data-guide-open]")?.addEventListener("click", () => setGuide(true));
  $("[data-guide-close]")?.addEventListener("click", () => setGuide(false));
  guideBackdrop?.addEventListener("click", () => setGuide(false));

  /* Sembunyikan tombol instal yang tidak relevan dengan perangkat ini. */
  const isAndroid = /Android/i.test(navigator.userAgent);
  const isWindows = /Windows/i.test(navigator.userAgent);
  const inAndroidApp = isAndroid && !!window.AndroidFileSaver;
  const inWindowsApp = isWindows && !!window.DPLan;
  const apkButton = $("[data-install-apk]");
  const windowsButton = $("[data-install-windows]");
  if (apkButton) apkButton.hidden = !isAndroid || inAndroidApp;
  if (windowsButton) windowsButton.hidden = !isWindows || inWindowsApp;
  if (apkButton?.hidden && windowsButton?.hidden) {
    const installs = $(".role-installs");
    if (installs) installs.hidden = true;
  }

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

  /* Diagnostik izin & perangkat. */
  const permissionLabel = (state) =>
    ({ granted: "Diizinkan", prompt: "Belum diminta", denied: "Ditolak" }[state] || "Tidak didukung");

  const queryPermission = async (name) => {
    try {
      if (!navigator.permissions?.query) return "";
      const status = await navigator.permissions.query({ name });
      return status.state;
    } catch (_) {
      return "";
    }
  };

  const refreshPermissions = async () => {
    const line = $("[data-perm-line]");
    if (!line) return;
    const [micState, camState] = await Promise.all([
      queryPermission("microphone"),
      queryPermission("camera"),
    ]);
    const parts = [];
    if (!window.isSecureContext) parts.push("bukan HTTPS");
    if (micState) parts.push(`mic: ${permissionLabel(micState)}`);
    if (camState) parts.push(`kamera: ${permissionLabel(camState)}`);
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.() || [];
      const inputs = devices.filter((device) => device.kind === "audioinput");
      parts.push(`input mic: ${inputs.length}${inputs[0]?.label ? ` (${inputs[0].label})` : ""}`);
    } catch (_) {}
    if (!parts.length) parts.push(navigator.mediaDevices?.getUserMedia ? "media tersedia" : "media tidak didukung");
    line.textContent = parts.join(" · ");
    line.hidden = false;
  };

  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshPermissions();
  });

  /* Jalur koneksi WebRTC: langsung (P2P) atau lewat TURN. */
  const detectConnectionPath = async (pc) => {
    if (!pc?.getStats) return "";
    try {
      const stats = await pc.getStats();
      const candidates = new Map();
      let pairId = "";
      stats.forEach((report) => {
        if (report.type === "local-candidate" || report.type === "remote-candidate") {
          candidates.set(report.id, report);
        }
        if (report.type === "transport" && report.selectedCandidatePairId) {
          pairId = report.selectedCandidatePairId;
        }
      });
      let pair = pairId ? stats.get(pairId) : null;
      if (!pair) {
        stats.forEach((report) => {
          if (report.type === "candidate-pair" && report.state === "succeeded" && (report.nominated || report.selected)) pair = report;
        });
      }
      if (!pair) return "";
      const local = candidates.get(pair.localCandidateId);
      const remote = candidates.get(pair.remoteCandidateId);
      const relay = [local, remote].some((candidate) => candidate?.candidateType === "relay");
      return relay ? "WebRTC / TURN" : "WebRTC";
    } catch (_) {
      return "";
    }
  };

  const setPathLabel = (selector, text) => {
    const el = $(selector);
    if (el) el.textContent = text;
  };

  const refreshPath = (pc, selector) => {
    const update = () => {
      if (lan.connected) return;
      void detectConnectionPath(pc).then((path) => { if (path) setPathLabel(selector, path); });
    };
    update();
    setTimeout(update, 2000);
  };

  /* ------------------------------------------------------------------ */
  /* Mode LAN: signaling lewat bridge native (tanpa PeerJS/TURN)         */
  /* ------------------------------------------------------------------ */
  const CONN_MODE_KEY = "dpr-conn-mode";
  const lanBridge = () => window.DPLan || null;
  const lan = {
    pc: null, open: false, role: "", connected: false, fallbackTimer: 0,
    pendingIce: [], address: "", port: 8765,
    lastSeen: 0, connecting: 0, offerAt: 0, degradedAt: 0,
  };
  // Selalu mulai dari Otomatis agar perangkat tidak nyangkut beda mode.
  let connMode = "auto";
  try { localStorage.removeItem(CONN_MODE_KEY); } catch (_) {}

  const applyConnModeRows = () => {
    const codeRow = $("[data-code-row]");
    const lanRow = $("[data-lan-row]");
    if (codeRow) codeRow.hidden = (connMode === "lan" || connMode === "p2p") && !!lanBridge();
    if (lanRow) lanRow.hidden = connMode === "internet" || !lanBridge();
  };

  const saveConnMode = (mode) => {
    connMode = mode;
    // Jangan simpan: selalu kembali ke Otomatis saat app dibuka.
    try { localStorage.removeItem(CONN_MODE_KEY); } catch (_) {}
    $$("[data-conn-mode] button").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.value === mode);
    });
    applyConnModeRows();
  };

  // Hasil bridge bisa boolean (Android) atau Promise (WebView2 Windows).
  const settle = (result) => {
    if (result && typeof result.catch === "function") result.catch(() => {});
    return result;
  };

  // Wi-Fi Direct native hanya ada di shell terbaru (APK/Windows).
  const wifiDirectAvailable = () => {
    const bridge = lanBridge();
    return !!bridge && typeof bridge.startWifiDirect === "function";
  };

  const startWifiDirectNative = (role) => {
    if (!wifiDirectAvailable()) return false;
    try {
      const result = lanBridge().startWifiDirect(role);
      if (result && typeof result.catch === "function") result.catch(() => {});
      return result !== false && result !== "false";
    } catch (_) {
      return false;
    }
  };

  const stopWifiDirectNative = () => {
    try { settle(lanBridge()?.stopWifiDirect?.()); } catch (_) {}
  };

  /* Keepalive jalur LAN/P2P (mengikuti pola Ria-Karaoke).
     Wi-Fi Direct & jaringan seluler mematikan socket idle diam-diam;
     tanpa ping, koneksi terlihat hidup padahal sudah mati. */
  let lanPingTimer = 0;
  let micReconnectTimer = 0;
  const stopLanPing = () => { clearInterval(lanPingTimer); lanPingTimer = 0; };

  const handleLanSilence = () => {
    if (!lan.open) return;
    if (lan.role === "client") {
      if (micConnected) return; // jalur PeerJS sedang dipakai — jangan ganggu
      // Mic: tutup WS agar dplan:close menjalankan deteksi + sambung ulang.
      lan.connecting = 0;
      stopLanPing();
      try { settle(lanBridge()?.stop?.()); } catch (_) {}
    } else {
      // Kamera: WS server tetap jalan; cukup reset peer, mic yang menyambung ulang.
      resetLan();
      lan.lastSeen = Date.now();
      if (activeView === "camera") setCameraMicConnected(false);
    }
  };

  const startLanPing = () => {
    if (lanPingTimer) return;
    lan.lastSeen = Date.now();
    lan.degradedAt = 0;
    lanPingTimer = setInterval(() => {
      if (!lan.open) { stopLanPing(); return; }
      lanSend({ type: "ping", t: Date.now() });
      const now = Date.now();
      // WS mati diam-diam (tidak ada jawaban sama sekali).
      if (lan.lastSeen && now - lan.lastSeen > 25000) { handleLanSilence(); return; }
      // WebRTC terputus terlalu lama (biasanya karena hemat daya Wi-Fi Direct).
      const pcState = lan.pc?.connectionState || "";
      if (pcState === "disconnected") {
        if (!lan.degradedAt) lan.degradedAt = now;
        else if (now - lan.degradedAt > 15000) { handleLanSilence(); return; }
      } else {
        lan.degradedAt = 0;
      }
      // Mic: offer terkirim tapi jawaban kamera tak kunjung datang → kirim ulang.
      if (lan.role === "client" && lan.pc && !lan.pc.remoteDescription &&
          lan.offerAt && now - lan.offerAt > 10000) {
        resetLan();
        maybeStartMicLanOffer();
      }
    }, 10000);
  };

  const lanSend = (message) => {
    const bridge = lanBridge();
    if (!bridge) return false;
    try { return settle(bridge.send(JSON.stringify(message))) === true; } catch (_) { return false; }
  };

  const resetLan = () => {
    lan.pendingIce = [];
    try { lan.pc?.close?.(); } catch (_) {}
    lan.pc = null;
    lan.connected = false;
  };

  const wireLanPc = (pc) => {
    pc.onicecandidate = (event) => {
      if (event.candidate) lanSend({ type: "ice", candidate: event.candidate.toJSON?.() || event.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc !== lan.pc) return; // pc lama sudah diganti — jangan ganggu status
      const state = pc.connectionState;
      lan.connected = state === "connected";
      if (state === "connected") {
        setPathLabel(activeView === "camera" ? "[data-cam-path]" : "[data-mic-path]", connMode === "p2p" ? "Wi-Fi Direct" : "LAN");
        if (activeView === "mic") {
          clearTimeout(peerFallbackTimer);
          if (connMode === "auto" && micPeer) stopMicPeer();
          setMicConnection("connected");
          setMicRecordUi(true);
          setMicLog("");
        }
        if (activeView === "camera") setCameraMicConnected(true);
      }
      if (state === "failed" || state === "closed") {
        if (activeView === "mic") {
          setMicConnection("offline");
          setMicRecordUi(false, false);
          // Pulihkan otomatis: tutup WS → dplan:close → deteksi ulang → offer baru.
          if (lan.open && !micConnected && !micReconnectTimer && connMode !== "internet") {
            clearTimeout(micReconnectTimer);
            micReconnectTimer = setTimeout(() => {
              micReconnectTimer = 0;
              if (lan.connected || !lan.open || activeView !== "mic" || micConnected) return;
              try { settle(lanBridge()?.stop?.()); } catch (_) {}
            }, 2000);
          }
        }
        if (activeView === "camera") {
          setCameraMicConnected(false);
          resetLan(); // server tetap jalan; mic akan mengirim offer baru
        }
      }
    };
    return pc;
  };

  const drainIce = async (pc) => {
    const queued = lan.pendingIce.splice(0);
    for (const candidate of queued) {
      try { await pc.addIceCandidate(candidate); } catch (_) {}
    }
  };

  const startMicLanOffer = async () => {
    if (!mic.stream) return;
    resetLan();
    lan.offerAt = Date.now();
    const pc = wireLanPc(new RTCPeerConnection({ iceServers: [] }));
    lan.pc = pc;
    const stream = mic.sendStream || mic.stream;
    stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    lanSend({ type: "offer", sdp: pc.localDescription });
    setPathLabel("[data-mic-path]", connMode === "p2p" ? "Wi-Fi Direct" : "LAN");
    setMicConnection("searching");
    setMicLog("LAN: menunggu jawaban kamera…");
  };

  const maybeStartMicLanOffer = () => {
    if (!lan.open || lan.role !== "client" || lan.pc || !mic.stream) return;
    void startMicLanOffer();
  };

  const startMicLanDiscovery = () => {
    const bridge = lanBridge();
    if (!bridge) { setMicLog("Mode LAN hanya tersedia di APK."); return; }
    setMicConnection("searching");
    setMicLog("Mencari kamera di Wi-Fi lokal…");
    try { settle(bridge.discover()); } catch (_) {}
  };

  // Mode Wi-Fi Direct: mic mencari kamera lewat P2P lalu tersambung langsung
  // ke IP grupnya (tanpa router, tanpa scan QR).
  const startMicP2p = () => {
    if (lan.open || micConnected) return;
    if (lan.connecting && Date.now() - lan.connecting < 15000) return; // sedang menyambung
    if (!wifiDirectAvailable()) {
      setMicLog("Mode Wi-Fi Direct butuh shell native terbaru (APK/Windows).");
      return;
    }
    setMicConnection("searching");
    setMicLog("Wi-Fi Direct: mencari kamera secara langsung…");
    if (!startWifiDirectNative("mic")) setMicLog("Wi-Fi Direct tidak didukung perangkat ini.");
  };

  const startCameraLan = () => {
    const bridge = lanBridge();
    if (!bridge) { setCameraLog("Mode LAN hanya tersedia di APK."); return; }
    // Keluar dari mode Wi-Fi Direct: grup P2P dibongkar, transport kembali LAN biasa.
    stopWifiDirectNative();
    try {
      Promise.resolve(bridge.startServer()).then((raw) => {
        const info = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (info?.ip) {
          lan.address = info.ip;
          lan.port = Number(info.port) || 8765;
          setCameraLog(`LAN siap: ${lan.address}:${lan.port}`);
          renderRoomUi();
        }
      }).catch(() => {});
    } catch (_) {}
  };

  // Mode Wi-Fi Direct: kamera membuat grup P2P (tanpa router), lalu transport
  // tetap jalur LAN (WS :8765 + WebRTC lokal) di atas IP grup tersebut.
  const startCameraP2p = () => {
    if (!wifiDirectAvailable()) {
      setCameraLog("Mode Wi-Fi Direct butuh shell native terbaru (APK/Windows).");
      return;
    }
    setCameraLog("Wi-Fi Direct: membuat grup langsung tanpa router…");
    startCameraLan(); // WS server siap lebih dulu; IP diperbarui saat grup jadi.
    if (!startWifiDirectNative("camera")) setCameraLog("Wi-Fi Direct tidak didukung perangkat ini.");
  };

  const stopLan = () => {
    clearTimeout(p2pRetryTimer);
    clearTimeout(micReconnectTimer);
    micReconnectTimer = 0;
    stopLanPing();
    stopWifiDirectNative();
    lan.connecting = 0;
    try { settle(lanBridge()?.stop?.()); } catch (_) {}
    lan.open = false;
    lan.address = "";
    lan.port = 8765;
    resetLan();
  };

  // Otomatis: utamakan Wi-Fi Direct, lalu LAN, lalu Internet.
  let peerFallbackTimer = 0;
  let p2pRetryTimer = 0;
  let autoStage = "";
  const schedulePeerFallback = () => {
    clearTimeout(peerFallbackTimer);
    if (connMode !== "auto") return;
    // Tahap 1: Wi-Fi Direct -> LAN
    if (autoStage === "p2p" && lanBridge()) {
      peerFallbackTimer = setTimeout(() => {
        if (connMode !== "auto" || lan.connected || micConnected) return;
        autoStage = "lan";
        stopWifiDirectNative();
        startMicLanDiscovery();
        schedulePeerFallback();
      }, 10000);
      return;
    }
    // Tahap 2: LAN -> Internet
    if (autoStage === "lan") {
      peerFallbackTimer = setTimeout(() => {
        if (connMode !== "auto" || lan.connected || micConnected) return;
        autoStage = "internet";
        void connectMicPeer();
      }, 8000);
    }
  };

  const startMicConnection = () => {
    clearTimeout(peerFallbackTimer);
    autoStage = "";
    if (connMode === "lan") {
      startMicLanDiscovery();
    } else if (connMode === "p2p") {
      startMicP2p();
    } else if (connMode === "auto" && wifiDirectAvailable()) {
      autoStage = "p2p";
      startMicP2p();
      schedulePeerFallback();
    } else if (connMode === "auto" && lanBridge()) {
      autoStage = "lan";
      startMicLanDiscovery();
      schedulePeerFallback();
    } else {
      void connectMicPeer();
    }
  };

  const handleCameraLan = async (message) => {
    if (message.type === "ping") { lanSend({ type: "pong", t: message.t || Date.now() }); return; }
    if (message.type === "pong") return; // lastSeen sudah diperbarui di listener
    if (message.type === "offer") {
      // Kandidat ICE yang tiba sebelum offer tetap dipakai.
      const earlyIce = lan.pendingIce.splice(0);
      resetLan();
      const pc = wireLanPc(new RTCPeerConnection({ iceServers: [] }));
      lan.pc = pc;
      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        remoteAudioStream = stream;
        if (remoteAudio) { remoteAudio.srcObject = stream; playRemoteAudio(); }
      };
      await pc.setRemoteDescription(message.sdp);
      for (const candidate of earlyIce) {
        try { await pc.addIceCandidate(candidate); } catch (_) {}
      }
      await drainIce(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      lanSend({ type: "answer", sdp: pc.localDescription });
    } else if (message.type === "ice") {
      if (lan.pc?.remoteDescription) { try { await lan.pc.addIceCandidate(message.candidate); } catch (_) {} }
      else lan.pendingIce.push(message.candidate);
    } else {
      handleCameraControl(message);
    }
  };

  const handleMicLan = async (message) => {
    if (message.type === "ping") { lanSend({ type: "pong", t: message.t || Date.now() }); return; }
    if (message.type === "pong") return; // lastSeen sudah diperbarui di listener
    if (message.type === "answer") {
      if (!lan.pc) return;
      try { await lan.pc.setRemoteDescription(message.sdp); } catch (_) { return; } // jawaban basi
      await drainIce(lan.pc);
    } else if (message.type === "ice") {
      if (lan.pc?.remoteDescription) { try { await lan.pc.addIceCandidate(message.candidate); } catch (_) {} }
      else lan.pendingIce.push(message.candidate);
    } else {
      handleMicControl(message);
    }
  };

  window.addEventListener("dplan:open", (event) => {
    const role = event.detail?.role || "";
    lan.open = true;
    lan.role = role;
    lan.connecting = 0;
    startLanPing();
    if (activeView === "camera" && role === "server") {
      setCameraLog("");
      broadcastRecordState();
      broadcastCaptureState();
    }
    if (activeView === "mic" && role === "client") maybeStartMicLanOffer();
  });
  window.addEventListener("dplan:message", (event) => {
    let message = null;
    try { message = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail; } catch (_) { return; }
    lan.lastSeen = Date.now(); // pesan apa pun = bukti koneksi masih hidup
    if (activeView === "camera") void handleCameraLan(message);
    else if (activeView === "mic") void handleMicLan(message);
  });
  window.addEventListener("dplan:close", () => {
    stopLanPing();
    lan.connecting = 0;
    clearTimeout(micReconnectTimer);
    micReconnectTimer = 0;
    lan.open = false;
    resetLan();
    if (activeView === "mic") {
      setMicConnection("offline");
      setMicRecordUi(false, false);
      // Coba temukan ulang: IP/port kamera bisa berubah.
      if ((connMode === "lan" || connMode === "auto" || connMode === "p2p") && !micConnected) {
        setTimeout(() => {
          if (lan.open || activeView !== "mic" || micConnected) return;
          if (connMode === "p2p") startMicP2p();
          else startMicLanDiscovery();
        }, 2500);
      }
    }
    if (activeView === "camera") setCameraMicConnected(false);
  });

  // Wi-Fi Direct: IP grup P2P dari shell native (tanpa router).
  window.addEventListener("dplan:p2p-ready", (event) => {
    const detail = event.detail || {};
    const role = detail.role || "";
    const ip = String(detail.screenIp || detail.host || detail.ip || "").trim();
    if (!ip || !(connMode === "p2p" || (connMode === "auto" && autoStage === "p2p"))) return;
    if (role === "camera" && activeView === "camera") {
      lan.address = ip;
      lan.port = Number(detail.port) || 8765;
      renderRoomUi();
      setCameraLog(`Wi-Fi Direct siap: ${lan.address}:${lan.port} — tunjukkan QR ke HP mic.`);
    } else if (role === "mic" && activeView === "mic") {
      // Cegah sambungan dobel (event ready bisa datang saat WS masih menyambung).
      if (lan.open || (lan.connecting && Date.now() - lan.connecting < 15000)) return;
      lan.connecting = Date.now();
      setMicConnection("searching");
      setMicLog(`Wi-Fi Direct: menyambung ke ${ip}:8765…`);
      try { settle(lanBridge()?.connect(ip, Number(detail.port) || 8765)); } catch (_) {}
    }
  });

  window.addEventListener("dplan:p2p-error", (event) => {
    if (!(connMode === "p2p" || (connMode === "auto" && autoStage === "p2p"))) return;
    const detail = event.detail || {};
    const reason = detail.reason || detail.message || "tidak tersedia";
    if (activeView === "camera") {
      setCameraLog(`Wi-Fi Direct gagal: ${reason}. Coba mode Otomatis/Internet.`);
    } else if (activeView === "mic" && !lan.open && !micConnected) {
      lan.connecting = 0;
      setMicLog(`Wi-Fi Direct gagal (${reason}); mencari lagi…`);
      clearTimeout(p2pRetryTimer);
      p2pRetryTimer = setTimeout(() => {
        if ((connMode === "p2p" || (connMode === "auto" && autoStage === "p2p")) && activeView === "mic" && !lan.open && !micConnected) startMicP2p();
      }, 3000);
    }
  });

  // Terapkan ulang koneksi + QR saat mode diganti.
  const applyConnMode = () => {
    if (activeView === "camera") {
      if (recordSession) stopRecording();
      if (connMode === "internet") stopLan();
      else if (connMode === "p2p") startCameraP2p();
      else startCameraLan();
      if (connMode === "lan" || connMode === "p2p") {
        stopCameraPeer();
      } else if (!cameraPeer) {
        void connectCameraPeer();
      }
      renderRoomUi();
    } else if (activeView === "mic") {
      if (connMode === "internet") stopLan();
      if (connMode === "lan") {
        stopMicPeer();
        startMicLanDiscovery();
      } else if (connMode === "p2p") {
        stopMicPeer();
        startMicP2p();
      } else {
        if (!micPeer) { stopMicPeer(); startMicConnection(); }
      }
    }
  };

  $$("[data-conn-mode] button").forEach((button) => {
    button.addEventListener("click", () => {
      saveConnMode(button.dataset.value);
      applyConnMode();
    });
  });
  if (!lanBridge()) {
    $$('[data-conn-mode] button[data-value="lan"], [data-conn-mode] button[data-value="auto"], [data-conn-mode] button[data-value="p2p"]').forEach((button) => {
      button.disabled = true;
      button.title = "Hanya tersedia di APK";
    });
    if (connMode !== "internet") saveConnMode("internet");
  } else if (!wifiDirectAvailable()) {
    $$('[data-conn-mode] button[data-value="p2p"]').forEach((button) => {
      button.disabled = true;
      button.title = "Butuh shell native terbaru (APK/Windows)";
    });
    if (connMode === "p2p") saveConnMode("auto");
  }
  $$("[data-conn-mode] button").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.value === connMode);
  });
  applyConnModeRows();
  $("[data-lan-connect]")?.addEventListener("click", () => {
    const bridge = lanBridge();
    const host = $("[data-lan-host]")?.value.trim() || "";
    if (!bridge) { setMicLog("Mode LAN hanya tersedia di APK."); return; }
    if (!host) { setMicLog("Masukkan IP kamera LAN."); return; }
    if (lan.open) { setMicLog("Sudah tersambung ke kamera."); return; }
    if (lan.connecting && Date.now() - lan.connecting < 15000) return;
    lan.connecting = Date.now();
    try { settle(bridge.connect(host, 8765)); } catch (_) {}
    setMicLog(`Menyambung ke ${host}:8765…`);
  });

  /* Kendali kamera <-> mic (dipakai jalur PeerJS dan LAN). */
  const sendMicControl = (message) => {
    if (lan.open && lanSend(message)) return true;
    if (micData?.open) {
      try { micData.send(message); return true; } catch (_) {}
    }
    return false;
  };

  const handleCameraControl = (message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "record-toggle") {
      if (camera.settings.captureMode === "photo") return;
      if (recordSession) stopRecording(); else startRecording();
      broadcastCaptureState();
    } else if (message.type === "photo-capture") {
      takePhoto();
    } else if (message.type === "capture-mode") {
      setCaptureMode(message.mode, true);
    }
  };

  const handleMicControl = (message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "record-state") {
      setMicRecordUi(true, Boolean(message.recording));
    } else if (message.type === "capture-state") {
      setCaptureMode(message.mode, false);
      setMicRecordUi(true, Boolean(message.recording));
    }
  };

  /* ------------------------------------------------------------------ */
  /* Koneksi PeerJS: audio HP mic -> HP kamera                           */
  /* ------------------------------------------------------------------ */
  // Kode ruang acak per sesi: ID kamera diturunkan dari kode ini sehingga
  // banyak pasangan perangkat bisa berjalan bersamaan tanpa tabrakan ID.
  const ROOM_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const ROOM_CODE_LENGTH = 6;
  const ROOM_STORAGE_KEY = "dpr-room-code";
  const ROOM_PARAM = "cam";
  const room = { code: "" };

  const randomCode = (length) => {
    const values = new Uint32Array(length);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(values);
    } else {
      for (let index = 0; index < length; index++) values[index] = Math.floor(Math.random() * 0xffffffff);
    }
    return Array.from(values, (value) => ROOM_ALPHABET[value % ROOM_ALPHABET.length]).join("");
  };

  const saveRoomCode = (code) => {
    try { sessionStorage.setItem(ROOM_STORAGE_KEY, code); } catch (_) {}
  };

  const loadRoomCode = () => {
    try { return normalizeRoomCode(sessionStorage.getItem(ROOM_STORAGE_KEY)); } catch (_) { return ""; }
  };

  const normalizeRoomCode = (value) => {
    let text = String(value || "").trim();
    if (!text) return "";
    try {
      const url = new URL(text);
      const fromUrl = url.searchParams.get(ROOM_PARAM);
      if (fromUrl) text = fromUrl;
    } catch (_) {}
    const cleaned = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const full = cleaned.match(/DPRCAM([2-9A-HJ-NP-Z]{6})/);
    if (full) return full[1];
    if (new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_CODE_LENGTH}}$`).test(cleaned)) return cleaned;
    return "";
  };

  const cameraPeerIdFor = (code) => `dpr-cam-${code}`;
  // Bagian acak per upaya koneksi mencegah dua HP mic berebut ID yang sama.
  const micPeerIdFor = (code) => `dpr-mic-${code}-${randomCode(4)}`;

  // Target LAN dari QR: "IP:PORT" (atau param ?lan=).
  const parseLanTarget = (value) => {
    let text = String(value || "").trim();
    if (!text) return null;
    try {
      const url = new URL(text);
      const fromUrl = url.searchParams.get("lan");
      if (fromUrl) text = fromUrl;
    } catch (_) {}
    const match = text.match(/^([A-Za-z0-9.-]+):(\d{2,5})$/);
    if (!match) return null;
    return { host: match[1], port: Number(match[2]) };
  };

  // QR harus memakai alamat publik, juga saat halaman dibundel di APK.
  const publicBase = () => {
    if (location.hostname === "appassets.androidplatform.net" || location.hostname === "app.local") {
      return "https://riacaya.github.io/DP-Recorder/";
    }
    return `${location.origin}${location.pathname}`;
  };

  const roomMicUrl = () => {
    const base = `${publicBase()}?${ROOM_PARAM}=${room.code}`;
    return lan.address ? `${base}&lan=${encodeURIComponent(`${lan.address}:${lan.port}`)}` : base;
  };

  room.code = loadRoomCode();
  // STUN + TURN agar koneksi tetap jalan ketika HP dan PC berada di
  // jaringan yang berbeda.
  const PEER_OPTIONS = {
    debug: 1,
    config: {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
        { urls: "stun:stun2.l.google.com:19302" },
        { urls: "stun:stun.relay.metered.ca:80" },
        { urls: "turn:global.relay.metered.ca:80", username: "466494188ac3580fb1c6df34", credential: "f8Qc+SUXdyhuVIgB" },
        { urls: "turn:global.relay.metered.ca:80?transport=tcp", username: "466494188ac3580fb1c6df34", credential: "f8Qc+SUXdyhuVIgB" },
        { urls: "turn:global.relay.metered.ca:443", username: "466494188ac3580fb1c6df34", credential: "f8Qc+SUXdyhuVIgB" },
        { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "466494188ac3580fb1c6df34", credential: "f8Qc+SUXdyhuVIgB" },
      ],
      iceTransportPolicy: "all",
      sdpSemantics: "unified-plan",
    },
  };

  let micPeer = null;
  let micCall = null;
  let micData = null;
  let micConnected = false;
  let micRecording = false;
  let micPeerStarting = false;
  let micRetryTimer = 0;
  let micStateTimer = 0;
  let cameraPeer = null;
  let cameraCall = null;
  let cameraData = null;
  let cameraPeerStarting = false;
  let cameraRetryTimer = 0;
  let remoteAudioStream = null;
  let silentCtx = null;
  const remoteAudio = document.getElementById("remote-audio");
  const audioUnlock = $("[data-audio-unlock]");

  // Autoplay audio bisa diblokir browser HP; tombol ini memberinya gestur.
  const playRemoteAudio = () => {
    if (!remoteAudio) return;
    remoteAudio.play()
      .then(() => audioUnlock?.classList.add("hidden"))
      .catch(() => audioUnlock?.classList.remove("hidden"));
  };
  audioUnlock?.addEventListener("click", playRemoteAudio);

  // Jawaban kamera berisi track senyap supaya sisi mic menerima event
  // "stream" dan status koneksi bisa dipastikan (bukan menebak dari ICE).
  const silentStream = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ctx.createMediaStreamDestination();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const osc = ctx.createOscillator();
      osc.connect(gain).connect(dest);
      osc.start();
      silentCtx = ctx;
      return dest.stream;
    } catch (_) {
      return undefined;
    }
  };

  const setMicLog = (text) => {
    const el = $("[data-mic-log]");
    if (!el) return;
    const label = $("[data-mic-log-text]", el);
    if (label) label.textContent = text || "";
    el.hidden = !text;
  };

  const setCameraLog = (text) => {
    const el = $("[data-cam-log]");
    if (!el) return;
    const label = $("[data-cam-log-text]", el);
    if (label) label.textContent = text || "";
    el.hidden = !text;
  };

  // Notifikasi singkat di tengah layar kamera (tanpa background).
  let camNoticeTimer = 0;
  const setCameraNotice = (text) => {
    const el = $("[data-cam-notice]");
    if (!el) return;
    clearTimeout(camNoticeTimer);
    el.textContent = text || "";
    el.hidden = !text;
    if (text) camNoticeTimer = setTimeout(() => { el.hidden = true; }, 3200);
  };

  const setMicConnection = (state, detail = "") => {
    const chip = $("[data-mic-conn]");
    const chipText = $("[data-mic-conn-text]");
    const labels = {
      idle: "Menunggu kamera",
      searching: "Mencari kamera…",
      connected: "Terhubung ke kamera",
      offline: "Kamera belum online",
      error: "Koneksi gagal, mencoba lagi",
    };
    const label = state === "error" && detail ? `Gagal: ${detail}` : (labels[state] || labels.idle);
    if (chipText) chipText.textContent = label;
    chip?.classList.toggle("is-ok", state === "connected");
    chip?.classList.toggle("is-live", state === "searching");
  };

  const setCameraMicConnected = (connected) => {
    remoteMicConnected = connected;
    renderCameraMicLabel();
  };

  const createPeer = (id) => new Promise((resolve, reject) => {
    const instance = new Peer(id, PEER_OPTIONS);
    const timer = setTimeout(() => {
      cleanup();
      try { instance.destroy(); } catch (_) {}
      reject({ type: "timeout" });
    }, 12000);
    const cleanup = () => {
      clearTimeout(timer);
      instance.off("open", onOpen);
      instance.off("error", onError);
    };
    const onOpen = () => { cleanup(); resolve(instance); };
    const onError = (error) => {
      cleanup();
      try { instance.destroy(); } catch (_) {}
      reject(error);
    };
    instance.on("open", onOpen);
    instance.on("error", onError);
  });

  /* Kendali rekam jarak jauh (mic -> kamera) lewat DataConnection. */
  const setMicRecordUi = (enabled, recording = micRecording) => {
    micRecording = recording;
    const button = $("[data-mic-rec]");
    if (!button) return;
    button.disabled = !enabled;
    button.classList.toggle("is-recording", recording);
    button.setAttribute("aria-pressed", String(recording));
    button.setAttribute(
      "aria-label",
      camera.settings.captureMode === "photo" ? "Ambil foto" : (recording ? "Berhenti merekam" : "Mulai rekam"),
    );
  };

  const ensureMicData = () => {
    if (!micPeer?.open || micData || !room.code) return;
    let connection = null;
    try { connection = micPeer.connect(cameraPeerIdFor(room.code), { reliable: true }); } catch (_) {}
    if (!connection) return;
    micData = connection;
    connection.on("open", () => setMicRecordUi(true));
    connection.on("data", handleMicControl);
    connection.on("close", () => {
      if (micData !== connection) return;
      micData = null;
      setMicRecordUi(false, false);
    });
    connection.on("error", () => {
      if (micData !== connection) return;
      micData = null;
      setMicRecordUi(false, false);
    });
  };

  /* Sisi mic: memanggil kamera dan mengirim track audio. */
  const stopMicPeer = () => {
    clearTimeout(micRetryTimer);
    clearTimeout(micStateTimer);
    micRetryTimer = 0;
    micStateTimer = 0;
    micPeerStarting = false;
    try { micCall?.close(); } catch (_) {}
    micCall = null;
    micConnected = false;
    try { micData?.close(); } catch (_) {}
    micData = null;
    setMicRecordUi(false, false);
    try { micPeer?.destroy(); } catch (_) {}
    micPeer = null;
    setMicConnection("idle");
    setMicLog("");
  };

  const scheduleMicRetry = (delay = 3000) => {
    if (activeView !== "mic") return;
    clearTimeout(micRetryTimer);
    micRetryTimer = setTimeout(() => { void connectMicPeer(); }, delay);
  };

  const watchMicCall = () => {
    if (!micCall) return;
    const pc = micCall.peerConnection;
    const state = pc?.connectionState || pc?.iceConnectionState || "";
    if (state === "connected" || state === "completed") {
      setMicConnection("connected");
      return;
    }
    if (state === "failed" || state === "closed") {
      try { micCall.close(); } catch (_) {}
      micCall = null;
      setMicConnection("offline");
      scheduleMicRetry();
      return;
    }
    micStateTimer = setTimeout(watchMicCall, 700);
  };

  const placeMicCall = () => {
    if (!micPeer?.open || !mic.stream || activeView !== "mic" || micCall) return;
    setMicConnection("searching");
    let call = null;
    try { call = micPeer.call(cameraPeerIdFor(room.code), mic.sendStream || mic.stream); } catch (_) {}
    if (!call) {
      setMicConnection("offline");
      scheduleMicRetry();
      return;
    }
    micCall = call;
    call.on("stream", () => {
      if (micCall !== call) return;
      micConnected = true;
      clearTimeout(lan.fallbackTimer);
      clearTimeout(peerFallbackTimer);
      if (connMode === "auto" && lan.open) stopLan();
      setMicConnection("connected");
      setMicLog("");
      refreshPath(call.peerConnection, "[data-mic-path]");
    });
    call.on("close", () => {
      if (micCall !== call) return;
      micCall = null;
      micConnected = false;
      if (activeView === "mic") { setMicConnection("offline"); scheduleMicRetry(); }
    });
    call.on("error", () => {
      if (micCall !== call) return;
      micCall = null;
      micConnected = false;
      if (activeView === "mic") { setMicConnection("offline"); scheduleMicRetry(); }
    });
    watchMicCall();
    ensureMicData();
  };

  const connectMicPeer = async () => {
    if (!mic.stream || activeView !== "mic" || micPeerStarting || micCall) return;
    if (!room.code) {
      setMicConnection("idle");
      setMicLog("Masukkan kode kamera dulu.");
      return;
    }
    if (micPeer?.open) { placeMicCall(); return; }
    micPeerStarting = true;
    try {
      micPeer = await createPeer(micPeerIdFor(room.code));
      micPeerStarting = false;
      micPeer.on("error", (error) => {
        if (error?.type === "peer-unavailable") {
          setMicConnection("offline");
          setMicLog("Kamera belum online (peer-unavailable).");
          scheduleMicRetry();
        } else if (error?.type === "unavailable-id") {
          try { micPeer?.destroy(); } catch (_) {}
          micPeer = null;
          setMicConnection("error", "unavailable-id");
          setMicLog("ID mic sesi ini bentrok; mencoba ID baru…");
          scheduleMicRetry(4000);
        }
      });
      micPeer.on("disconnected", () => {
        try { micPeer?.reconnect(); } catch (_) {}
      });
      placeMicCall();
    } catch (error) {
      micPeerStarting = false;
      micPeer = null;
      setMicConnection(error?.type === "unavailable-id" ? "error" : "offline", error?.type || "");
      setMicLog(`PeerJS: ${error?.type || "gagal membuat peer"}`);
      scheduleMicRetry(error?.type === "unavailable-id" ? 4000 : 3000);
    }
  };

  /* Sisi kamera: menerima panggilan dari mic dan memutar audionya. */
  const stopCameraPeer = () => {
    clearTimeout(cameraRetryTimer);
    cameraRetryTimer = 0;
    cameraPeerStarting = false;
    try { cameraCall?.close(); } catch (_) {}
    cameraCall = null;
    try { cameraData?.close(); } catch (_) {}
    cameraData = null;
    try { cameraPeer?.destroy(); } catch (_) {}
    cameraPeer = null;
    remoteAudioStream = null;
    if (remoteAudio) remoteAudio.srcObject = null;
    audioUnlock?.classList.add("hidden");
    try { silentCtx?.close?.(); } catch (_) {}
    silentCtx = null;
    setCameraMicConnected(false);
    setCameraLog("");
  };

  const scheduleCameraRetry = (delay = 3000) => {
    if (activeView !== "camera") return;
    clearTimeout(cameraRetryTimer);
    cameraRetryTimer = setTimeout(() => { void connectCameraPeer(); }, delay);
  };

  const broadcastRecordState = () => {
    if (cameraData?.open) {
      try { cameraData.send({ type: "record-state", recording: !!recordSession }); } catch (_) {}
    }
    lanSend({ type: "record-state", recording: !!recordSession });
  };

  const broadcastCaptureState = () => {
    const message = { type: "capture-state", mode: camera.settings.captureMode, recording: !!recordSession };
    if (cameraData?.open) {
      try { cameraData.send(message); } catch (_) {}
    }
    lanSend(message);
  };

  const connectCameraPeer = async () => {
    if (activeView !== "camera" || cameraPeerStarting || cameraPeer?.open) return;
    ensureRoomCode();
    cameraPeerStarting = true;
    try {
      cameraPeer = await createPeer(cameraPeerIdFor(room.code));
      cameraPeerStarting = false;
      cameraPeer.on("call", (call) => {
        // Hanya satu panggilan aktif: tutup sisa percobaan sebelumnya.
        if (cameraCall && cameraCall !== call) { try { cameraCall.close(); } catch (_) {} }
        try { call.answer(silentStream()); } catch (_) { return; }
        cameraCall = call;
        call.on("stream", (stream) => {
          if (cameraCall !== call) return;
          remoteAudioStream = stream;
          if (remoteAudio) {
            remoteAudio.srcObject = stream;
            playRemoteAudio();
          }
          setCameraMicConnected(true);
          setCameraLog("");
          refreshPath(call.peerConnection, "[data-cam-path]");
          setTimeout(() => { void estimateAndApplyOffset(); }, 1500);
        });
        call.on("close", () => {
          if (cameraCall !== call) return;
          cameraCall = null;
          remoteAudioStream = null;
          if (remoteAudio) remoteAudio.srcObject = null;
          audioUnlock?.classList.add("hidden");
          setCameraMicConnected(false);
        });
        call.on("error", () => {
          if (cameraCall !== call) return;
          cameraCall = null;
          setCameraMicConnected(false);
        });
      });
      cameraPeer.on("connection", (connection) => {
        if (cameraData && cameraData !== connection) { try { cameraData.close(); } catch (_) {} }
        cameraData = connection;
        connection.on("open", () => { broadcastRecordState(); broadcastCaptureState(); });
        connection.on("data", handleCameraControl);
        connection.on("close", () => { if (cameraData === connection) cameraData = null; });
        connection.on("error", () => { if (cameraData === connection) cameraData = null; });
      });
      cameraPeer.on("error", (error) => {
        if (error?.type === "unavailable-id") {
          try { cameraPeer?.destroy(); } catch (_) {}
          cameraPeer = null;
          regenerateRoomCode();
          setCameraLog("Kode ruang sedang dipakai; kode baru dibuat.");
          scheduleCameraRetry(800);
        }
      });
      cameraPeer.on("disconnected", () => {
        try { cameraPeer?.reconnect(); } catch (_) {}
      });
    } catch (error) {
      cameraPeerStarting = false;
      cameraPeer = null;
      setCameraLog(`PeerJS: ${error?.type || "gagal membuat peer"}`);
      scheduleCameraRetry(error?.type === "unavailable-id" ? 4000 : 3000);
    }
  };

  window.addEventListener("pagehide", () => {
    stopScan();
    stopMicPeer();
    stopCameraPeer();
    stopLocalMic();
  });

  /* ------------------------------------------------------------------ */
  /* Halaman Mic                                                       */
  /* ------------------------------------------------------------------ */
  const mic = { stream: null, sendStream: null, ctx: null, analyser: null, raf: 0, muted: false, request: 0, starting: false };

  // Visualizer garis tipis (gaya equalizer musik): 64 garis simetris.
  const micLevel = $("[data-mic-level]");
  if (micLevel && !micLevel.children.length) {
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 64; index++) fragment.appendChild(document.createElement("span"));
    micLevel.appendChild(fragment);
  }

  /* Efek suara mic: volume, echo, reverb. */
  const MIC_FX_KEY = "dpr-mic-fx";
  const loadMicFx = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(MIC_FX_KEY) || "{}");
      return {
        volume: Math.max(0, Math.min(200, Number(saved.volume) || 100)),
        echo: Math.max(0, Math.min(100, Number(saved.echoLevel ?? (saved.echo ? 40 : 0)))),
        reverb: Math.max(0, Math.min(100, Number(saved.reverbLevel ?? (saved.reverb ? 35 : 0)))),
        agc: Boolean(saved.agc),
        limiter: saved.limiter !== false,
      };
    } catch (_) {
      return { volume: 100, echo: 0, reverb: 0, agc: false, limiter: true };
    }
  };
  const savedFx = loadMicFx();
  const micFx = {
    volume: savedFx.volume / 100,
    echo: savedFx.echo / 100,
    reverb: savedFx.reverb / 100,
    agc: savedFx.agc,
    limiter: savedFx.limiter,
    gain: null,
    limiterNode: null,
    echoWet: null,
    reverbWet: null,
    delay: null,
  };
  const saveMicFx = () => {
    try {
      localStorage.setItem(MIC_FX_KEY, JSON.stringify({
        volume: Math.round(micFx.volume * 100),
        echoLevel: Math.round(micFx.echo * 100),
        reverbLevel: Math.round(micFx.reverb * 100),
        agc: micFx.agc,
        limiter: micFx.limiter,
      }));
    } catch (_) {}
  };
  const createImpulse = (ctx, seconds = 1.2, decay = 2.4) => {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let index = 0; index < length; index++) {
        data[index] = (Math.random() * 2 - 1) * Math.pow(1 - index / length, decay);
      }
    }
    return impulse;
  };

  const setMicVolume = (percent) => {
    const value = Math.max(0, Math.min(200, Math.round(Number(percent) || 0)));
    micFx.volume = value / 100;
    if (micFx.gain) micFx.gain.gain.value = micFx.volume;
    const input = $("[data-mic-volume]");
    const output = $("[data-mic-volume-value]");
    if (input) input.value = String(value);
    if (output) output.textContent = `${value}%`;
    saveMicFx();
  };

  const setMicEcho = (percent) => {
    const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    micFx.echo = value / 100;
    if (micFx.echoWet) micFx.echoWet.gain.value = micFx.echo * 0.6;
    const input = $("[data-mic-echo-level]");
    const output = $("[data-mic-echo-value]");
    if (input) input.value = String(value);
    if (output) output.textContent = `${value}%`;
    saveMicFx();
  };

  const setMicReverb = (percent) => {
    const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    micFx.reverb = value / 100;
    if (micFx.reverbWet) micFx.reverbWet.gain.value = micFx.reverb * 0.5;
    const input = $("[data-mic-reverb-level]");
    const output = $("[data-mic-reverb-value]");
    if (input) input.value = String(value);
    if (output) output.textContent = `${value}%`;
    saveMicFx();
  };

  const setMicAgc = (enabled) => {
    micFx.agc = Boolean(enabled);
    $("[data-mic-agc]")?.setAttribute("aria-pressed", String(micFx.agc));
    const track = mic.stream?.getAudioTracks?.()[0];
    if (track?.applyConstraints) {
      track.applyConstraints({ autoGainControl: micFx.agc }).catch(() => {});
    }
    saveMicFx();
  };

  const setMicLimiter = (enabled) => {
    micFx.limiter = Boolean(enabled);
    $("[data-mic-limiter]")?.setAttribute("aria-pressed", String(micFx.limiter));
    if (micFx.limiterNode) {
      micFx.limiterNode.ratio.value = micFx.limiter ? 16 : 1;
      micFx.limiterNode.threshold.value = micFx.limiter ? -6 : 0;
      micFx.limiterNode.knee.value = micFx.limiter ? 0 : 30;
    }
    saveMicFx();
  };

  $("[data-mic-agc]")?.addEventListener("click", () => setMicAgc(!micFx.agc));
  $("[data-mic-limiter]")?.addEventListener("click", () => setMicLimiter(!micFx.limiter));
  $("[data-mic-volume]")?.addEventListener("input", (event) => setMicVolume(event.target.value));
  $("[data-mic-echo-level]")?.addEventListener("input", (event) => setMicEcho(event.target.value));
  $("[data-mic-reverb-level]")?.addEventListener("input", (event) => setMicReverb(event.target.value));

  const updateMicUi = (state, detail = "") => {
    const orb = $("[data-mic-toggle]");
    const level = $("[data-mic-level]");
    const stateLabel = $("[data-mic-state]");
    const sub = $("[data-mic-sub]");
    const subText = $("[data-mic-sub-text]");
    const muteSwitch = $("[data-mic-mute]");
    const live = state === "live";

    orb.classList.toggle("is-muted", state !== "live" && state !== "denied");
    orb.classList.toggle("is-denied", state === "denied");
    orb.setAttribute("aria-pressed", String(state === "muted"));
    level.classList.toggle("is-live", live);
    level.classList.toggle("is-paused", !live);
    if (stateLabel) stateLabel.textContent = live ? "MIC ON" : "MIC OFF";
    muteSwitch?.setAttribute("aria-pressed", String(state === "muted"));

    const hint = live ? "" :
      state === "muted" ? "Ketuk ikon mikrofon untuk mengaktifkan lagi." :
      state === "denied" ? detail :
      "Menyiapkan akses mikrofon…";
    if (subText) subText.textContent = hint;
    if (sub) sub.hidden = !hint;
  };

  const stopMic = () => {
    mic.request++;
    mic.starting = false;
    cancelAnimationFrame(mic.raf);
    mic.raf = 0;
    mic.analyser = null;
    mic.stream?.getTracks().forEach((track) => track.stop());
    mic.stream = null;
    mic.sendStream?.getTracks().forEach((track) => track.stop());
    mic.sendStream = null;
    micFx.gain = null;
    micFx.limiterNode = null;
    micFx.echoWet = null;
    micFx.reverbWet = null;
    micFx.delay = null;
    try { mic.ctx?.close?.(); } catch (_) {}
    mic.ctx = null;
    mic.muted = false;
    const level = $("[data-mic-level]");
    level?.classList.remove("is-live");
    level?.classList.add("is-paused");
    $$("[data-mic-level] span").forEach((bar) => { bar.style.height = ""; });
  };

  const startMic = async () => {
    if (mic.starting) return;
    if (mic.stream) {
      updateMicUi(mic.muted ? "muted" : "live");
      return;
    }
    const request = ++mic.request;
    mic.starting = true;
    updateMicUi("idle");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { autoGainControl: micFx.agc },
      });
      if (request !== mic.request || activeView !== "mic") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mic.stream = stream;
      mic.muted = false;
      stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => {
        if (mic.stream !== stream) return;
        setMicLog("Mikrofon terputus. Tekan Hubungkan ulang.");
        updateMicUi("idle");
        void refreshPermissions();
      }));
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      try { await ctx.resume?.(); } catch (_) {}
      if (ctx.state === "suspended") setMicLog("Ketuk layar sekali untuk mengaktifkan level suara.");
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const gain = ctx.createGain();
      gain.gain.value = micFx.volume;
      const destination = ctx.createMediaStreamDestination();

      // Echo: delay dengan umpan balik, dicampur ke output.
      const delay = ctx.createDelay(1);
      delay.delayTime.value = 0.28;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.32;
      const echoWet = ctx.createGain();
      echoWet.gain.value = micFx.echo * 0.6;

      // Reverb: konvolusi dengan impulse response sederhana.
      const reverb = ctx.createConvolver();
      reverb.buffer = createImpulse(ctx);
      const reverbWet = ctx.createGain();
      reverbWet.gain.value = micFx.reverb * 0.5;

      // Limiter menjaga penguatan besar tidak clipping.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = micFx.limiter ? -6 : 0;
      limiter.knee.value = micFx.limiter ? 0 : 30;
      limiter.ratio.value = micFx.limiter ? 16 : 1;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;

      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(analyser);
      limiter.connect(destination);
      limiter.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(echoWet);
      echoWet.connect(destination);
      limiter.connect(reverb);
      reverb.connect(reverbWet);
      reverbWet.connect(destination);

      micFx.gain = gain;
      micFx.limiterNode = limiter;
      micFx.echoWet = echoWet;
      micFx.reverbWet = reverbWet;
      micFx.delay = delay;
      mic.ctx = ctx;
      mic.analyser = analyser;
      mic.sendStream = destination.stream;

      const bars = $$("[data-mic-level] span");
      const data = new Uint8Array(analyser.frequencyBinCount);
      const smoothed = new Array(bars.length).fill(0);
      const groups = 16;
      const half = bars.length / 2;
      const perGroup = half / groups;
      const tick = () => {
        if (!mic.analyser) return;
        mic.analyser.getByteFrequencyData(data);
        bars.forEach((bar, index) => {
          // Spektrum dicerminkan dari tengah: rendah di tengah, tinggi di tepi.
          const group = index < half
            ? Math.floor(index / perGroup)
            : groups - 1 - Math.floor((index - half) / perGroup);
          const value = data[group] || 0;
          const side = 1.15 - (group / (groups - 1)) * 0.6;
          const target = Math.min(1, (value / 255) * side * 1.35);
          // Serang cepat, lepas pelan, dengan nilai pecahan agar halus.
          const factor = target > smoothed[index] ? 0.5 : 0.2;
          smoothed[index] += (target - smoothed[index]) * factor;
          bar.style.height = `${(10 + smoothed[index] * 84).toFixed(1)}%`;
        });
        mic.raf = requestAnimationFrame(tick);
      };
      tick();
      updateMicUi("live");
      startMicConnection();
      maybeStartMicLanOffer();
    } catch (error) {
      if (request !== mic.request) return;
      updateMicUi("denied", mediaErrorMessage(error));
      setMicLog(`${error?.name || "Error"}: ${error?.message || mediaErrorMessage(error)}`);
      void refreshPermissions();
    } finally {
      mic.starting = false;
    }
  };

  // AudioContext bisa tertahan sampai ada gestur pengguna (umum di HP).
  document.addEventListener("pointerdown", () => {
    if (mic.ctx?.state === "suspended") mic.ctx.resume().catch(() => {});
  }, { passive: true });

  $("[data-mic-toggle]").addEventListener("click", () => {
    if (!mic.stream) { void startMic(); return; }
    mic.muted = !mic.muted;
    mic.stream.getAudioTracks().forEach((track) => { track.enabled = !mic.muted; });
    updateMicUi(mic.muted ? "muted" : "live");
  });

  $("[data-mic-rec]")?.addEventListener("click", () => {
    const message = camera.settings.captureMode === "photo"
      ? { type: "photo-capture" }
      : { type: "record-toggle" };
    if (lan.open) { lanSend(message); return; }
    if (!micData?.open) return;
    try { micData.send(message); } catch (_) {}
  });

  $$("[data-mic-reconnect]").forEach((button) => button.addEventListener("click", () => {
    const input = $("[data-room-input]");
    const code = normalizeRoomCode(input?.value || "");
    if (code) {
      room.code = code;
      saveRoomCode(code);
      renderRoomUi();
    }
    stopMicPeer();
    stopMic();
    void startMic();
  }));

  /* ------------------------------------------------------------------ */
  /* Halaman Kamera                                                    */
  /* ------------------------------------------------------------------ */
  const RESOLUTIONS = { "720p": [1280, 720], "1080p": [1920, 1080], "4K": [3840, 2160] };
  // Rasio dinyatakan relatif potret; saat HP miring otomatis dibalik.
  // 4:3 dan 16:9 identik dengan 3:4 dan 9:16 setelah orientasi diterapkan.
  const RATIOS = { "9:16": [9, 16], "3:4": [3, 4], "1:1": [1, 1] };
  const LEGACY_RATIOS = { "4:3": "3:4", "16:9": "9:16" };
  const RATIO_STORAGE_KEY = "dpr-ratio";

  // Orientasi file mengikuti posisi HP (tegak = potret, miring = lanskap).
  // Rasio hanya memangkas area kamera di dalam orientasi itu.
  const isDevicePortrait = () => {
    const angle = window.screen?.orientation?.angle;
    if (typeof angle === "number") return angle % 180 === 0;
    const legacy = window.orientation;
    if (typeof legacy === "number") return Math.abs(legacy) % 180 !== 90;
    return true;
  };

  // Ukuran output dari resolusi + rasio, dibalik sesuai orientasi HP.
  const outputSize = () => {
    const [baseW, baseH] = RESOLUTIONS[camera.settings.resolution] || RESOLUTIONS["1080p"];
    const longSide = Math.max(baseW, baseH);
    const shortSide = Math.min(baseW, baseH);
    const portrait = isDevicePortrait();
    const ratio = RATIOS[camera.settings.ratio];
    if (!ratio) {
      return portrait ? [shortSide, longSide] : [longSide, shortSide];
    }
    let [rw, rh] = ratio;
    if (!portrait) [rw, rh] = [rh, rw];
    const aspect = rw / rh;
    if (Math.abs(aspect - 1) < 0.001) return [shortSide, shortSide];
    if (aspect > 1) return [longSide, Math.round(longSide / aspect)];
    return [Math.round(longSide * aspect), longSide];
  };
  const THEME_STORAGE_KEY = "dpr-theme";
  let localMicStream = null;
  let remoteMicConnected = false;

  const renderCameraMicLabel = () => {
    const chip = $("[data-cam-mic]");
    const text = $("[data-cam-mic-text]");
    if (!chip || !text) return;
    const local = camera.settings.audioSource === "local" && !!localMicStream;
    const remote = camera.settings.audioSource === "remote" && remoteMicConnected;
    text.textContent = local ? "MIC LOKAL" : (remote ? "MIC CONNECTED" : "MIC OFF");
    chip.classList.toggle("is-muted", !local && !remote);
    chip.classList.toggle("is-ok", local || remote);
  };

  const stopLocalMic = () => {
    localMicStream?.getTracks().forEach((track) => track.stop());
    localMicStream = null;
    renderCameraMicLabel();
  };

  const startLocalMic = async () => {
    if (localMicStream) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (camera.settings.audioSource !== "local" || activeView !== "camera") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      localMicStream = stream;
      stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => {
        if (localMicStream !== stream) return;
        stopLocalMic();
        setCameraLog("Mic HP ini terputus.");
      }));
      renderCameraMicLabel();
    } catch (error) {
      setCameraLog(mediaErrorMessage(error));
    }
  };

  const applyAudioSource = (source) => {
    const value = source === "local" ? "local" : "remote";
    if (recordSession) stopRecording();
    camera.settings.audioSource = value;
    if (remoteAudio) remoteAudio.muted = value === "local";
    if (value === "local") {
      if (activeView === "camera") void startLocalMic();
    } else {
      stopLocalMic();
    }
    renderCameraMicLabel();
  };

  const camera = {
    stream: null,
    facing: "environment",
    request: 0,
    settings: { resolution: "1080p", fps: "30", format: "webm", bitrate: "128", offset: 0, ratio: "full", theme: "senja", watermark: false, captureMode: "video", audioSource: "remote" },
  };
  const video = $("#recorder-camera");
  const placeholder = $("[data-cam-placeholder]");
  const placeholderText = $("[data-cam-placeholder-text]");
  const guide = $("[data-cam-guide]");

  // Garis panduan area yang akan masuk file saat rasio bukan Fullscreen.
  const updateGuide = () => {
    if (!guide) return;
    const ratio = RATIOS[camera.settings.ratio];
    const stage = $(".cam-stage");
    if (!ratio || activeView !== "camera" || !stage) { guide.hidden = true; return; }
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return;
    let [rw, rh] = ratio;
    if (!isDevicePortrait()) [rw, rh] = [rh, rw];
    let w = width;
    let h = w * rh / rw;
    if (h > height) { h = height; w = h * rw / rh; }
    guide.hidden = false;
    guide.style.width = `${Math.round(w)}px`;
    guide.style.height = `${Math.round(h)}px`;
    guide.style.left = `${Math.round((width - w) / 2)}px`;
    guide.style.top = `${Math.round((height - h) / 2)}px`;
  };

  const loadRatio = () => {
    try {
      let value = localStorage.getItem(RATIO_STORAGE_KEY);
      if (LEGACY_RATIOS[value]) value = LEGACY_RATIOS[value];
      return value === "full" || RATIOS[value] ? value : "full";
    } catch (_) {
      return "full";
    }
  };

  const saveRatio = (value) => {
    try { localStorage.setItem(RATIO_STORAGE_KEY, value); } catch (_) {}
  };

  const applyTheme = (theme) => {
    const value = theme === "dark" ? "dark" : "senja";
    camera.settings.theme = value;
    document.documentElement.dataset.theme = value;
    try { localStorage.setItem(THEME_STORAGE_KEY, value); } catch (_) {}
    $$('[data-group="theme"] button').forEach((button) => {
      button.classList.toggle("is-active", button.dataset.value === value);
    });
  };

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
    stopRecording();
    camera.facing = camera.facing === "environment" ? "user" : "environment";
    stopCamera();
    await startCamera();
  });

  /* Perekaman: video kamera + audio mic HP lawan. */
  let recordTimer = 0;
  let recordStart = 0;
  let recordSession = null;
  const timerEl = $("[data-timer]");
  const timerText = $("[data-timer-text]");
  const recButton = $("[data-rec]");

  const updateCaptureUi = () => {
    const mode = camera.settings.captureMode;
    const photo = mode === "photo";
    $$("[data-capture]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.capture === mode);
    });
    const camRec = $("[data-rec]");
    if (camRec) {
      camRec.classList.toggle("is-photo", photo);
      camRec.setAttribute("aria-label", photo ? "Ambil foto" : (recordSession ? "Berhenti merekam" : "Mulai rekam"));
    }
    const micRec = $("[data-mic-rec]");
    if (micRec) {
      micRec.classList.toggle("is-photo", photo);
      micRec.setAttribute("aria-label", photo ? "Ambil foto" : (micRecording ? "Berhenti merekam" : "Mulai rekam"));
    }
  };

  const setCaptureMode = (mode, broadcast = false) => {
    const value = mode === "photo" ? "photo" : "video";
    if (camera.settings.captureMode === value) { updateCaptureUi(); return; }
    if (recordSession) stopRecording();
    camera.settings.captureMode = value;
    updateCaptureUi();
    if (broadcast) broadcastCaptureState();
  };

  $$("[data-capture]").forEach((button) => button.addEventListener("click", () => {
    const mode = button.dataset.capture;
    if (activeView === "camera") {
      setCaptureMode(mode, true);
    } else if (activeView === "mic") {
      setCaptureMode(mode, false);
      sendMicControl({ type: "capture-mode", mode });
    }
  }));

  const drawCoverFrame = (ctx, source, width, height) => {
    const sw = source.videoWidth || width;
    const sh = source.videoHeight || height;
    const scale = Math.max(width / sw, height / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);
  };

  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  // Simpan blob: di APK lewat bridge MediaStore (Download/DPR), di browser
  // lewat tautan unduhan biasa. Video dikirim bertahap agar hemat memori.
  const saveBlob = async (blob, filename) => {
    const saver = window.AndroidFileSaver;
    if (saver?.startFile && saver?.appendChunk && saver?.finishFile) {
      const token = saver.startFile(filename, blob.type || "application/octet-stream");
      if (!token) { setCameraLog("Gagal menyimpan file ke Download/DPR."); return; }
      const chunkSize = 256 * 1024;
      try {
        for (let offset = 0; offset < blob.size; offset += chunkSize) {
          const chunk = blob.slice(offset, offset + chunkSize);
          const base64 = await blobToBase64(chunk);
          if (!saver.appendChunk(token, base64)) throw new Error("gagal menulis data");
        }
        const result = saver.finishFile(token);
        let info = result;
        try { info = typeof result === "string" ? JSON.parse(result) : result; } catch (_) {}
        if (!info || info.ok === false) throw new Error("gagal menyelesaikan file");
        if (info.saved === false) setCameraLog("Tersimpan di APK; gagal menyalin ke Download/DPR.");
      } catch (error) {
        try { saver.cancelFile?.(token); } catch (_) {}
        setCameraLog("Gagal menyimpan file: " + (error?.message || error));
      }
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };

  const takePhoto = () => {
    if (!camera.stream || video.readyState < 2) { setCameraNotice("Kamera belum siap."); return; }
    const [width, height] = outputSize();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    drawCoverFrame(ctx, video, width, height);
    drawWatermark(ctx, width, height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
      void saveBlob(blob, `dual-phone-photo-${stamp}.jpg`);
      const flash = $("[data-cam-flash]");
      if (flash) {
        flash.classList.remove("is-on");
        void flash.offsetWidth;
        flash.classList.add("is-on");
        setTimeout(() => flash.classList.remove("is-on"), 320);
      }
    }, "image/jpeg", 0.92);
  };

  const formatDuration = (milliseconds) => {
    const total = Math.floor(milliseconds / 1000);
    const hours = String(Math.floor(total / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const seconds = String(total % 60).padStart(2, "0");
    return `${hours}:${minutes}:${seconds}`;
  };

  const mp4Mime = () => {
    const candidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4;codecs=avc1,mp4a",
      "video/mp4",
    ];
    return candidates.find((type) => window.MediaRecorder?.isTypeSupported?.(type)) || "";
  };

  const webmMime = () => {
    const candidates = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    return candidates.find((type) => window.MediaRecorder?.isTypeSupported?.(type)) || "";
  };

  const mimeForFormat = (format) =>
    (format === "mp4" ? mp4Mime() : webmMime()) || webmMime() || mp4Mime();

  /* Offset audio: menunda video agar cocok dengan audio dari HP lawan. */
  let offsetTouched = false;
  const offsetInput = $("[data-offset]");
  const offsetOutput = $("[data-offset-value]");

  const setOffsetValue = (value) => {
    const offset = Math.max(0, Math.min(400, Math.round(Number(value) || 0)));
    camera.settings.offset = offset;
    if (offsetInput) offsetInput.value = String(offset);
    if (offsetOutput) offsetOutput.textContent = `${offset} ms`;
  };

  offsetInput?.addEventListener("input", () => {
    offsetTouched = true;
    setOffsetValue(offsetInput.value);
  });

  /* Lokasi watermark: GPS browser (deteksi BTS tidak tersedia di web). */
  const geo = { watchId: null, position: null, error: "", city: "", cityKey: "", cityPending: false };

  const renderGpsStatus = () => {
    const el = $("[data-gps-status]");
    if (!el) return;
    if (geo.position) el.textContent = `Aktif ±${Math.round(geo.position.accuracy)} m${geo.city ? ` · ${geo.city}` : ""}`;
    else if (geo.error) el.textContent = geo.error;
    else el.textContent = camera.settings.watermark ? "Menunggu GPS…" : "Nonaktif";
  };

  // Nama kota dari koordinat (reverse geocoding), di-cache per ±1 km.
  const resolveCity = async (coords) => {
    if (!coords || geo.cityPending) return;
    const key = `${coords.latitude.toFixed(2)},${coords.longitude.toFixed(2)}`;
    if (key === geo.cityKey) return;
    geo.cityKey = key;
    geo.cityPending = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${coords.latitude}&longitude=${coords.longitude}&localityLanguage=id`;
      const response = await fetch(url, { signal: controller.signal });
      const data = await response.json();
      geo.city = data.city || data.locality || data.principalSubdivision || "";
    } catch (_) {
      geo.city = "";
      geo.cityKey = "";
    } finally {
      clearTimeout(timeout);
      geo.cityPending = false;
      renderGpsStatus();
      tickWatermark();
    }
  };

  const stopGeolocation = () => {
    if (geo.watchId == null) return;
    try { navigator.geolocation.clearWatch(geo.watchId); } catch (_) {}
    geo.watchId = null;
  };

  const startGeolocation = () => {
    if (geo.watchId != null) return;
    if (!("geolocation" in navigator)) { geo.error = "GPS tidak tersedia"; renderGpsStatus(); return; }
    geo.error = "";
    renderGpsStatus();
    geo.watchId = navigator.geolocation.watchPosition(
      (position) => { geo.position = position.coords; geo.error = ""; renderGpsStatus(); void resolveCity(position.coords); },
      (error) => {
        geo.error = error?.code === 1 ? "Izin lokasi ditolak" : "Lokasi tidak tersedia";
        renderGpsStatus();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
  };

  const watermarkToggle = $("[data-watermark]");
  const setWatermark = (enabled) => {
    camera.settings.watermark = Boolean(enabled);
    watermarkToggle?.setAttribute("aria-pressed", String(camera.settings.watermark));
    if (camera.settings.watermark) startGeolocation();
    else { stopGeolocation(); geo.position = null; geo.error = ""; }
    renderGpsStatus();
    renderCameraMeta();
  };
  watermarkToggle?.addEventListener("click", () => setWatermark(!camera.settings.watermark));

  const pad2 = (value) => String(value).padStart(2, "0");
  const formatStamp = (date) =>
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;

  // Label ringkas di bawah ukuran kamera, diambil dari setting aktif.
  let wmClock = 0;
  const tickWatermark = () => {
    if (activeView !== "camera" || !camera.settings.watermark) {
      clearInterval(wmClock);
      wmClock = 0;
      return;
    }
    const el = $("[data-cam-wm-text]");
    if (el) el.textContent = `${geo.city ? `${geo.city} ` : ""}${formatStamp(new Date()).slice(11)}`;
  };
  const renderCameraMeta = () => {
    const setText = (selector, text) => {
      const el = $(selector);
      if (el) el.textContent = text;
    };
    setText("[data-cam-fps]", `${camera.settings.fps} FPS`);
    setText("[data-cam-format]", String(camera.settings.format || "").toUpperCase());
    setText("[data-cam-ratio]", camera.settings.ratio === "full" ? "FULL" : camera.settings.ratio);
    $("[data-cam-wm]")?.classList.toggle("hidden", !camera.settings.watermark);
    if (camera.settings.watermark) {
      tickWatermark();
      if (!wmClock) wmClock = setInterval(tickWatermark, 1000);
    }
  };

  const drawWatermark = (ctx, width, height) => {
    if (!camera.settings.watermark) return;
    const time = formatStamp(new Date()).slice(11);
    const text = geo.city ? `${geo.city} ${time}` : time;
    const fontSize = Math.max(14, Math.round(width * 0.026));
    const pad = Math.round(fontSize * 0.8);
    ctx.save();
    ctx.font = `600 ${fontSize}px Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    // Tanpa kotak: bayangan tipis agar tetap terbaca di atas video.
    ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
    ctx.shadowBlur = Math.round(fontSize * 0.55);
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = "#fff";
    ctx.fillText(text, width / 2, height - pad);
    ctx.restore();
  };

  // Komposisi rekaman: delay offset, orientasi output, dan watermark.
  const createRecordingVideoTrack = (sourceVideo, { delayMs = 0, fps = 30 } = {}) => {
    const srcWidth = sourceVideo.videoWidth || 1280;
    const srcHeight = sourceVideo.videoHeight || 720;
    const [outWidth, outHeight] = outputSize();

    const out = document.createElement("canvas");
    out.width = outWidth;
    out.height = outHeight;
    const outCtx = out.getContext("2d", { alpha: false });

    // Ring buffer dibatasi anggaran memori agar aman di HP.
    const frameBytes = srcWidth * srcHeight * 4;
    const maxFrames = Math.max(1, Math.min(15, Math.floor((80 * 1024 * 1024) / frameBytes)));
    const frames = Math.max(1, Math.min(maxFrames, Math.round((delayMs / 1000) * fps) + 1));
    const ring = Array.from({ length: frames }, () => {
      const canvas = document.createElement("canvas");
      canvas.width = srcWidth;
      canvas.height = srcHeight;
      return { canvas, ctx: canvas.getContext("2d", { alpha: false }) };
    });
    ring.forEach((slot) => {
      try { slot.ctx.drawImage(sourceVideo, 0, 0, srcWidth, srcHeight); } catch (_) {}
    });

    let index = 0;
    let raf = 0;
    let last = 0;
    const step = 1000 / fps;
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      if (now - last < step) return;
      last = now;
      if (sourceVideo.readyState < 2) return;
      ring[index].ctx.drawImage(sourceVideo, 0, 0, srcWidth, srcHeight);
      index = (index + 1) % frames;
      const frame = ring[index].canvas;
      const scale = Math.max(outWidth / srcWidth, outHeight / srcHeight);
      const drawWidth = srcWidth * scale;
      const drawHeight = srcHeight * scale;
      outCtx.drawImage(frame, (outWidth - drawWidth) / 2, (outHeight - drawHeight) / 2, drawWidth, drawHeight);
      drawWatermark(outCtx, outWidth, outHeight);
    };
    raf = requestAnimationFrame(tick);
    const stream = out.captureStream(fps);
    return {
      stream,
      stop: () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((track) => track.stop());
      },
    };
  };

  // Perkiraan offset dari RTT + jitter buffer audio WebRTC.
  const estimateAndApplyOffset = async () => {
    if (offsetTouched || recordSession) return;
    const pc = cameraCall?.peerConnection;
    if (!pc) return;
    let rtt = 0;
    let jitter = 0;
    try {
      const stats = await pc.getStats();
      stats.forEach((report) => {
        if (report.type === "remote-inbound-rtp" && report.kind === "audio" && typeof report.roundTripTime === "number") {
          rtt = Math.max(rtt, report.roundTripTime * 1000);
        }
        if (report.type === "inbound-rtp" && report.kind === "audio" && report.jitterBufferDelay && report.jitterBufferEmittedCount) {
          jitter = Math.max(jitter, (report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000);
        }
      });
    } catch (_) {}
    const estimate = Math.round(Math.min(400, Math.max(0, rtt / 2 + jitter)));
    if (estimate > 0) setOffsetValue(estimate);
  };

  const stopRecording = (discard = false) => {
    const session = recordSession;
    if (!session) return;
    session.discard = discard;
    recordSession = null;
    try { session.recorder.stop(); } catch (_) {}
    clearInterval(recordTimer);
    recordTimer = 0;
    timerEl.classList.add("hidden");
    if (timerText) timerText.textContent = "00:00:00";
    recButton.classList.remove("is-recording");
    broadcastRecordState();
    updateCaptureUi();
  };

  const startRecording = () => {
    if (!window.MediaRecorder) { setCameraLog("Browser tidak mendukung perekaman."); return; }
    if (!camera.stream) { setCameraLog("Kamera belum siap untuk merekam."); return; }
    const audioStream = camera.settings.audioSource === "local" ? localMicStream : remoteAudioStream;
    if (!audioStream) {
      setCameraNotice(camera.settings.audioSource === "local" ? "Mic HP ini belum aktif" : "Mic belum tersambung");
      return;
    }
    const requested = camera.settings.format;
    const mimeType = mimeForFormat(requested);
    if (!mimeType) { setCameraLog("Format rekaman tidak didukung browser."); return; }
    if (requested === "mp4" && !mimeType.startsWith("video/mp4")) {
      setCameraLog("MP4 tidak didukung browser; merekam sebagai WebM.");
    }
    const offset = Number(camera.settings.offset) || 0;
    const composer = createRecordingVideoTrack(video, { delayMs: offset, fps: Number(camera.settings.fps) || 30 });
    const composedTrack = composer.stream.getVideoTracks()[0];
    const videoTrack = composedTrack || camera.stream.getVideoTracks()[0];
    if (!composedTrack) composer.stop();
    const stream = new MediaStream([
      videoTrack,
      ...audioStream.getAudioTracks(),
    ]);
    let recorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 4000000,
        audioBitsPerSecond: (Number(camera.settings.bitrate) || 128) * 1000,
      });
    } catch (error) {
      composer.stop();
      setCameraLog(`Gagal memulai rekaman: ${error?.name || "error"}`);
      return;
    }
    const chunks = [];
    const session = { recorder, chunks, discard: false, cleanup: () => composer.stop() };
    recordSession = session;
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    recorder.onerror = () => setCameraLog("Terjadi error saat merekam.");
    recorder.onstop = () => {
      session.cleanup?.();
      if (session.discard || !chunks.length) return;
      const type = recorder.mimeType || mimeType;
      const extension = type.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(chunks, { type });
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
      void saveBlob(blob, `dual-phone-recording-${stamp}.${extension}`);
      setCameraLog("");
    };
    recorder.start(1000);
    recordStart = Date.now();
    if (timerText) timerText.textContent = "00:00:00";
    timerEl.classList.remove("hidden");
    recButton.classList.add("is-recording");
    recordTimer = setInterval(() => {
      if (timerText) timerText.textContent = formatDuration(Date.now() - recordStart);
    }, 250);
    broadcastRecordState();
    updateCaptureUi();
  };

  recButton.addEventListener("click", () => {
    if (camera.settings.captureMode === "photo") { takePhoto(); return; }
    if (recordSession) { stopRecording(); return; }
    startRecording();
  });

  /* Sheet (pengaturan & ruangan). */
  /* Menu pintasan per kelompok pengaturan (pola Ria-Karaoke):
     daftar berikon di menu utama, tiap item membuka panel sejenis. */
  const connModeLabel = (mode) =>
    mode === "p2p" ? "Wi-Fi Direct" : mode === "lan" ? "LAN" : mode === "auto" ? "Otomatis" : "Internet";
  const renderMenuMeta = () => {
    const set = (key, text) => {
      const el = $(`[data-menu-meta="${key}"]`);
      if (el) el.textContent = text;
    };
    const s = camera.settings;
    set("cam-conn", connModeLabel(connMode));
    set("cam-video", `${s.resolution} · ${s.fps} fps · ${s.ratio === "full" ? "Full" : s.ratio}`);
    set("cam-audio", `${s.audioSource === "local" ? "Mic HP ini" : "Mic lawan"} · ${s.bitrate}k · ${s.offset} ms`);
    set("cam-record", `${String(s.format).toUpperCase()}${s.watermark ? " · Watermark" : ""}`);
    set("cam-display", s.theme === "dark" ? "Dark" : "Senja");
    set("mic-conn", connModeLabel(connMode));
    set("mic-fx", mic.muted ? "Bisu" : `${Math.round(micFx.volume * 100)}%`);
  };
  const camSettingPanels = $$('[data-panel="conn"],[data-panel="video"],[data-panel="audio"],[data-panel="record"],[data-panel="display"]');
  const settingsSheet = $("[data-sheet]");
  const roomSheet = $("[data-room-sheet]");
  const statusSheet = $("[data-status-sheet]");
  const recordingsSheet = $("[data-recordings-sheet]");
  const sheetBackdrop = $("[data-sheet-backdrop]");
  let activeSheet = null;
  const openSheet = (target) => {
    if (!target) return;
    // Hanya satu panel kamera terbuka pada satu waktu.
    [settingsSheet, roomSheet, statusSheet, recordingsSheet, ...camSettingPanels].forEach((sheet) => {
      if (!sheet || sheet === target) return;
      sheet.classList.remove("is-open");
      sheet.inert = true;
      sheet.setAttribute("aria-hidden", "true");
    });
    activeSheet = target;
    target.inert = false;
    target.removeAttribute("aria-hidden");
    target.classList.add("is-open");
    sheetBackdrop.classList.add("is-open");
  };
  const closeSheet = () => {
    const target = activeSheet;
    if (!target) return;
    activeSheet = null;
    target.classList.remove("is-open");
    sheetBackdrop.classList.remove("is-open");
    target.inert = true;
    target.setAttribute("aria-hidden", "true");
  };
  $("[data-settings]").addEventListener("click", () => { renderMenuMeta(); openSheet(settingsSheet); });
  $("[data-sheet-close]").addEventListener("click", closeSheet);
  // Pintasan menu kamera → panel kelompok pengaturan.
  $$("[data-sheet] [data-panel-open]").forEach((button) => {
    button.addEventListener("click", () => openSheet($(`[data-panel="${button.dataset.panelOpen}"]`)));
  });
  $$("[data-settings-back]").forEach((button) => {
    button.addEventListener("click", closeSheet);
  });
  $$("[data-menu-guide]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.closest('[data-view="mic"]')) setMicSheet(false);
      else closeSheet();
      setGuide(true);
    });
  });
  $("[data-room-open]")?.addEventListener("click", () => { renderRoomUi(); openSheet(roomSheet); });
  $("[data-room-close]")?.addEventListener("click", closeSheet);
  $("[data-status-open]")?.addEventListener("click", () => {
    connPrev = { bytes: 0, time: 0 };
    closeSheet();
    openSheet(statusSheet);
    void refreshConnectionDetails();
  });
  $("[data-status-close]")?.addEventListener("click", closeSheet);

  /* Rekaman lokal: file disimpan di APK lalu disalin ke Download/DPR. */
  const formatBytes = (bytes) => {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  };

  const renderRecordings = () => {
    const list = $("[data-recordings-list]");
    if (!list) return;
    let items = [];
    try {
      items = JSON.parse(window.AndroidFileSaver?.listFiles?.() || "[]");
    } catch (_) {
      items = [];
    }
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "qr-hint";
      empty.textContent = "Belum ada rekaman tersimpan.";
      list.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "recording-item";
      row.dataset.id = String(item.id);
      const meta = document.createElement("div");
      meta.className = "recording-meta";
      const title = document.createElement("strong");
      title.textContent = item.name;
      const sub = document.createElement("small");
      sub.textContent = `${formatBytes(item.size)} · ${item.status === "saved" ? "sudah disalin" : "tersimpan di APK"}`;
      meta.append(title, sub);
      const actions = document.createElement("div");
      actions.className = "recording-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.dataset.copy = "";
      copy.textContent = item.status === "saved" ? "Simpan lagi" : "Simpan";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.delete = "";
      remove.textContent = "Hapus";
      actions.append(copy, remove);
      row.append(meta, actions);
      list.appendChild(row);
    });
  };

  $("[data-recordings-open]")?.addEventListener("click", () => {
    renderRecordings();
    openSheet(recordingsSheet);
  });
  $("[data-recordings-close]")?.addEventListener("click", closeSheet);
  $("[data-recordings-list]")?.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const id = Number(button.closest("[data-id]")?.dataset.id);
    const saver = window.AndroidFileSaver;
    if (!id || !saver) return;
    if (button.hasAttribute("data-copy")) saver.copyFile(id);
    if (button.hasAttribute("data-delete")) saver.deleteFile(id);
    renderRecordings();
  });
  sheetBackdrop.addEventListener("click", closeSheet);

  /* Kode ruang & QR. */
  const renderRoomUi = () => {
    $$("[data-room-code], [data-room-chip]").forEach((el) => { el.textContent = room.code || "------"; });
    $$("[data-mic-settings-code]").forEach((el) => { el.textContent = room.code || "–"; });
    const urlEl = $("[data-room-url]");
    if (urlEl) urlEl.textContent = room.code ? roomMicUrl() : "";
    const container = $("[data-room-qr]");
    if (!container || !room.code || !window.qrcode) return;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(roomMicUrl());
      qr.make();
      container.innerHTML = qr.createSvgTag(4, 4);
    } catch (_) {
      container.replaceChildren();
    }
  };

  const ensureRoomCode = () => {
    if (!room.code) {
      room.code = randomCode(ROOM_CODE_LENGTH);
      saveRoomCode(room.code);
    }
    return room.code;
  };

  const regenerateRoomCode = () => {
    room.code = randomCode(ROOM_CODE_LENGTH);
    saveRoomCode(room.code);
    renderRoomUi();
  };

  $("[data-room-copy]")?.addEventListener("click", async () => {
    const button = $("[data-room-copy]");
    try {
      await navigator.clipboard.writeText(room.code);
      button.textContent = "Tersalin";
    } catch (_) {
      button.textContent = "Gagal menyalin";
    }
    setTimeout(() => { button.textContent = "Salin kode"; }, 1600);
  });

  $("[data-room-new]")?.addEventListener("click", () => {
    regenerateRoomCode();
    stopCameraPeer();
    void connectCameraPeer();
    setCameraLog("Kode baru dibuat. HP mic lama harus scan ulang.");
  });

  /* Kode ruang di halaman mic. */
  const roomInput = $("[data-room-input]");
  const roomError = $("[data-room-error]");

  const setRoomError = (text) => {
    if (!roomError) return;
    const label = $("[data-room-error-text]", roomError);
    if (label) label.textContent = text || "";
    roomError.hidden = !text;
  };

  const applyRoomCode = (raw, connect = true) => {
    const code = normalizeRoomCode(raw);
    if (!code) {
      setRoomError("Kode tidak valid. Contoh: X7Q2M9.");
      return false;
    }
    setRoomError("");
    const changed = code !== room.code;
    room.code = code;
    saveRoomCode(code);
    if (roomInput) roomInput.value = code;
    renderRoomUi();
    if (changed) stopMicPeer();
    if (connect) {
      if (mic.stream) void connectMicPeer();
      else void startMic();
    }
    return true;
  };

  roomInput?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    applyRoomCode(roomInput.value);
  });

  /* Panel pengaturan mic. */
  const micSheet = $("[data-mic-sheet]");
  const micStatusSheet = $("[data-mic-status-sheet]");
  const micSheetBackdrop = $("[data-mic-sheet-backdrop]");
  const micSettingPanels = $$('[data-panel="mconn"],[data-panel="mfx"]');
  const setMicSheet = (open, target = micSheet) => {
    [micSheet, micStatusSheet, ...micSettingPanels].forEach((sheet) => {
      if (!sheet) return;
      const show = open && sheet === target;
      sheet.classList.toggle("is-open", show);
      sheet.inert = !show;
      sheet.setAttribute("aria-hidden", String(!show));
    });
    micSheetBackdrop?.classList.toggle("is-open", open);
  };
  $("[data-mic-settings]")?.addEventListener("click", () => { renderMenuMeta(); setMicSheet(true); });
  // Pintasan menu mic → panel kelompok pengaturan.
  $$("[data-mic-sheet] [data-panel-open]").forEach((button) => {
    button.addEventListener("click", () => setMicSheet(true, $(`[data-panel="${button.dataset.panelOpen}"]`)));
  });
  $$("[data-mic-back]").forEach((button) => {
    button.addEventListener("click", () => setMicSheet(false));
  });
  $("[data-mic-status-open]")?.addEventListener("click", () => { connPrev = { bytes: 0, time: 0 }; setMicSheet(true, micStatusSheet); void refreshConnectionDetails(); });
  $("[data-mic-status-close]")?.addEventListener("click", () => setMicSheet(false));
  $("[data-mic-sheet-close]")?.addEventListener("click", () => setMicSheet(false));
  micSheetBackdrop?.addEventListener("click", () => setMicSheet(false));
  $("[data-mic-mute]")?.addEventListener("click", () => {
    $("[data-mic-toggle]")?.click();
  });

  /* Scan QR kamera: BarcodeDetector bila ada, jika tidak jsQR. */
  const scan = { stream: null, timer: 0, detector: null, active: false };
  const scanOverlay = $("[data-scan-overlay]");
  const scanVideo = $("[data-scan-video]");
  const scanText = $("[data-scan-text]");
  const scanButton = $("[data-room-scan]");
  const scanCanvas = document.createElement("canvas");
  const scanCtx = scanCanvas.getContext("2d", { willReadFrequently: true });

  const stopScan = () => {
    clearTimeout(scan.timer);
    scan.timer = 0;
    scan.active = false;
    scan.detector = null;
    scan.stream?.getTracks().forEach((track) => track.stop());
    scan.stream = null;
    if (scanVideo) { scanVideo.pause?.(); scanVideo.srcObject = null; }
    scanOverlay?.classList.add("hidden");
  };

  const detectWithJsQr = () => {
    if (!window.jsQR || !scanVideo || scanVideo.readyState < 2) return "";
    const width = scanVideo.videoWidth;
    const height = scanVideo.videoHeight;
    if (!width || !height) return "";
    // Batasi ukuran agar jsQR tetap ringan di video resolusi tinggi.
    const scale = Math.min(1, 640 / width);
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    scanCanvas.width = w;
    scanCanvas.height = h;
    scanCtx.drawImage(scanVideo, 0, 0, w, h);
    const image = scanCtx.getImageData(0, 0, w, h);
    return window.jsQR(image.data, w, h, { inversionAttempts: "dontInvert" })?.data || "";
  };

  const startScan = async () => {
    if (!("BarcodeDetector" in window) && !window.jsQR) {
      setRoomError("Scan QR tidak didukung browser ini. Ketik kode manual.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setRoomError("Kamera tidak tersedia untuk scan QR.");
      return;
    }
    try {
      const detector = "BarcodeDetector" in window ? new BarcodeDetector({ formats: ["qr_code"] }) : null;
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      scan.detector = detector;
      scan.active = true;
      scan.stream = stream;
      scanOverlay.classList.remove("hidden");
      scanVideo.srcObject = stream;
      await scanVideo.play().catch(() => {});
      if (scanText) scanText.textContent = "Arahkan ke QR code di HP kamera…";
      const tick = async () => {
        if (!scan.active) return;
        let raw = "";
        try {
          if (scan.detector) {
            const codes = await scan.detector.detect(scanVideo);
            raw = codes?.[0]?.rawValue || "";
          } else {
            raw = detectWithJsQr();
          }
        } catch (_) {}
        const code = normalizeRoomCode(raw);
        if (code) {
          stopScan();
          const target = parseLanTarget(raw);
          if (target && connMode !== "p2p") saveConnMode("lan");
          applyRoomCode(code);
          if (target && lanBridge()) {
            try { settle(lanBridge().connect(target.host, target.port)); } catch (_) {}
            setMicLog(`Menyambung ke ${target.host}:${target.port}…`);
          }
          return;
        }
        scan.timer = setTimeout(tick, 250);
      };
      tick();
    } catch (error) {
      stopScan();
      setRoomError(mediaErrorMessage(error));
    }
  };

  if (scanButton) {
    if ("BarcodeDetector" in window || window.jsQR) {
      scanButton.addEventListener("click", () => void startScan());
      // Pintasan Scan QR di menu pengaturan mic.
      $("[data-menu-scan]")?.addEventListener("click", () => { setMicSheet(false); void startScan(); });
    } else {
      scanButton.hidden = true;
      const scanMenuItem = $("[data-menu-scan]");
      if (scanMenuItem) scanMenuItem.hidden = true;
    }
  }
  $("[data-scan-close]")?.addEventListener("click", stopScan);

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
      if (key === "ratio") { saveRatio(value); updateGuide(); }
      if (key === "theme") applyTheme(value);
      if (key === "audioSource") applyAudioSource(value);
      if ((key === "resolution" || key === "fps") && camera.stream && !recordSession) {
        stopCamera();
        void startCamera();
      }
      renderCameraMeta();
      renderMenuMeta();
    });
  });

  setOffsetValue(camera.settings.offset);
  renderGpsStatus();
  renderRoomUi();

  camera.settings.ratio = loadRatio();
  $$('[data-group="ratio"] button').forEach((button) => {
    button.classList.toggle("is-active", button.dataset.value === camera.settings.ratio);
  });
  try { applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || "senja"); } catch (_) { applyTheme("senja"); }
  renderMenuMeta();
  window.addEventListener("resize", updateGuide);
  window.addEventListener("orientationchange", updateGuide);
  window.screen?.orientation?.addEventListener?.("change", updateGuide);
  void refreshPermissions();

  // QR berisi URL halaman mic; kalau dibuka dengan ?cam=... (dan ?lan=IP:PORT),
  // langsung masuk mode mic dan menyambung ke server LAN kamera.
  const initialParams = new URLSearchParams(location.search);
  const initialCode = normalizeRoomCode(initialParams.get(ROOM_PARAM));
  const initialLan = parseLanTarget(initialParams.get("lan"));
  if (initialLan) saveConnMode("lan");
  if (initialCode) {
    room.code = initialCode;
    saveRoomCode(initialCode);
    if (roomInput) roomInput.value = initialCode;
    showView("mic");
  }
  if (initialLan && lanBridge()) {
    try { settle(lanBridge().connect(initialLan.host, initialLan.port)); } catch (_) {}
    setMicLog(`Menyambung ke ${initialLan.host}:${initialLan.port}…`);
  }

  // Format default mengikuti dukungan browser: MP4 bila tersedia, jika tidak WebM.
  if (mp4Mime()) {
    camera.settings.format = "mp4";
    const formatGroup = $('[data-group="format"]');
    $$("button", formatGroup).forEach((button) => {
      button.classList.toggle("is-active", button.dataset.value === "mp4");
    });
  } else {
    const mp4Button = $('[data-group="format"] button[data-value="mp4"]');
    if (mp4Button) {
      mp4Button.disabled = true;
      mp4Button.title = "MP4 tidak didukung browser ini";
    }
  }

  /* Detail koneksi di panel setting kamera & mic. */
  const connRoots = { camera: $("[data-status-sheet]"), mic: $("[data-mic-status-sheet]") };
  let connPrev = { bytes: 0, time: 0 };

  const audioStats = async (pc) => {
    const out = { rtt: null, jitter: null, loss: null, bitrate: null };
    if (!pc?.getStats) return out;
    try {
      const stats = await pc.getStats();
      let bytes = 0;
      let loss = 0;
      let hasLoss = false;
      stats.forEach((report) => {
        if (report.type === "candidate-pair" && (report.nominated || report.selected) && typeof report.currentRoundTripTime === "number") {
          out.rtt = report.currentRoundTripTime * 1000;
        }
        if (report.type === "remote-inbound-rtp" && report.kind === "audio") {
          if (out.rtt == null && typeof report.roundTripTime === "number") out.rtt = report.roundTripTime * 1000;
          if (typeof report.packetsLost === "number") { loss += report.packetsLost; hasLoss = true; }
        }
        if (report.type === "inbound-rtp" && report.kind === "audio") {
          if (typeof report.jitter === "number") out.jitter = report.jitter * 1000;
          if (typeof report.packetsLost === "number") { loss += report.packetsLost; hasLoss = true; }
          bytes += report.bytesReceived || 0;
        }
        if (report.type === "outbound-rtp" && report.kind === "audio") bytes += report.bytesSent || 0;
      });
      if (hasLoss) out.loss = loss;
      const now = performance.now();
      if (connPrev.time && now > connPrev.time && bytes >= connPrev.bytes) {
        out.bitrate = ((bytes - connPrev.bytes) * 8) / ((now - connPrev.time) / 1000) / 1000;
      }
      connPrev = { bytes, time: now };
    } catch (_) {}
    return out;
  };

  const setFields = (root, values) => {
    if (!root) return;
    Object.entries(values).forEach(([key, value]) => {
      const el = root.querySelector(`[data-field="${key}"]`);
      if (el) el.textContent = value;
    });
  };

  const ms = (value) => (value == null ? "–" : `${Math.round(value)} ms`);

  const refreshConnectionDetails = async () => {
    if (activeView === "camera" && connRoots.camera?.classList.contains("is-open")) {
      const stats = await audioStats(cameraCall?.peerConnection);
      setFields(connRoots.camera, {
        room: room.code || "–",
        peer: room.code ? cameraPeerIdFor(room.code) : "–",
        mode: connMode === "p2p" ? "Wi-Fi Direct" : (connMode === "lan" ? "LAN" : (connMode === "auto" ? "Otomatis" : "Internet")),
        mic: camera.settings.audioSource === "local"
          ? (localMicStream ? "Lokal" : "Lokal (nonaktif)")
          : (remoteAudioStream ? "Terhubung" : "Belum terhubung"),
        path: $("[data-cam-path]")?.textContent || "–",
        rtp: `${ms(stats.rtt)} · ${ms(stats.jitter)}`,
        stream: `${stats.loss == null ? "–" : stats.loss} · ${stats.bitrate == null ? "–" : `${Math.round(stats.bitrate)} kbps`}`,
        control: (cameraData?.open || lan.open) ? "Aktif" : "Tidak",
      });
    } else if (activeView === "mic" && connRoots.mic?.classList.contains("is-open")) {
      const stats = await audioStats(micCall?.peerConnection);
      setFields(connRoots.mic, {
        peer: micPeer?.id || "–",
        camera: $("[data-mic-conn-text]")?.textContent || "–",
        mode: connMode === "p2p" ? "Wi-Fi Direct" : (connMode === "lan" ? "LAN" : (connMode === "auto" ? "Otomatis" : "Internet")),
        path: $("[data-mic-path]")?.textContent || "–",
        rtp: `${ms(stats.rtt)} · ${ms(stats.jitter)}`,
        stream: `${stats.loss == null ? "–" : stats.loss} · ${stats.bitrate == null ? "–" : `${Math.round(stats.bitrate)} kbps`}`,
        control: (micData?.open || lan.open) ? "Aktif" : "Tidak",
      });
    }
  };
  setInterval(() => { void refreshConnectionDetails(); }, 1500);

  if (window.AndroidFileSaver?.listFiles) $("[data-recordings-open]")?.removeAttribute("hidden");
  renderCameraMeta();
  updateCaptureUi();
  applyAudioSource(camera.settings.audioSource);
  setMicVolume(savedFx.volume);
  setMicEcho(savedFx.echo);
  setMicReverb(savedFx.reverb);
  setMicAgc(savedFx.agc);
  setMicLimiter(savedFx.limiter);
})();
