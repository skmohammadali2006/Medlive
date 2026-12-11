// Medlive audio-only WebRTC client for Dioxus WebView.
// The Rust host sends a JSON config object over the Eval message channel.
// No camera API or video track is created anywhere in this script.

const cfg = JSON.parse(await dioxus.recv());
const emit = (type, detail = {}) => {
  try { dioxus.send(JSON.stringify({ type, ...detail })); } catch (_) {}
};
const endpoint = cfg.endpoint;
let accessToken = typeof cfg.accessToken === "string" ? cfg.accessToken : "";
const headers = {
  "apikey": cfg.publishableKey,
  "Authorization": `Bearer ${accessToken}`,
  "Content-Type": "application/json",
};

function updateAccessToken(nextToken) {
  const token = typeof nextToken === "string" ? nextToken.trim() : "";
  if (token.length < 20 || token.length > 8192) return false;
  accessToken = token;
  headers.Authorization = `Bearer ${accessToken}`;
  emit("auth-updated", {});
  return true;
}
const call = cfg.call;
const sessionId = call.id;
const roomId = call.room_id;
const consultationId = call.consultation_id;
let pc = null;
let localStream = null;
let remoteStream = null;
let isMuted = false;
let isSpeaker = true;
let pollCursor = 0;
let stopped = false;
let pendingIce = [];
let remoteDescriptionReady = false;
let localAudioElement = null;
let pollTask = null;
let commandTask = null;
let reconnectTimer = null;
let diagTimer = null;
let reconnectAttempts = 0;
const MAX_ICE_RESTARTS = 3;
let relayFallbackAttempted = false;
let oneWaySeconds = 0;

let transcriptEnabled = window.__medlivePendingTxConfig?.enabled ?? (cfg.transcriptEnabled !== false);
let transcriptLanguage = ["en", "bn", "hi", "auto"].includes(window.__medlivePendingTxConfig?.language)
  ? window.__medlivePendingTxConfig.language
  : (["en", "bn", "hi", "auto"].includes(cfg.languageMode) ? cfg.languageMode : "auto");
let transcriptEndpoint = cfg.transcriptEndpoint || "";
let txContext = null;
let txOwnsContext = false;
let txProcessor = null;
let txSource = null;
let txZeroGain = null;
let txFallbackRecorder = null;
let txFallbackChunks = [];
let txFallbackStopTimer = null;
let txStream = null;
let txRecorderStream = null;
let txVoicedFrames = 0;
let txWatchdogTimer = null;
let txSilentSinceMs = 0;
let txSpeechChunks = [];
let txPreRoll = [];
let txSpeechActive = false;
let txWindowStartMs = 0;
let txLastSpeechMs = 0;
let txWarnedConfig = false;
let txLatestRms = 0;
let txUploads = 0;
let txSaved = 0;
let txLastOutcome = "idle";
let txUsingRecorder = false;
let txPcmFramesSeen = 0;
let txPcmNonZeroFrames = 0;
let txRecorderPeakRms = 0;
let txRecorderVoicedHits = 0;
const pendingTranscriptUploads = new Set();
function trackTranscriptUpload(uploadPromise) {
  const tracked = Promise.resolve(uploadPromise).finally(() => pendingTranscriptUploads.delete(tracked));
  pendingTranscriptUploads.add(tracked);
  return tracked;
}
let txCallConnected = cfg.role === "answerer" || call.status === "connected";
let unlockHandler = null;

function audioElement() {
  if (!localAudioElement) {
    localAudioElement = document.createElement("audio");
    localAudioElement.autoplay = true;
    localAudioElement.playsInline = true;
    localAudioElement.muted = false;
    localAudioElement.volume = isSpeaker ? 1.0 : 0.7;
    localAudioElement.setAttribute("playsinline", "true");
    // Keep element renderable on Android WebView (display:none can stall audio output).
    localAudioElement.style.position = "fixed";
    localAudioElement.style.left = "-9999px";
    localAudioElement.style.top = "-9999px";
    localAudioElement.style.width = "1px";
    localAudioElement.style.height = "1px";
    localAudioElement.style.opacity = "0.01";
    localAudioElement.style.pointerEvents = "none";
    document.body.appendChild(localAudioElement);
  }
  return localAudioElement;
}

