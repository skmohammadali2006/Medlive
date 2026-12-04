// Medlive audio-only WebRTC client for Dioxus WebView.
// The Rust host sends a JSON config object over the Eval message channel.
// No camera API or video track is created anywhere in this script.

const cfg = JSON.parse(await dioxus.recv());
const emit = (type, detail = {}) => {
  try { dioxus.send(JSON.stringify({ type, ...detail })); } catch (_) {}
};
const endpoint = cfg.endpoint;
const headers = {
  "apikey": cfg.publishableKey,
  "Authorization": `Bearer ${cfg.accessToken}`,
  "Content-Type": "application/json",
};
const call = cfg.call;
const sessionId = call.id;
const roomId = call.room_id;
const consultationId = call.consultation_id;
let pc = null;
let localStream = null;
let remoteStream = null;
let isMuted = false;
let pollCursor = 0;
let stopped = false;
let pendingIce = [];
let remoteDescriptionReady = false;
let localAudioElement = null;
let pollTask = null;
let commandTask = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
const MAX_ICE_RESTARTS = 3;
let transcriptEnabled = cfg.transcriptEnabled !== false;
let transcriptLanguage = ["en", "bn", "hi", "auto"].includes(cfg.languageMode) ? cfg.languageMode : "auto";
let transcriptEndpoint = cfg.transcriptEndpoint || "";
let txTimer = null;
let txContext = null;
let txRecorder = null;
let txChunks = [];
let txWindowStartMs = Date.now();
let txHasSpeech = false;
let txLastSpeechMs = 0;

function audioElement() {
  if (!localAudioElement) {
    localAudioElement = document.createElement("audio");
    localAudioElement.autoplay = true;
    localAudioElement.playsInline = true;
    localAudioElement.setAttribute("playsinline", "true");
    localAudioElement.style.display = "none";
    document.body.appendChild(localAudioElement);
  }
  return localAudioElement;
}

