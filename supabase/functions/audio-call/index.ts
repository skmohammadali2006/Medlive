import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY = "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

type Participant = { id: string; role: "patient" | "doctor" };
type LocationSample = { latitude: number; longitude: number; accuracy_meters: number | null };

const ALLOWED_LOCATION_STAGES = new Set([
  "offer_accepted",
  "call_started",
  "call_accepted",
  "consulting_heartbeat",
  "call_ended",
]);

function parseLocationSample(raw: unknown): LocationSample | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const lat = Number(obj.latitude);
  const lng = Number(obj.longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return null;
  }
  const accRaw = obj.accuracy_meters ?? obj.accuracy;
  const acc = accRaw == null ? null : Number(accRaw);
  const accuracy_meters = acc !== null && Number.isFinite(acc) && acc >= 0 ? acc : null;
  return { latitude: lat, longitude: lng, accuracy_meters };
}

async function recordParticipantLocation(
  consultationId: string,
  sessionId: string | null,
  participant: Participant,
  eventStage: string,
  location: LocationSample | null,
) {
  if (!location || !ALLOWED_LOCATION_STAGES.has(eventStage)) return;
  const nowIso = new Date().toISOString();
  const patchBody = participant.role === "doctor"
    ? {
        doctor_live_latitude: location.latitude,
        doctor_live_longitude: location.longitude,
        doctor_live_accuracy_m: location.accuracy_meters,
        doctor_location_updated_at: nowIso,
      }
    : {
        patient_live_latitude: location.latitude,
        patient_live_longitude: location.longitude,
        patient_live_accuracy_m: location.accuracy_meters,
        patient_location_updated_at: nowIso,
      };
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) return;
  const ops: Promise<unknown>[] = [
    fetch(`${base}/rest/v1/consultation_requests?id=eq.${encodeURIComponent(consultationId)}`, {
      method: "PATCH",
      headers: { ...adminHeaders(), "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(patchBody),
    }).catch(() => undefined),
    fetch(`${base}/rest/v1/consultation_location_logs`, {
      method: "POST",
      headers: { ...adminHeaders(), "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        consultation_id: consultationId,
        audio_call_session_id: sessionId,
        participant_id: participant.id,
        participant_role: participant.role,
        event_stage: eventStage,
        latitude: location.latitude,
        longitude: location.longitude,
        accuracy_meters: location.accuracy_meters,
        captured_at: nowIso,
      }),
    }).catch(() => undefined),
  ];
  if (sessionId && (eventStage === "call_started" || eventStage === "call_accepted")) {
    const callPatch = participant.role === "doctor"
      ? { doctor_start_latitude: location.latitude, doctor_start_longitude: location.longitude }
      : { patient_start_latitude: location.latitude, patient_start_longitude: location.longitude };
    ops.push(
      fetch(`${base}/rest/v1/audio_call_sessions?id=eq.${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { ...adminHeaders(), "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(callPatch),
      }).catch(() => undefined),
    );
  }
  await Promise.all(ops);
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

function adminHeaders() {
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRole) throw new Error("Call broker is not configured.");
  return { apikey: serviceRole, Authorization: `Bearer ${serviceRole}` };
}

async function resolveParticipant(token: string, doctorUrl: string): Promise<Participant | null> {
  const patient = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (patient.ok) {
    const user = await patient.json();
    if (user?.id) return { id: String(user.id), role: "patient" };
  }
  const doctor = await fetch(`${doctorUrl}/auth/v1/user`, {
    headers: { apikey: DOCTOR_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (doctor.ok) {
    const user = await doctor.json();
    if (user?.id) return { id: String(user.id), role: "doctor" };
  }
  return null;
}

async function getRows(path: string, params: Record<string, string>) {
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) throw new Error("Doctor project is not configured.");
  const url = new URL(`${base}/rest/v1/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const result = await fetch(url, { headers: adminHeaders() });
  if (!result.ok) throw new Error("Call details are temporarily unavailable.");
  return await result.json();
}

async function postRows(path: string, body: unknown) {
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) throw new Error("Doctor project is not configured.");
  const result = await fetch(`${base}/rest/v1/${path}`, {
    method: "POST",
    headers: {
      ...adminHeaders(),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  if (!result.ok) {
    const detail = await result.text();
    throw new Error(`Could not save call details: ${detail.slice(0, 300)}`);
  }
  return await result.json();
}

async function patchRows(path: string, params: Record<string, string>, body: unknown) {
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) throw new Error("Doctor project is not configured.");
  const url = new URL(`${base}/rest/v1/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const result = await fetch(url, {
    method: "PATCH",
    headers: {
      ...adminHeaders(),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw new Error("The call state could not be updated.");
  return await result.json();
}

async function deleteSignals(sessionId: string) {
  const base = Deno.env.get("SUPABASE_URL")!;
  const url = new URL(`${base}/rest/v1/audio_call_signals`);
  url.searchParams.set("audio_call_session_id", `eq.${sessionId}`);
  await fetch(url, {
    method: "DELETE",
    headers: adminHeaders(),
  });
}

async function requireConsultation(
  consultationId: string,
  participant: Participant,
  allowAccepted = false,
  allowCompleted = false,
) {
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) throw new Error("A valid consultation ID is required.");
  const rows = await getRows("consultation_requests", {
    select: "id,patient_id,doctor_id,status",
    id: `eq.${consultationId}`,
    limit: "1",
  });
  const consultation = rows?.[0];
  if (!consultation) throw new Error("Consultation not found.");
  const isPatient = participant.role === "patient" && consultation.patient_id === participant.id;
  const isDoctor = participant.role === "doctor" && consultation.doctor_id === participant.id;
  if (!isPatient && !isDoctor) throw new Error("You are not a participant in this consultation.");
  const validStatuses = allowCompleted
    ? ["in_progress", "completed"]
    : allowAccepted
      ? ["accepted", "in_progress"]
      : ["in_progress"];
  if (!validStatuses.includes(String(consultation.status))) {
    throw new Error("Audio calling is available only while the consultation is in progress.");
  }
  return consultation;
}

function elapsedSince(value: unknown) {
  const timestamp = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(timestamp) ? Math.max(0, Date.now() - timestamp) : Number.POSITIVE_INFINITY;
}

async function expireCall(call: Record<string, unknown>) {
  const endedAt = new Date().toISOString();
  await patchRows("audio_call_sessions", {
    id: `eq.${call.id}`,
    room_id: `eq.${call.room_id}`,
    status: `in.(ringing,connected)`,
  }, {
    status: "failed",
    ended_at: endedAt,
    last_activity_at: endedAt,
  });
}

async function requireCallSession(sessionId: string, roomId: string, participant: Participant) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId) || !/^[0-9a-f-]{36}$/i.test(roomId)) {
    throw new Error("The call session is invalid. Refresh the consultation and try again.");
  }
  const rows = await getRows("audio_call_sessions", {
    select: "id,consultation_id,doctor_id,patient_id,status,room_id,initiated_by,started_at,ended_at,last_activity_at,created_at",
    id: `eq.${sessionId}`,
    room_id: `eq.${roomId}`,
    limit: "1",
  });
  const call = rows?.[0];
  if (!call) throw new Error("The audio call session has expired.");
  if (call.doctor_id !== participant.id && call.patient_id !== participant.id) {
    throw new Error("You are not a participant in this audio call.");
  }
  const consultation = await requireConsultation(call.consultation_id, participant, false, true);
  return { call, consultation };
}

async function sendPushNotification(
  doctorUrl: string,
  serviceRoleKey: string,
  payload: Record<string, unknown>,
) {
  try {
    await fetch(`${doctorUrl}/functions/v1/push-tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "x-medlive-internal-key": serviceRoleKey,
      },
      body: JSON.stringify({ action: "dispatch", ...payload }),
      signal: AbortSignal.timeout(2500),
    });
  } catch (err) {
    console.error("Audio call push dispatch warning:", err);
  }
}