async function ensureRemotePlayback() {
  const el = audioElement();
  if (!el.srcObject && remoteStream && remoteStream.getAudioTracks().length > 0) {
    el.srcObject = remoteStream;
  }
  el.muted = false;
  el.volume = isSpeaker ? 1.0 : 0.7;
  if (el.srcObject) {
    await el.play();
  }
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
    catch (_) {}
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
      catch (_) {}
    }
  } else if (type === "peer-state") {
    if (payload.state === "ended" || payload.state === "failed") {
      await cleanup(payload.state, false);
    }
  }
}

async function restartIce(forceRelay = false) {
  if (stopped || !pc || cfg.role !== "initiator") return;
  if (reconnectAttempts >= MAX_ICE_RESTARTS && !forceRelay) {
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
    if (forceRelay && typeof pc.setConfiguration === "function") {
      try {
        pc.setConfiguration({ iceServers: cfg.iceServers, iceTransportPolicy: "relay" });
      } catch (_) {}
    }
    pc.restartIce();
    const offer = await pc.createOffer({ iceRestart: true, offerToReceiveAudio: true });
    await pc.setLocalDescription(offer);
    await sendSignal("offer", pc.localDescription.toJSON());
  } catch (error) {
    scheduleIceRestart(2500);
  }
}

function scheduleIceRestart(delay = 1800) {
  if (stopped || reconnectTimer || cfg.role !== "initiator") return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (!stopped && pc && ["disconnected", "failed"].includes(pc.iceConnectionState)) {
      await restartIce(false);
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
        // A signal is acknowledged only after its SDP/ICE handler completes.
        // On handler failure the current cursor remains unchanged, so the next
        // poll returns the failed signal for retry instead of losing the call.
        await handleSignal(signal);
        if (Number.isSafeInteger(signal.sequence)) {
          pollCursor = Math.max(pollCursor, signal.sequence);
        }
      }
    } catch (error) {
      emit("warning", { message: error.message || "Audio signaling temporarily unavailable." });
    }
    const connected = pc && pc.connectionState === "connected";
    const interval = connected || fastPolls >= 35 ? 900 : 130;
    fastPolls += 1;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

function encodeWav16k(floatChunks, inputRate) {
  let totalLen = 0;
  for (const c of floatChunks) totalLen += c.length;
  if (totalLen === 0) return null;

  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of floatChunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const targetRate = 16000;
  const ratio = Math.max(1, inputRate / targetRate);
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const buffer = new ArrayBuffer(44 + outLen * 2);
  const view = new DataView(buffer);

  const writeStr = (pos, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + outLen * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, outLen * 2, true);

  let pos = 44;
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j++) acc += merged[j];
    const sample = Math.max(-1, Math.min(1, acc / (end - start)));
    view.setInt16(pos, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    pos += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function uploadSpeechBlob(blob, mimeType, startedAtMs) {
  if (!transcriptEndpoint || !blob || blob.size < 350) return;
  if (!txCallConnected) {
    txLastOutcome = "wait-connect";
    return;
  }
  try {
    txUploads += 1;
    txLastOutcome = "uploading";
    if (txSaved === 0) {
      emit("tx-status", { message: `Transcribing speech clip #${txUploads}…` });
    }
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
    if (!base64 || base64.length < 100) return;
    const response = await fetch(transcriptEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "transcribe-chunk",
        consultation_id: consultationId,
        call_session_id: sessionId,
        audio_base64: base64,
        mime_type: mimeType.split(";")[0],
        language_mode: transcriptLanguage,
        started_at_ms: startedAtMs,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      txLastOutcome = `err-${response.status}`;
      if (response.status === 409 && txSaved === 0) {
        emit("tx-status", { message: "Waiting for call audio to connect…" });
      } else {
        emit("tx-status", { message: body.error || `Live transcript unavailable (${response.status})` });
      }
      return;
    }
    if (body && body.configured === false) {
      txLastOutcome = "no-gemini-key";
      emit("tx-status", { message: "Add GEMINI_API_KEY secret in Doctor Supabase to activate live transcription." });
      return;
    }
    if (body && body.error_reason) {
      txLastOutcome = String(body.error_reason);
      emit("tx-status", { message: `Transcript status: ${body.error_reason}` });
      return;
    }
    if (body && body.segment) {
      txSaved += 1;
      txLastOutcome = "saved";
      emit("tx-status", { message: "" });
      emit("transcript-segment", { segment: body.segment });
    } else {
      txLastOutcome = "silence";
      if (txSaved === 0) {
        emit("tx-status", { message: "Listening — speak clearly to transcribe." });
      }
    }
  } catch (_) {
    txLastOutcome = "net-err";
    emit("tx-status", { message: "Live transcript network error — retrying automatically." });
  }
}

function flushSpeechBuffer(force = false) {
  if (!txSpeechChunks.length) {
    txSpeechActive = false;
    return;
  }
  const chunks = txSpeechChunks;
  const startedAtMs = txWindowStartMs || Date.now();
  const inputRate = txContext?.sampleRate || 48000;
  txSpeechChunks = [];
  txSpeechActive = false;
  txWindowStartMs = 0;

  let samples = 0;
  for (const c of chunks) samples += c.length;
  if (!force && samples < Math.floor(inputRate * 0.6)) return;
  if (force && samples < Math.floor(inputRate * 0.4)) return;

  const wavBlob = encodeWav16k(chunks, inputRate);
  if (wavBlob) {
    trackTranscriptUpload(uploadSpeechBlob(wavBlob, "audio/wav", startedAtMs));
  }
}

function pickSupportedRecorderMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch (_) {}
  }
  return "";
}