async function broker(payload) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({ session_id: sessionId, room_id: roomId, ...payload }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Audio service error (${response.status})`);
  return body;
}

async function sendSignal(signal_type, payload) {
  await broker({ action: "signal", signal_type, payload });
}

async function flushPendingIce() {
  if (!remoteDescriptionReady || !pc) return;
  const items = pendingIce;
  pendingIce = [];
  for (const candidate of items) {
    try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
    catch (error) { emit("warning", { message: "An audio network candidate could not be applied." }); }
  }
}

async function handleSignal(signal) {
  const type = signal.signal_type;
  const payload = signal.payload || {};
  if (!pc) return;

  if (type === "offer" && cfg.role === "answerer") {
    if (pc.signalingState !== "stable") return;
    await pc.setRemoteDescription(new RTCSessionDescription(payload));
    remoteDescriptionReady = true;
    await flushPendingIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendSignal("answer", pc.localDescription.toJSON());
    emit("status", { status: "answer-sent" });
  } else if (type === "answer" && cfg.role === "initiator") {
    if (pc.signalingState !== "have-local-offer") return;
    await pc.setRemoteDescription(new RTCSessionDescription(payload));
    remoteDescriptionReady = true;
    await flushPendingIce();
    emit("status", { status: "remote-answer-received" });
  } else if (type === "ice-candidate" && payload.candidate) {
    if (!remoteDescriptionReady) pendingIce.push(payload);
    else {
      try { await pc.addIceCandidate(new RTCIceCandidate(payload)); }
      catch (_) { emit("warning", { message: "An audio network candidate was rejected." }); }
    }
  } else if (type === "peer-state") {
    if (payload.state === "ended" || payload.state === "failed") {
      await cleanup(payload.state, false);
    }
  }
}

async function restartIce() {
  if (stopped || !pc || cfg.role !== "initiator") return;
  if (reconnectAttempts >= MAX_ICE_RESTARTS) {
    emit("warning", { message: "The audio connection could not recover. End the call and try again on a stable network." });
    return;
  }
  if (pc.signalingState !== "stable") {
    scheduleIceRestart(1800);
    return;
  }
  reconnectAttempts += 1;
  try {
    emit("status", { status: "reconnecting" });
    pc.restartIce();
    const offer = await pc.createOffer({ iceRestart: true });
    await pc.setLocalDescription(offer);
    await sendSignal("offer", pc.localDescription.toJSON());
  } catch (error) {
    emit("warning", { message: error.message || "The audio network restart failed." });
    scheduleIceRestart(2500);
  }
}

function scheduleIceRestart(delay = 1800) {
  if (stopped || reconnectTimer || cfg.role !== "initiator") return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (!stopped && pc && ["disconnected", "failed"].includes(pc.iceConnectionState)) {
      await restartIce();
    }
  }, delay);
}

async function pollSignals() {
  let fastPolls = 0;
  while (!stopped) {
    try {
      const result = await broker({ action: "poll", after_sequence: pollCursor });
      if (result.call_expired) {
        await cleanup("failed", false);
        return;
      }
      for (const signal of result.signals || []) {
        if (Number.isSafeInteger(signal.sequence)) pollCursor = Math.max(pollCursor, signal.sequence);
        await handleSignal(signal);
      }
    } catch (error) {
      emit("warning", { message: error.message || "Audio signaling temporarily unavailable." });
    }
    const connected = pc && pc.connectionState === "connected";
    const interval = connected || fastPolls >= 28 ? 1000 : 350;
    fastPolls += 1;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

async function uploadSpeechBlob(blob, mimeType, startedAtMs) {
  if (!transcriptEndpoint || !blob || blob.size < 1400) return;
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error("read failed"));
      reader.readAsDataURL(blob);
    });
    if (!base64 || base64.length < 200) return;
    const response = await fetch(transcriptEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "transcribe-chunk",
        consultation_id: consultationId,
        call_session_id: sessionId,
        audio_base64: base64,
        mime_type: mimeType,
        language_mode: transcriptLanguage,
        started_at_ms: startedAtMs,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (body && body.segment) {
      emit("transcript-segment", { segment: body.segment });
    }
  } catch (_) {}
}

function pickSupportedRecorderMime() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const m of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch (_) {}
  }
  return "";
}

function startTranscriptRecorderCycle(stream) {
  if (stopped || !transcriptEnabled || !transcriptEndpoint || typeof MediaRecorder === "undefined") return;
  const mime = pickSupportedRecorderMime();
  if (!mime) return;
  try {
    txChunks = [];
    txWindowStartMs = Date.now();
    txHasSpeech = false;
    txLastSpeechMs = 0;
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) txChunks.push(ev.data);
    };
    recorder.onstop = () => {
      const shouldUpload = txHasSpeech && !isMuted && txChunks.length > 0;
      const chunks = txChunks;
      const startMs = txWindowStartMs;
      txChunks = [];
      if (shouldUpload) {
        const blob = new Blob(chunks, { type: mime });
        uploadSpeechBlob(blob, mime, startMs);
      }
      if (!stopped && transcriptEnabled && localStream) {
        startTranscriptRecorderCycle(localStream);
      }
    };
    recorder.start(500);
    txRecorder = recorder;
  } catch (_) {}
}

function stopTranscriptMonitor() {
  if (txTimer) {
    clearInterval(txTimer);
    txTimer = null;
  }
  try {
    if (txRecorder && txRecorder.state !== "inactive") txRecorder.stop();
  } catch (_) {}
  txRecorder = null;
  try { txContext?.close(); } catch (_) {}
  txContext = null;
}

function startTranscriptMonitor(stream) {
  if (!transcriptEndpoint || typeof MediaRecorder === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let analyser = null;
    let dataBuf = null;
    if (AudioCtx) {
      txContext = new AudioCtx();
      if (txContext.state === "suspended") txContext.resume().catch(() => {});
      const src = txContext.createMediaStreamSource(stream);
      analyser = txContext.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      dataBuf = new Uint8Array(analyser.fftSize);
    }
    if (transcriptEnabled) {
      startTranscriptRecorderCycle(stream);
    }
    txTimer = setInterval(() => {
      if (stopped || !transcriptEnabled || isMuted) return;
      const now = Date.now();
      if (analyser && dataBuf) {
        analyser.getByteTimeDomainData(dataBuf);
        let sumSq = 0;
        for (let i = 0; i < dataBuf.length; i++) {
          const norm = (dataBuf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / dataBuf.length);
        if (rms > 0.015) {
          txHasSpeech = true;
          txLastSpeechMs = now;
        }
      } else {
        txHasSpeech = true;
        txLastSpeechMs = now;
      }

      if (txRecorder && txRecorder.state === "recording") {
        const elapsed = now - txWindowStartMs;
        const quietMs = txLastSpeechMs > 0 ? now - txLastSpeechMs : 0;
        const endOfUtterance = txHasSpeech && elapsed >= 1700 && quietMs >= 950;
        const maxWindowReached = elapsed >= 4800;
        if (endOfUtterance || maxWindowReached) {
          if (!txHasSpeech) {
            // Discard pure silence window cleanly without uploading
            txWindowStartMs = now;
          }
          try { txRecorder.stop(); } catch (_) {}
        }
      }
    }, 180);
  } catch (_) {}
}

async function cleanup(finalState, notifyPeer = true) {
  if (stopped) return;
  stopped = true;
  stopTranscriptMonitor();
  try {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (notifyPeer) {
      await broker({ action: finalState === "failed" ? "fail" : "end" });
    }
  } catch (_) {}
  try { pc?.close(); } catch (_) {}
  pc = null;
  for (const track of localStream?.getTracks?.() || []) track.stop();
  localStream = null;
  if (localAudioElement) {
    localAudioElement.pause();
    localAudioElement.srcObject = null;
    localAudioElement.remove();
    localAudioElement = null;
  }
  emit("ended", { status: finalState });
}

async function start() {
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      throw new Error("This WebView does not support microphone WebRTC. Update the app WebView and try again.");
    }
    emit("status", { status: "requesting-microphone" });

    // Explicitly audio-only. The app never requests camera access.
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    if (!Array.isArray(cfg.iceServers) || cfg.iceServers.length === 0) {
      throw new Error("The audio relay configuration is missing. Check TURN setup.");
    }
    pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
    remoteStream = new MediaStream();
    audioElement().srcObject = remoteStream;

    for (const track of localStream.getAudioTracks()) {
      pc.addTrack(track, localStream);
    }

    pc.ontrack = async event => {
      for (const track of event.streams?.[0]?.getAudioTracks?.() || [event.track]) {
        if (!remoteStream.getTracks().some(t => t.id === track.id)) remoteStream.addTrack(track);
      }
      try { await audioElement().play(); }
      catch (_) { emit("warning", { message: "Tap the call audio button once to enable speaker playback." }); }
      emit("status", { status: "remote-audio-connected" });
    };

    pc.onicecandidate = event => {
      if (event.candidate) {
        sendSignal("ice-candidate", event.candidate.toJSON()).catch(error => {
          emit("warning", { message: error.message || "Could not send an audio network candidate." });
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc?.connectionState || "closed";
      emit("connection", { state });
      if (state === "connected") {
        reconnectAttempts = 0;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
        emit("status", { status: "connected" });
      }
      if (state === "failed" || state === "disconnected") {
        emit("warning", { message: state === "failed" ? "Audio connection failed. Attempting an ICE restart." : "Audio connection interrupted. Attempting to reconnect." });
        scheduleIceRestart(state === "failed" ? 600 : 1800);
      }
      if (state === "closed") emit("status", { status: "closed" });
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc?.iceConnectionState || "closed";
      emit("ice", { state });
      if (state === "connected" || state === "completed") {
        reconnectAttempts = 0;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
      } else if (state === "failed") {
        scheduleIceRestart(600);
      } else if (state === "disconnected") {
        scheduleIceRestart(1800);
      }
    };

    // Start receiving signals before sending an offer.
    pollTask = pollSignals();
    startTranscriptMonitor(localStream);

    if (cfg.role === "initiator") {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal("offer", pc.localDescription.toJSON());
      emit("status", { status: "offer-sent" });
    } else {
      emit("status", { status: "waiting-for-offer" });
    }

    emit("ready", { role: cfg.role });
    commandTask = (async () => {
      while (!stopped) {
        let command;
        try { command = await dioxus.recv(); } catch (_) { break; }
        if (!command || typeof command !== "object") continue;
        if (command.type === "mute") {
          isMuted = !!command.value;
          for (const track of localStream?.getAudioTracks?.() || []) track.enabled = !isMuted;
          emit("muted", { value: isMuted });
        } else if (command.type === "hangup") {
          await cleanup("ended", true);
          break;
        } else if (command.type === "speaker") {
          try {
            audioElement().volume = command.value ? 1 : 0.35;
            await audioElement().play();
          } catch (_) {}
        }
      }
    })();
  } catch (error) {
    emit("error", { message: error.message || "Could not start the audio call." });
    await cleanup("failed", true);
  }
}

window.medliveAudio = {
  mute(value) {
    isMuted = !!value;
    for (const track of localStream?.getAudioTracks?.() || []) track.enabled = !isMuted;
    emit("muted", { value: isMuted });
  },
  async hangup() { await cleanup("ended", true); },
  async speaker(value) {
    try {
      audioElement().volume = value ? 1 : 0.35;
      await audioElement().play();
    } catch (_) {}
  },
  setTranscriptLanguage(lang) {
    if (["en", "bn", "hi", "auto"].includes(lang)) {
      transcriptLanguage = lang;
    }
  },
  setTranscriptEnabled(enabled) {
    transcriptEnabled = !!enabled;
    if (!transcriptEnabled && txRecorder && txRecorder.state !== "inactive") {
      try { txRecorder.stop(); } catch (_) {}
    } else if (transcriptEnabled && localStream && (!txRecorder || txRecorder.state === "inactive")) {
      startTranscriptRecorderCycle(localStream);
    }
  },
};

await start();