async function generateIceServers() {
  const keyId = Deno.env.get("TURN_KEY_ID");
  const keySecret = Deno.env.get("TURN_KEY_API_TOKEN");
  if (!keyId || !keySecret) throw new Error("TURN is not configured. Add TURN_KEY_ID and TURN_KEY_API_TOKEN to the Doctor project's Edge Function secrets.");
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${keySecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl: 1800 }),
    },
  );
  if (!response.ok) throw new Error("Cloudflare TURN credentials could not be generated.");
  const body = await response.json();
  if (!Array.isArray(body.iceServers) || body.iceServers.length === 0) {
    throw new Error("Cloudflare TURN returned no ICE servers.");
  }
  return body.iceServers;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return reply(401, { error: "A Medlive patient or doctor session is required." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  if (!doctorUrl) return reply(503, { error: "Call broker is not configured." });

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid call request." });
  }

  try {
    const participant = await resolveParticipant(token, doctorUrl);
    if (!participant) return reply(401, { error: "Your session is invalid or expired." });
    const action = typeof input.action === "string" ? input.action : "";
    const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
    const locationSample = parseLocationSample(input.location ?? input);

    if (action === "log-location") {
      await requireConsultation(consultationId, participant, true);
      if (!locationSample) {
        return reply(400, { error: "Valid latitude and longitude coordinates are required." });
      }
      const eventStage = typeof input.event_stage === "string" ? input.event_stage : "consulting_heartbeat";
      if (!ALLOWED_LOCATION_STAGES.has(eventStage)) {
        return reply(400, { error: "Unsupported location event stage." });
      }
      const optionalSessionId = typeof input.session_id === "string" && /^[0-9a-f-]{36}$/i.test(input.session_id)
        ? input.session_id
        : null;
      await recordParticipantLocation(consultationId, optionalSessionId, participant, eventStage, locationSample);
      return reply(200, { logged: true, role: participant.role, event_stage: eventStage });
    }

    if (action === "start") {
      const consultation = await requireConsultation(consultationId, participant);
      let startIceServers: unknown[];
      try {
        startIceServers = await generateIceServers();
      } catch (error) {
        console.error("ICE configuration failed before call start", error instanceof Error ? error.message : "UnknownError");
        return reply(503, { error: "Secure call networking is temporarily unavailable. The call was not started." });
      }
      const existing = await getRows("audio_call_sessions", {
        select: "id,consultation_id,doctor_id,patient_id,status,room_id,started_at,ended_at,initiated_by,last_activity_at",
        consultation_id: `eq.${consultationId}`,
        limit: "1",
      });
      const current = existing?.[0];
      const staleRinging = current?.status === "ringing" && elapsedSince(current.last_activity_at) > 120_000;
      const staleConnected = current?.status === "connected" && elapsedSince(current.last_activity_at) > 7_200_000;
      if (current && ["ringing", "connected"].includes(current.status) && !staleRinging && !staleConnected) {
        await recordParticipantLocation(consultationId, String(current.id), participant, "call_started", locationSample);
        return reply(200, { call: current, already_active: true, ice_servers: startIceServers });
      }

      const roomId = crypto.randomUUID();
      let call: Record<string, unknown>;
      if (current) {
        await deleteSignals(String(current.id));
        const updated = await patchRows("audio_call_sessions", { id: `eq.${current.id}` }, {
          status: "ringing",
          room_id: roomId,
          started_at: null,
          ended_at: null,
          duration_seconds: null,
          patient_joined_at: participant.role === "patient" ? new Date().toISOString() : null,
          doctor_joined_at: participant.role === "doctor" ? new Date().toISOString() : null,
          initiated_by: participant.id,
          last_activity_at: new Date().toISOString(),
        });
        call = updated?.[0];
      } else {
        try {
          const created = await postRows("audio_call_sessions", {
            consultation_id: consultationId,
            doctor_id: consultation.doctor_id,
            patient_id: consultation.patient_id,
            status: "ringing",
            room_id: roomId,
            patient_joined_at: participant.role === "patient" ? new Date().toISOString() : null,
            doctor_joined_at: participant.role === "doctor" ? new Date().toISOString() : null,
            initiated_by: participant.id,
            last_activity_at: new Date().toISOString(),
          });
          call = created?.[0];
        } catch (err) {
          // Concurrent start by the peer participant hits unique(consultation_id); return their active session.
          const concurrent = await getRows("audio_call_sessions", {
            select: "id,consultation_id,doctor_id,patient_id,status,room_id,started_at,ended_at,initiated_by",
            consultation_id: `eq.${consultationId}`,
            status: "in.(ringing,connected)",
            limit: "1",
          });
          if (concurrent?.[0]) {
            return reply(200, { call: concurrent[0], already_active: true, ice_servers: startIceServers });
          }
          throw err;
        }
      }
      if (!call?.id) throw new Error("The audio call could not be created.");
      await recordParticipantLocation(consultationId, String(call.id), participant, "call_started", locationSample);
      const calleeIsDoctor = participant.role === "patient";
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      if (serviceKey) {
        await sendPushNotification(doctorUrl, serviceKey, {
          app_target: calleeIsDoctor ? "medlive_doctor" : "medlive_patient",
          user_ids: [String(calleeIsDoctor ? consultation.doctor_id : consultation.patient_id)],
          notification_type: "incoming_call",
          channel: "medlive_calls",
          ttl_seconds: 45,
          title: calleeIsDoctor ? "Incoming Patient Audio Call" : "Incoming Call from Doctor",
          body: calleeIsDoctor
            ? "Your patient started the consultation audio call. Tap to answer."
            : "Your doctor is calling you for your consultation. Tap to answer.",
          data: {
            consultation_id: consultationId,
            call_session_id: String(call.id),
            room_id: String(call.room_id ?? roomId),
          },
        });
      }
      return reply(201, { call, already_active: false, ice_servers: startIceServers });
    }

    if (action === "active") {
      const consultation = await requireConsultation(consultationId, participant);
      const rows = await getRows("audio_call_sessions", {
        select: "id,consultation_id,doctor_id,patient_id,status,room_id,started_at,ended_at,duration_seconds,patient_joined_at,doctor_joined_at,initiated_by,last_activity_at,created_at",
        consultation_id: `eq.${consultationId}`,
        status: "in.(ringing,connected)",
        limit: "1",
      });
      let activeCall = rows?.[0] ?? null;
      if (activeCall && (
        (activeCall.status === "ringing" && elapsedSince(activeCall.last_activity_at) > 120_000) ||
        (activeCall.status === "connected" && elapsedSince(activeCall.last_activity_at) > 7_200_000)
      )) {
        await expireCall(activeCall);
        activeCall = null;
      }
      return reply(200, { consultation_id: consultation.id, call: activeCall });
    }

    const sessionId = typeof input.session_id === "string" ? input.session_id : "";
    const roomId = typeof input.room_id === "string" ? input.room_id : "";
    const { call } = await requireCallSession(sessionId, roomId, participant);

    if (action === "accept") {
      if (participant.id === call.initiated_by) {
        return reply(403, { error: "The other participant must accept this call." });
      }
      if (participant.id !== call.doctor_id && participant.id !== call.patient_id) {
        return reply(403, { error: "You are not a participant in this audio call." });
      }
      if (call.status !== "ringing") return reply(409, { error: "This call is no longer ringing." });
      let acceptIceServers: unknown[];
      try {
        acceptIceServers = await generateIceServers();
      } catch (error) {
        console.error("ICE configuration failed before call acceptance", error instanceof Error ? error.message : "UnknownError");
        return reply(503, { error: "Secure call networking is temporarily unavailable. The call was not accepted." });
      }
      const now = new Date().toISOString();
      const joinColumn = participant.id === call.doctor_id ? "doctor_joined_at" : "patient_joined_at";
      const rows = await patchRows("audio_call_sessions", {
        id: `eq.${sessionId}`,
        room_id: `eq.${roomId}`,
        status: "eq.ringing",
        initiated_by: `neq.${participant.id}`,
      }, {
        status: "connected",
        started_at: now,
        [joinColumn]: now,
        last_activity_at: now,
      });
      if (!rows?.[0]) return reply(409, { error: "The call was already accepted or ended." });
      await recordParticipantLocation(call.consultation_id, sessionId, participant, "call_accepted", locationSample);
      return reply(200, { call: rows[0], ice_servers: acceptIceServers });
    }

    if (action === "ice-config") {
      if (!["ringing", "connected"].includes(call.status)) return reply(409, { error: "This call is not active." });
      const iceServers = await generateIceServers();
      return reply(200, { ice_servers: iceServers, expires_in: 1800 });
    }

    if (action === "signal") {
      if (!["ringing", "connected"].includes(call.status)) return reply(409, { error: "This call is not active." });
      const signalType = typeof input.signal_type === "string" ? input.signal_type : "";
      if (!["offer", "answer", "ice-candidate", "peer-state"].includes(signalType)) {
        return reply(400, { error: "Unsupported audio signaling message." });
      }
      const payload = input.payload ?? {};
      const payloadText = JSON.stringify(payload);
      if (payloadText.length > 48_000) return reply(413, { error: "The audio signaling message is too large." });
      const recipientId = participant.id === call.patient_id ? call.doctor_id : call.patient_id;
      const inserted = await postRows("audio_call_signals", {
        audio_call_session_id: sessionId,
        room_id: roomId,
        consultation_id: call.consultation_id,
        sender_id: participant.id,
        recipient_id: recipientId,
        signal_type: signalType,
        payload,
      });
      return reply(201, { sequence: inserted?.[0]?.sequence, sent: true });
    }

    if (action === "poll") {
      if (!["ringing", "connected", "ended", "failed"].includes(call.status)) return reply(409, { error: "This call is not available." });
      if (
        (call.status === "ringing" && elapsedSince(call.last_activity_at) > 120_000) ||
        (call.status === "connected" && elapsedSince(call.last_activity_at) > 7_200_000)
      ) {
        await expireCall(call);
        return reply(200, { signals: [], call_expired: true });
      }
      const after = Number(input.after_sequence ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) return reply(400, { error: "Invalid signaling cursor." });
      const recipientFilter = `eq.${participant.id}`;
      const sessionFilter = `eq.${sessionId}`;
      const roomFilter = `eq.${roomId}`;
      const base = Deno.env.get("SUPABASE_URL")!;
      const url = new URL(`${base}/rest/v1/audio_call_signals`);
      url.searchParams.set("select", "sequence,signal_type,payload,created_at");
      url.searchParams.set("audio_call_session_id", sessionFilter);
      url.searchParams.set("room_id", roomFilter);
      url.searchParams.set("recipient_id", recipientFilter);
      url.searchParams.set("sequence", `gt.${after}`);
      url.searchParams.set("order", "sequence.asc");
      url.searchParams.set("limit", "100");
      const response = await fetch(url, { headers: adminHeaders() });
      if (!response.ok) return reply(502, { error: "Audio signaling could not be read." });
      const signals = await response.json();
      if (elapsedSince(call.last_activity_at) > 30_000) {
        await patchRows("audio_call_sessions", {
          id: `eq.${sessionId}`,
          room_id: `eq.${roomId}`,
          status: `in.(ringing,connected)`,
        }, {
          last_activity_at: new Date().toISOString(),
        });
      }
      return reply(200, { signals, call_expired: false });
    }

    if (action === "end" || action === "fail") {
      if (!["ringing", "connected"].includes(call.status)) {
        return reply(200, { call, already_ended: true });
      }
      const endedAt = new Date();
      const duration = call.started_at
        ? Math.max(0, Math.floor((endedAt.getTime() - new Date(String(call.started_at)).getTime()) / 1000))
        : 0;
      await postRows("audio_call_signals", {
        audio_call_session_id: sessionId,
        room_id: roomId,
        consultation_id: call.consultation_id,
        sender_id: participant.id,
        recipient_id: participant.id === call.patient_id ? call.doctor_id : call.patient_id,
        signal_type: "peer-state",
        payload: { state: action === "end" ? "ended" : "failed", at: endedAt.toISOString() },
      });
      const rows = await patchRows("audio_call_sessions", {
        id: `eq.${sessionId}`,
        room_id: `eq.${roomId}`,
        status: `in.(ringing,connected)`,
      }, {
        status: action === "end" ? "ended" : "failed",
        ended_at: endedAt.toISOString(),
        duration_seconds: duration,
        last_activity_at: endedAt.toISOString(),
      });
      await recordParticipantLocation(call.consultation_id, sessionId, participant, "call_ended", locationSample);
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      if (serviceKey) {
        const peerIsDoctor = participant.role === "patient";
        await Promise.all([
          sendPushNotification(doctorUrl, serviceKey, {
            app_target: peerIsDoctor ? "medlive_doctor" : "medlive_patient",
            user_ids: [String(peerIsDoctor ? call.doctor_id : call.patient_id)],
            notification_type: "call_ended",
            channel: "medlive_updates",
            ttl_seconds: 30,
            title: "Call ended",
            body: action === "end" ? "The audio consultation call has ended." : "The audio call could not connect.",
            data: {
              consultation_id: String(call.consultation_id),
              call_session_id: sessionId,
            },
          }),
          fetch(`${doctorUrl}/functions/v1/consultation-transcript`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceKey,
              "Authorization": `Bearer ${serviceKey}`,
              "x-medlive-internal-key": serviceKey,
            },
            body: JSON.stringify({
              action: "summarize",
              consultation_id: String(call.consultation_id),
            }),
            signal: AbortSignal.timeout(4000),
          }).catch(() => undefined),
        ]);
      }
      return reply(200, { call: rows?.[0] ?? call });
    }

    return reply(400, { error: "Unsupported audio call action." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Audio call failed.";
    if (message.includes("TURN_KEY_ID") || message.includes("TURN_KEY_API_TOKEN")) {
      return reply(503, { error: "Audio relay is not configured. TURN credentials must be added by the project owner." });
    }
    return reply(400, { error: message });
  }
});