function cloneTranscriptStream(source) {
  if (!source) return null;
  try {
    if (typeof source.clone === "function") {
      const cloned = source.clone();
      if (cloned && cloned !== source) return cloned;
    }
  } catch (_) {}
  try {
    const tracks = source.getTracks?.() || [];
    if (!tracks.length || tracks.some((track) => typeof track.clone !== "function")) return null;
    const clonedTracks = tracks.map((track) => track.clone());
    if (clonedTracks.some((track) => !track || tracks.includes(track))) {
      for (const track of clonedTracks) {
        try { track?.stop?.(); } catch (_) {}
      }
      return null;
    }
    return new MediaStream(clonedTracks);
  } catch (_) {
    return null;
  }
}

function disconnectAudioContextTap() {
  try { txProcessor?.disconnect(); } catch (_) {}
  try { txSource?.disconnect(); } catch (_) {}
  try { txZeroGain?.disconnect(); } catch (_) {}
  txProcessor = null;
  txSource = null;
  txZeroGain = null;
  for (const t of txStream?.getTracks?.() || []) {
    try { t.stop(); } catch (_) {}
  }
  txStream = null;
  if (txOwnsContext) {
    try { txContext?.close(); } catch (_) {}
  }
  txContext = null;
  txOwnsContext = false;
}

function stopFallbackRecorder() {
  txUsingRecorder = false;
  if (txFallbackStopTimer) {
    clearTimeout(txFallbackStopTimer);
    txFallbackStopTimer = null;
  }
  let stopPromise = Promise.resolve();
  const recorder = txFallbackRecorder;
  if (recorder && recorder.state !== "inactive") {
    stopPromise = new Promise((resolve) => {
      recorder.addEventListener("stop", resolve, { once: true });
      try { recorder.stop(); } catch (_) { resolve(); }
    });
  }
  txFallbackRecorder = null;
  for (const t of txRecorderStream?.getTracks?.() || []) {
    try { t.stop(); } catch (_) {}
  }
  txRecorderStream = null;
  return stopPromise;
}

function startFallbackRecorderCycle(rawStream) {
  if (stopped || !transcriptEnabled || !transcriptEndpoint || typeof MediaRecorder === "undefined") {
    if (typeof MediaRecorder === "undefined") {
      emit("tx-status", { message: "This WebView does not support MediaRecorder audio capture." });
    }
    return;
  }
  if (txFallbackRecorder) return;
  const sourceBase = rawStream || localStream;
  if (!sourceBase) return;
  if (!txRecorderStream || !txRecorderStream.getAudioTracks?.().some((t) => t.readyState === "live")) {
    txRecorderStream = cloneTranscriptStream(sourceBase);
  }
  if (!txRecorderStream) {
    txLastOutcome = "stream-clone-unavailable";
    emit("tx-status", { message: "Transcript capture could not safely clone the microphone stream. The call remains connected." });
    return;
  }
  txUsingRecorder = true;
  const mime = pickSupportedRecorderMime();
  try {
    txFallbackChunks = [];
    txRecorderPeakRms = 0;
    txRecorderVoicedHits = 0;
    const startedMs = Date.now();
    let rec;
    try {
      rec = mime ? new MediaRecorder(txRecorderStream, { mimeType: mime }) : new MediaRecorder(txRecorderStream);
    } catch (_) {
      rec = new MediaRecorder(txRecorderStream);
    }
    const effectiveMime = rec.mimeType || mime || "audio/webm";
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) txFallbackChunks.push(ev.data);
    };
    rec.onstop = () => {
      const chunks = txFallbackChunks;
      const peakRms = txRecorderPeakRms;
      const voicedHits = txRecorderVoicedHits;
      txFallbackChunks = [];
      txFallbackRecorder = null;
      if (!isMuted && chunks.length > 0) {
        const blob = new Blob(chunks, { type: effectiveMime });
        // Only upload fallback clips when real speech or substantial audio occurred (prevents Gemini silence hallucinations).
        const ctxHealthy = txContext && txContext.state === "running" && txPcmNonZeroFrames > 0;
        const hasSpeech = ctxHealthy ? (peakRms >= 0.0045 && voicedHits >= 2) : blob.size >= 4500;
        if (blob.size >= 1400 && hasSpeech) {
          trackTranscriptUpload(uploadSpeechBlob(blob, effectiveMime, startedMs));
        } else if (txSaved === 0) {
          txLastOutcome = "silence";
          emit("tx-status", { message: "Listening — speak clearly to transcribe." });
        }
      }
      if (!stopped && transcriptEnabled && localStream && txUsingRecorder) {
        startFallbackRecorderCycle(localStream);
      }
    };
    // Emit a complete standalone audio container cleanly when stopped (avoids fragmented EBML clusters on Android WebView).
    rec.start();
    txFallbackRecorder = rec;
    if (txSaved === 0 && txUploads === 0) {
      txLastOutcome = "rec-listening";
      emit("tx-status", { message: "Listening — speak clearly to transcribe." });
    }
    txFallbackStopTimer = setTimeout(() => {
      try {
        if (rec.state !== "inactive") rec.stop();
      } catch (_) {}
    }, 3400);
  } catch (err) {
    txFallbackRecorder = null;
    txUsingRecorder = false;
    emit("tx-status", { message: `Speech recorder unavailable (${err?.message || "not supported"}).` });
  }
}

function stopTranscriptMonitor() {
  if (txWatchdogTimer) {
    clearTimeout(txWatchdogTimer);
    txWatchdogTimer = null;
  }
  const recorderStopped = stopFallbackRecorder();
  flushSpeechBuffer(true);
  disconnectAudioContextTap();
  return recorderStopped;
}

function startTranscriptMonitor(rawStream) {
  if (!transcriptEndpoint) {
    txLastOutcome = "no-endpoint";
    return;
  }
  stopTranscriptMonitor();
  txVoicedFrames = 0;
  txPcmFramesSeen = 0;
  txPcmNonZeroFrames = 0;
  txSilentSinceMs = Date.now();
  txStream = cloneTranscriptStream(rawStream || localStream);
  if (!txStream) {
    txLastOutcome = "stream-clone-unavailable";
    emit("tx-status", { message: "Transcript capture could not safely clone the microphone stream. The call remains connected." });
    return;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    startFallbackRecorderCycle(txStream);
    return;
  }

  try {
    const rawTrack = txStream?.getAudioTracks?.()?.[0];
    if (!rawTrack) {
      txLastOutcome = "no-mic-track";
      return;
    }

    if (window.__medliveAudioUnlockCtx && window.__medliveAudioUnlockCtx.state !== "closed") {
      txContext = window.__medliveAudioUnlockCtx;
      txOwnsContext = false;
    } else {
      txContext = new AudioCtx();
      txOwnsContext = true;
    }
    if (txContext.state === "suspended") {
      txContext.resume().catch(() => {});
    }

    txSource = txContext.createMediaStreamSource(txStream);
    txProcessor = txContext.createScriptProcessor(4096, 1, 1);
    txZeroGain = txContext.createGain();
    txZeroGain.gain.value = 0;

    txProcessor.onaudioprocess = (ev) => {
      if (stopped || !transcriptEnabled || isMuted) {
        if (txSpeechActive) flushSpeechBuffer(true);
        return;
      }
      const input = ev.inputBuffer.getChannelData(0);
      if (!input || input.length === 0) return;

      txPcmFramesSeen += 1;
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / input.length);
      txLatestRms = rms;
      if (rms > 0.0001) {
        txPcmNonZeroFrames += 1;
      }
      if (txUsingRecorder) {
        if (rms > txRecorderPeakRms) txRecorderPeakRms = rms;
        if (rms > 0.0038) txRecorderVoicedHits += 1;
        return;
      }

      const copy = new Float32Array(input.length);
      copy.set(input);
      const now = Date.now();

      if (rms > 0.0032) {
        txVoicedFrames += 1;
        txSilentSinceMs = now;
        if (!txSpeechActive) {
          txSpeechActive = true;
          txWindowStartMs = now;
          txSpeechChunks = [...txPreRoll];
        }
        txLastSpeechMs = now;
      }

      if (txSpeechActive) {
        txSpeechChunks.push(copy);
        const elapsed = now - txWindowStartMs;
        const quietMs = now - txLastSpeechMs;
        if ((elapsed >= 1400 && quietMs >= 750) || elapsed >= 4200) {
          flushSpeechBuffer(false);
        }
      } else {
        txPreRoll.push(copy);
        if (txPreRoll.length > 3) txPreRoll.shift();
      }
    };

    txSource.connect(txProcessor);
    txProcessor.connect(txZeroGain);
    txZeroGain.connect(txContext.destination);
    txLastOutcome = txContext.state === "running" ? "listening" : "ctx-wait";
    emit("tx-status", { message: "Listening — speak clearly to transcribe." });

    // Only switch to MediaRecorder fallback if ScriptProcessor itself is suspended/starved by Android hardware AEC.
    // Never abandon working AudioContext VAD just because the caller paused before speaking.
    txWatchdogTimer = setTimeout(() => {
      const pcmDead = !txContext || txContext.state !== "running" || (txPcmFramesSeen > 12 && txPcmNonZeroFrames === 0);
      if (!stopped && transcriptEnabled && localStream && pcmDead && !txFallbackRecorder) {
        if (txPcmNonZeroFrames === 0) disconnectAudioContextTap();
        startFallbackRecorderCycle(localStream);
      }
    }, 3500);
  } catch (err) {
    txLastOutcome = "init-err";
    disconnectAudioContextTap();
    startFallbackRecorderCycle(localStream || rawStream);
    emit("tx-status", { message: `Using fallback audio recorder (${err?.message || "init"})` });
  }
}

async function emitDiagnostics() {
  if (stopped || !pc) return;
  let bytesSent = 0;
  let bytesRecv = 0;
  let candPair = "none";
  try {
    const stats = await pc.getStats();
    const candidates = new Map();
    let nominatedPair = null;
    stats.forEach((report) => {
      if (report.type === "outbound-rtp" && report.kind === "audio") {
        bytesSent += Number(report.bytesSent || 0);
      } else if (report.type === "inbound-rtp" && report.kind === "audio") {
        bytesRecv += Number(report.bytesReceived || 0);
      } else if (report.type === "local-candidate" || report.type === "remote-candidate") {
        candidates.set(report.id, report);
      } else if (report.type === "candidate-pair" && (report.nominated || report.state === "succeeded")) {
        if (!nominatedPair || report.nominated) nominatedPair = report;
      }
    });
    if (nominatedPair) {
      const lc = candidates.get(nominatedPair.localCandidateId);
      const rc = candidates.get(nominatedPair.remoteCandidateId);
      candPair = `${lc?.candidateType || "?"}->${rc?.candidateType || "?"}`;
    }
  } catch (_) {}

  if (cfg.role === "initiator" && bytesSent > 1500 && bytesRecv === 0) {
    oneWaySeconds += 2;
    if (oneWaySeconds >= 6 && !relayFallbackAttempted) {
      relayFallbackAttempted = true;
      restartIce(true);
    }
  } else {
    oneWaySeconds = 0;
  }

  const ice = pc.iceConnectionState || "?";
  const localTrack = localStream?.getAudioTracks?.()?.[0];
  const micState = !localTrack ? "none" : (localTrack.muted ? "os-muted" : localTrack.readyState);
  const rTracks = remoteStream ? remoteStream.getAudioTracks().length : 0;
  const ctxState = txContext ? txContext.state : "none";
  const elState = localAudioElement ? (localAudioElement.paused ? "paused" : "playing") : "no-el";
  emit("diag", {
    text: `ICE:${ice}[${candPair}] · Out:${bytesSent}B · In:${bytesRecv}B (${rTracks}trk/${elState}) · Mic:${micState}/${txLatestRms.toFixed(3)} · Ctx:${ctxState} · Tx:${txUploads}/${txSaved}/${txLastOutcome}`,
  });
}

async function cleanup(finalState, notifyPeer = true) {
  if (stopped) return;
  stopped = true;
  if (diagTimer) clearInterval(diagTimer);
  diagTimer = null;
  if (unlockHandler) {
    try {
      document.removeEventListener("pointerdown", unlockHandler, true);
      document.removeEventListener("touchstart", unlockHandler, true);
    } catch (_) {}
    unlockHandler = null;
  }
  await stopTranscriptMonitor();
  if (pendingTranscriptUploads.size > 0) {
    await Promise.allSettled(Array.from(pendingTranscriptUploads));
  }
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
    const acquiredStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    // Hang-up can happen while the permission prompt is open. cleanup() may
    // already have run before getUserMedia resolves, so stop this late stream
    // here rather than attaching a live microphone to a stopped call.
    if (stopped) {
      for (const track of acquiredStream.getTracks()) track.stop();
      return;
    }
    localStream = acquiredStream;
    for (const track of localStream.getAudioTracks()) {
      track.enabled = !isMuted;
    }

    if (!Array.isArray(cfg.iceServers) || cfg.iceServers.length === 0) {
      throw new Error("The audio relay configuration is missing. Check TURN setup.");
    }
    pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
    remoteStream = new MediaStream();

    for (const track of localStream.getAudioTracks()) {
      pc.addTrack(track, localStream);
    }

    pc.ontrack = async event => {
      for (const track of event.streams?.[0]?.getAudioTracks?.() || [event.track]) {
        if (track && !remoteStream.getTracks().some(t => t.id === track.id)) {
          track.enabled = true;
          remoteStream.addTrack(track);
        }
      }
      const el = audioElement();
      el.srcObject = event.streams?.[0] || remoteStream;
      el.muted = false;
      el.volume = isSpeaker ? 1.0 : 0.7;
      try {
        await el.play();
      } catch (_) {
        emit("warning", { message: "Tap Speaker once to enable call audio playback." });
      }
      emit("status", { status: "remote-audio-connected" });
      emitDiagnostics();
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
        txCallConnected = true;
        reconnectAttempts = 0;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
        ensureRemotePlayback().catch(() => {});
        if (transcriptEnabled && localStream && !txProcessor && !txFallbackRecorder) {
          startTranscriptMonitor(localStream);
        }
        emit("status", { status: "connected" });
      }
      if (state === "failed" || state === "disconnected") {
        emit("warning", { message: state === "failed" ? "Audio connection failed. Attempting an ICE restart." : "Audio connection interrupted. Attempting to reconnect." });
        scheduleIceRestart(state === "failed" ? 600 : 1800);
      }
      if (state === "closed") emit("status", { status: "closed" });
      emitDiagnostics();
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc?.iceConnectionState || "closed";
      emit("ice", { state });
      if (state === "connected" || state === "completed") {
        txCallConnected = true;
        reconnectAttempts = 0;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = null;
        if (transcriptEnabled && localStream && !txProcessor && !txFallbackRecorder) {
          startTranscriptMonitor(localStream);
        }
      } else if (state === "failed") {
        scheduleIceRestart(600);
      } else if (state === "disconnected") {
        scheduleIceRestart(1800);
      }
      emitDiagnostics();
    };

    unlockHandler = () => {
      if (txContext?.state === "suspended") txContext.resume().catch(() => {});
      ensureRemotePlayback().catch(() => {});
    };
    document.addEventListener("pointerdown", unlockHandler, true);
    document.addEventListener("touchstart", unlockHandler, true);

    pollTask = pollSignals();
    if (txCallConnected) {
      startTranscriptMonitor(localStream);
    } else {
      emit("tx-status", { message: "Waiting for peer to answer before transcribing…" });
    }
    diagTimer = setInterval(emitDiagnostics, 2000);

    if (cfg.role === "initiator") {
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      await sendSignal("offer", pc.localDescription.toJSON());
      emit("status", { status: "offer-sent" });
    } else {
      emit("status", { status: "waiting-for-offer" });
    }

    emit("ready", { role: cfg.role });
    emitDiagnostics();
    commandTask = (async () => {
      while (!stopped) {
        let command;
        try { command = await dioxus.recv(); } catch (_) { break; }
        if (!command || typeof command !== "object") continue;
        if (command.type === "access-token") {
          if (!updateAccessToken(command.token)) {
            emit("warning", { message: "The refreshed session token could not be applied to this audio call." });
          }
        } else if (command.type === "mute") {
          isMuted = !!command.value;
          for (const track of localStream?.getAudioTracks?.() || []) track.enabled = !isMuted;
          emit("muted", { value: isMuted });
        } else if (command.type === "hangup") {
          await cleanup("ended", true);
          break;
        } else if (command.type === "speaker") {
          isSpeaker = !!command.value;
          try { await ensureRemotePlayback(); } catch (_) {}
        }
      }
    })();
  } catch (error) {
    emit("error", { message: error.message || "Could not start the audio call." });
    await cleanup("failed", true);
  }
}

window.medliveAudio = {
  resume() {
    if (txContext?.state === "suspended") txContext.resume().catch(() => {});
    ensureRemotePlayback().catch(() => {});
  },
  mute(value) {
    isMuted = !!value;
    for (const track of localStream?.getAudioTracks?.() || []) track.enabled = !isMuted;
    if (txContext?.state === "suspended") txContext.resume().catch(() => {});
    ensureRemotePlayback().catch(() => {});
    emit("muted", { value: isMuted });
  },
  updateAccessToken(token) { return updateAccessToken(token); },
  async hangup() { await cleanup("ended", true); },
  async speaker(value) {
    isSpeaker = !!value;
    if (txContext?.state === "suspended") txContext.resume().catch(() => {});
    try { await ensureRemotePlayback(); } catch (_) {}
  },
  setTranscriptLanguage(lang) {
    if (["en", "bn", "hi", "auto"].includes(lang)) {
      transcriptLanguage = lang;
    }
    if (txContext?.state === "suspended") txContext.resume().catch(() => {});
  },
  setTranscriptEnabled(enabled) {
    transcriptEnabled = !!enabled;
    if (txContext?.state === "suspended") txContext.resume().catch(() => {});
    if (!transcriptEnabled) {
      if (txSpeechActive) flushSpeechBuffer(true);
      stopFallbackRecorder();
      emit("tx-status", { message: "Transcription paused." });
    } else if (localStream && !stopped && !txProcessor && !txFallbackRecorder) {
      startTranscriptMonitor(localStream);
    }
  },
};

await start();
