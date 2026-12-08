import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "npm:@aws-sdk/client-s3@3.850.0";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3.850.0";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_KEY = "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const MIME_LIMITS: Record<string, number> = {
  "application/pdf": 20 * 1024 * 1024,
  "image/jpeg": 20 * 1024 * 1024,
  "image/png": 20 * 1024 * 1024,
};
const CHAT_LIMIT = 15 * 1024 * 1024;

type Participant = { id: string; role: "patient" | "doctor" };

const GOOGLE_FONTS_COMMIT = "4662aa00aa3cbe69de11428b65ead922c2ab9683";
let prescriptionFontBytesPromise: Promise<{ devanagari: Uint8Array; bengali: Uint8Array }> | null = null;

async function loadPrescriptionFontBytes() {
  if (!prescriptionFontBytesPromise) {
    prescriptionFontBytesPromise = (async () => {
      const base = `https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl`;
      const [devanagariResponse, bengaliResponse] = await Promise.all([
        fetch(`${base}/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf`),
        fetch(`${base}/notosansbengali/NotoSansBengali%5Bwdth%2Cwght%5D.ttf`),
      ]);
      if (!devanagariResponse.ok || !bengaliResponse.ok) {
        throw new Error("The Hindi and Bengali prescription fonts could not be loaded.");
      }
      const [devanagari, bengali] = await Promise.all([
        devanagariResponse.arrayBuffer(),
        bengaliResponse.arrayBuffer(),
      ]);
      if (devanagari.byteLength < 100_000 || bengali.byteLength < 100_000) {
        throw new Error("The prescription font files are incomplete.");
      }
      return {
        devanagari: new Uint8Array(devanagari),
        bengali: new Uint8Array(bengali),
      };
    })().catch((error) => {
      prescriptionFontBytesPromise = null;
      throw error;
    });
  }
  return await prescriptionFontBytesPromise;
}

function response(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

function safeName(value: string) {
  const leaf = value.split(/[\\/]/).pop() ?? "document";
  const clean = leaf.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return clean || "document";
}

function fileSignatureMatches(mime: string, bytes: Uint8Array) {
  if (mime === "application/pdf") {
    return bytes.length >= 5 &&
      new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  return false;
}

function getR2() {
  const accountId = Deno.env.get("R2_ACCOUNT_ID");
  const accessKeyId = Deno.env.get("R2_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("R2_SECRET_ACCESS_KEY");
  const bucket = Deno.env.get("R2_BUCKET_NAME") || "medlive-private-files";
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("R2 is not configured. Add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY to the Doctor project's Edge Function secrets.");
  }
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { client, bucket };
}

function doctorAdminHeaders() {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) throw new Error("Doctor service role is not configured.");
  return { apikey: key, Authorization: `Bearer ${key}` };
}

async function patientAdminRows(path: string) {
  const key = Deno.env.get("PATIENT_SUPABASE_SERVICE_ROLE_KEY");
  if (!key) return null;
  const res = await fetch(`${PATIENT_URL}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
  }).catch(() => null);
  if (!res || !res.ok) return null;
  return await res.json().catch(() => null);
}

async function syncPatientVaultIndexRow(record: {
  id?: string;
  patient_id: string;
  record_type: string;
  title: string;
  storage_path: string;
  mime_type?: string | null;
  recorded_on?: string | null;
  created_at?: string | null;
}) {
  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceKey || !record.id) return;
  await fetch(`${doctorUrl}/rest/v1/patient_health_vault_index?on_conflict=id`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({
      id: record.id,
      patient_id: record.patient_id,
      record_type: record.record_type,
      title: record.title,
      storage_path: record.storage_path,
      mime_type: record.mime_type ?? null,
      recorded_on: record.recorded_on ?? null,
      created_at: record.created_at ?? new Date().toISOString(),
    }),
  }).catch(() => {});
}

async function deletePatientVaultIndexRow(recordId: string, patientId: string) {
  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceKey || !recordId) return;
  await fetch(
    `${doctorUrl}/rest/v1/patient_health_vault_index?id=eq.${encodeURIComponent(recordId)}&patient_id=eq.${encodeURIComponent(patientId)}`,
    {
      method: "DELETE",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    },
  ).catch(() => {});
}

function isPatientVaultObjectKey(key: string, patientId: string) {
  const prefix = `patients/${patientId}/records/`;
  if (!key.startsWith(prefix) || key.startsWith("/") || key.includes("\\")) return false;
  const segments = key.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

async function verifyActiveConsultationForDoctor(consultationId: string, doctorId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) {
    throw new Error("A valid consultation ID is required.");
  }
  const rows = await doctorRows("consultation_requests", {
    id: `eq.${consultationId}`,
    doctor_id: `eq.${doctorId}`,
    select: "id,patient_id,doctor_id,status,specialty,request_type,created_at",
    limit: "1",
  });
  const consultation = rows?.[0];
  if (!consultation) {
    throw new Error("Consultation not found for this clinician.");
  }

  // Access is granted only while this clinician's exact patient call is connected.
  // Accepted/in-progress consultation status alone is not proof of an active call.
  const calls = await doctorRows("audio_call_sessions", {
    consultation_id: `eq.${consultationId}`,
    doctor_id: `eq.${doctorId}`,
    patient_id: `eq.${consultation.patient_id}`,
    status: "eq.connected",
    started_at: "not.is.null",
    ended_at: "is.null",
    select: "id,status,started_at,ended_at",
    limit: "1",
  }).catch(() => []);
  const vaultUnlocked = Array.isArray(calls) && calls.length > 0;
  return {
    consultation,
    patientId: String(consultation.patient_id ?? ""),
    vaultUnlocked,
  };
}

async function resolveParticipant(token: string): Promise<Participant | null> {
  const patientResponse = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_KEY, Authorization: `Bearer ${token}` },
  });
  if (patientResponse.ok) {
    const user = await patientResponse.json();
    if (user?.id) return { id: String(user.id), role: "patient" };
  }

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  if (!doctorUrl) throw new Error("Doctor Supabase URL is not configured.");
  const doctorResponse = await fetch(`${doctorUrl}/auth/v1/user`, {
    headers: { apikey: DOCTOR_KEY, Authorization: `Bearer ${token}` },
  });
  if (doctorResponse.ok) {
    const user = await doctorResponse.json();
    if (user?.id) return { id: String(user.id), role: "doctor" };
  }
  return null;
}

async function doctorRows(path: string, params: Record<string, string>) {
  const base = Deno.env.get("SUPABASE_URL");
  if (!base) throw new Error("Doctor Supabase URL is not configured.");
  const url = new URL(`${base}/rest/v1/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const result = await fetch(url, { headers: doctorAdminHeaders() });
  if (!result.ok) throw new Error("Doctor records could not be read.");
  return await result.json();
}

async function patientRows(token: string, method: string, path: string, body?: unknown) {
  const url = new URL(`${PATIENT_URL}/rest/v1/${path}`);
  const result = await fetch(url, {
    method,
    headers: {
      apikey: PATIENT_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!result.ok) {
    const details = await result.text();
    throw new Error(`Patient record operation failed: ${details.slice(0, 500)}`);
  }
  return result.status === 204 ? [] : await result.json();
}

async function requireConsultation(consultationId: string, participant: Participant, allowedStatuses: string[]) {
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) throw new Error("A valid consultation ID is required.");
  const rows = await doctorRows("consultation_requests", {
    select: "id,patient_id,doctor_id,patient_display_name,status,specialty",
    id: `eq.${consultationId}`,
    limit: "1",
  });
  const consultation = rows?.[0];
  if (!consultation) throw new Error("Consultation not found.");
  const isPatient = participant.role === "patient" && consultation.patient_id === participant.id;
  const isDoctor = participant.role === "doctor" && consultation.doctor_id === participant.id;
  if (!isPatient && !isDoctor) throw new Error("You are not a participant in this consultation.");
  if (!allowedStatuses.includes(consultation.status)) throw new Error("This operation is not available for the consultation's current status.");
  return consultation;
}

async function signGet(r2: ReturnType<typeof getR2>, key: string) {
  return await getSignedUrl(
    r2.client,
    new GetObjectCommand({ Bucket: r2.bucket, Key: key, ResponseCacheControl: "private, no-store" }),
    { expiresIn: 300 },
  );
}

async function verifyUploadedObject(r2: ReturnType<typeof getR2>, key: string, mime: string, maxBytes: number) {
  const head = await r2.client.send(new HeadObjectCommand({ Bucket: r2.bucket, Key: key }));
  const size = head.ContentLength ?? 0;
  if (size <= 0 || size > maxBytes) throw new Error("The uploaded object is empty or exceeds the allowed size.");
  if (head.ContentType !== mime) throw new Error("Uploaded content type does not match the requested type.");
  const sample = await r2.client.send(new GetObjectCommand({
    Bucket: r2.bucket,
    Key: key,
    Range: "bytes=0-15",
  }));
  const bytes = await sample.Body?.transformToByteArray();
  if (!bytes || !fileSignatureMatches(mime, bytes)) {
    throw new Error("The uploaded file signature does not match PDF, JPEG or PNG.");
  }
  return { size, etag: head.ETag ?? null };
}


async function signLegacyStorageObject(
  projectUrl: string,
  publishableKey: string,
  token: string,
  bucket: string,
  objectKey: string,
) {
  const response = await fetch(
    `${projectUrl}/storage/v1/object/sign/${bucket}/${objectKey}`,
    {
      method: "POST",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expiresIn: 300 }),
    },
  );
  if (!response.ok) throw new Error("The legacy private document could not be opened.");
  const body = await response.json();
  const signed = typeof body?.signedURL === "string" ? body.signedURL : "";
  if (!signed) throw new Error("The legacy private document link was not returned.");
  return signed.startsWith("http") ? signed : `${projectUrl}/storage/v1${signed}`;
}

async function deleteLegacyStorageObject(
  projectUrl: string,
  publishableKey: string,
  token: string,
  bucket: string,
  objectKey: string,
) {
  const response = await fetch(`${projectUrl}/storage/v1/object/${bucket}`, {
    method: "DELETE",
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prefixes: [objectKey] }),
  });
  if (!response.ok) throw new Error("The legacy private document could not be deleted.");
}

async function issuePrescription(r2: ReturnType<typeof getR2>, participant: Participant, prescriptionId: string) {
  if (participant.role !== "doctor") throw new Error("Only the assigned doctor can issue a prescription.");
  if (!/^[0-9a-f-]{36}$/i.test(prescriptionId)) throw new Error("A valid prescription ID is required.");

  const rows = await doctorRows("prescriptions", {
    select: "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at",
    id: `eq.${prescriptionId}`,
    doctor_id: `eq.${participant.id}`,
    limit: "1",
  });
  const prescription = rows?.[0];
  if (!prescription) throw new Error("Prescription not found for this doctor.");
  if (prescription.status === "signed") return prescription;
  if (prescription.status !== "draft") throw new Error("Only a draft prescription can be issued.");

  const consultationRows = await doctorRows("consultation_requests", {
    select: "id,patient_id,doctor_id,patient_display_name,status,specialty,symptoms_summary,created_at",
    id: `eq.${prescription.consultation_id}`,
    limit: "1",
  });
  const consultation = consultationRows?.[0];
  if (!consultation || consultation.doctor_id !== participant.id ||
      consultation.patient_id !== prescription.patient_id ||
      !["in_progress", "completed"].includes(consultation.status)) {
    throw new Error("Prescription does not belong to your active or completed consultation.");
  }

  const doctorRowsData = await doctorRows("doctor_profiles", {
    select: "id,full_name,registration_number,registration_council,years_experience,verification_status,signature_storage_path",
    id: `eq.${participant.id}`,
    limit: "1",
  });
  const doctor = doctorRowsData?.[0];
  if (!doctor || doctor.verification_status !== "verified") {
    throw new Error("A verified doctor profile is required to issue a prescription.");
  }
  const signatureKey = typeof doctor.signature_storage_path === "string" ? doctor.signature_storage_path : "";

  const medicines = Array.isArray(prescription.medicines) ? prescription.medicines : [];
  if (medicines.length === 0) throw new Error("A prescription must contain at least one medicine.");

  const pdf = await PDFDocument.create();
  const prescriptionTextForFonts = [
    doctor.full_name,
    doctor.registration_number,
    doctor.registration_council,
    consultation.patient_display_name,
    consultation.specialty,
    prescription.diagnosis,
    prescription.instructions,
    ...medicines.flatMap((item: Record<string, unknown>) => [
      item.name, item.dose, item.frequency, item.duration,
    ]),
  ].map((value) => String(value ?? "")).join(" ");
  const needsDevanagari = /[\u0900-\u097F]/u.test(prescriptionTextForFonts);
  const needsBengali = /[\u0980-\u09FF]/u.test(prescriptionTextForFonts);
  let devanagariFont: Awaited<ReturnType<typeof pdf.embedFont>> | null = null;
  let bengaliFont: Awaited<ReturnType<typeof pdf.embedFont>> | null = null;
  if (needsDevanagari || needsBengali) {
    const fontBytes = await loadPrescriptionFontBytes();
    pdf.registerFontkit(fontkit);
    if (needsDevanagari) devanagariFont = await pdf.embedFont(fontBytes.devanagari, { subset: true });
    if (needsBengali) bengaliFont = await pdf.embedFont(fontBytes.bengali, { subset: true });
  }
  let signatureImage: Awaited<ReturnType<typeof pdf.embedPng>> | null = null;
  if (signatureKey.startsWith(`doctors/${participant.id}/signatures/`)) {
    const signatureObject = await r2.client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: signatureKey }));
    const signatureBytes = await signatureObject.Body?.transformToByteArray();
    if (!signatureBytes || signatureBytes.length === 0 || signatureBytes.length > 2 * 1024 * 1024) {
      throw new Error("The saved doctor signature image is missing or invalid. Upload it again in your profile.");
    }
    const signatureMime = signatureObject.ContentType ?? "";
    if (!["image/png", "image/jpeg"].includes(signatureMime)) {
      throw new Error("The saved doctor signature must be a PNG or JPG image.");
    }
    signatureImage = signatureMime === "image/png"
      ? await pdf.embedPng(signatureBytes)
      : await pdf.embedJpg(signatureBytes);
  }
  pdf.setTitle("Medlive Verified Digital Prescription");
  pdf.setAuthor("Medlive Clinical Care");
  pdf.setSubject("Signed Teleconsultation Electronic Prescription");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 34;
  const contentWidth = pageWidth - margin * 2;

  // Medlive clinical design palette
  const white = rgb(1, 1, 1);
  const slate900 = rgb(0.067, 0.094, 0.153);   // #111827 primary ink
  const indigo700 = rgb(0.263, 0.220, 0.792);  // #4338CA primary clinical accent
  const indigo50 = rgb(0.933, 0.949, 1.0);     // #EEF2FF soft indigo tint
  const indigo100 = rgb(0.84, 0.87, 0.98);
  const crimson = rgb(0.835, 0.125, 0.173);    // #D5202C brand medical red
  const crimson50 = rgb(0.996, 0.945, 0.949);
  const teal700 = rgb(0.059, 0.463, 0.431);    // #0F766E clinical verification
  const teal50 = rgb(0.925, 0.976, 0.969);
  const amber50 = rgb(1.0, 0.976, 0.922);
  const amber700 = rgb(0.706, 0.325, 0.035);
  const muted = rgb(0.392, 0.455, 0.545);      // #64748B
  const paperSoft = rgb(0.976, 0.982, 0.992);  // #F9FAFD
  const zebra = rgb(0.965, 0.973, 0.988);
  const border = rgb(0.847, 0.875, 0.918);
  const watermarkInk = rgb(0.945, 0.955, 0.978);

  const clean = (value: unknown) => String(value ?? "")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[•·]/g, "|")
    .replace(/₹/g, "Rs.")
    .replace(/[\u0000-\u001F\u007F]/g, " ");

  const splitTextRuns = (value: string, baseFont: typeof font) => {
    const runs: Array<{ text: string; font: typeof font }> = [];
    for (const character of value) {
      const previousFont = runs.length ? runs[runs.length - 1].font : baseFont;
      const isMarkOrJoiner = /\p{M}/u.test(character) || character === "\u200C" || character === "\u200D";
      const selectedFont = /[\u0900-\u097F]/u.test(character)
        ? (devanagariFont ?? baseFont)
        : /[\u0980-\u09FF]/u.test(character)
          ? (bengaliFont ?? baseFont)
          : (isMarkOrJoiner && (previousFont === devanagariFont || previousFont === bengaliFont)
            ? previousFont
            : baseFont);
      const last = runs[runs.length - 1];
      if (last && last.font === selectedFont) last.text += character;
      else runs.push({ text: character, font: selectedFont });
    }
    return runs;
  };

  const measureText = (value: string, size: number, baseFont: typeof font) =>
    splitTextRuns(value, baseFont).reduce(
      (width, run) => width + run.font.widthOfTextAtSize(run.text, size),
      0,
    );

  const drawUnicodeText = (
    target: typeof page,
    value: unknown,
    options: Parameters<typeof target.drawText>[1],
  ) => {
    const text = String(value ?? "");
    const size = options.size ?? 12;
    const baseFont = options.font ?? font;
    let cursorX = options.x ?? 0;
    for (const run of splitTextRuns(text, baseFont)) {
      target.drawText(run.text, { ...options, x: cursorX, font: run.font });
      cursorX += run.font.widthOfTextAtSize(run.text, size);
    }
  };

  const wrapLines = (value: unknown, size: number, maxWidth: number, strong = false) => {
    const selectedFont = strong ? bold : font;
    const words = clean(value).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && measureText(candidate, size, selectedFont) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  };

  const nowUtc = new Date();
  const istMs = nowUtc.getTime() + 330 * 60 * 1000;
  const istIso = new Date(istMs).toISOString();
  const issuedDate = istIso.slice(0, 10);
  const issuedTime = `${istIso.slice(11, 16)} IST`;
  const rxShortId = String(prescription.id ?? "").slice(0, 8).toUpperCase();
  const docDisplay = /^dr\.?\s/i.test(clean(doctor.full_name))
    ? clean(doctor.full_name)
    : `Dr. ${clean(doctor.full_name)}`;
  const docExpLabel = Number(doctor.years_experience ?? 0) > 0
    ? `${Number(doctor.years_experience)} yrs experience`
    : "Verified Clinician";

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 156;

  const drawPageFrameAndHeader = (target: typeof page, isContinuation = false) => {
    // Crisp stationary outer frame + subtle inner corner ticks
    target.drawRectangle({
      x: 16, y: 16, width: pageWidth - 32, height: pageHeight - 32,
      color: white, borderColor: indigo100, borderWidth: 1,
    });
    target.drawRectangle({ x: 16, y: pageHeight - 21, width: pageWidth - 32, height: 5, color: indigo700 });
    target.drawRectangle({ x: 16, y: pageHeight - 23.5, width: 130, height: 2.5, color: crimson });

    // Subtle Rx background watermark in page center
    drawUnicodeText(target, "Rx", {
      x: pageWidth / 2 - 96, y: pageHeight / 2 - 48,
      size: 168, font: bold, color: watermarkInk,
    });

    // Authoritative medical letterhead band
    target.drawRectangle({
      x: 16, y: pageHeight - 110, width: pageWidth - 32, height: 89,
      color: paperSoft,
    });
    target.drawLine({
      start: { x: 16, y: pageHeight - 110 },
      end: { x: pageWidth - 16, y: pageHeight - 110 },
      thickness: 1,
      color: border,
    });

    // Left: MedLive Geometric Emblem + Brand Title
    target.drawCircle({ x: margin + 20, y: pageHeight - 62, size: 19, color: indigo700 });
    target.drawCircle({ x: margin + 20, y: pageHeight - 62, size: 15.5, color: white });
    target.drawRectangle({ x: margin + 17.2, y: pageHeight - 71, width: 5.6, height: 18, color: crimson });
    target.drawRectangle({ x: margin + 11, y: pageHeight - 64.8, width: 18, height: 5.6, color: crimson });

    drawUnicodeText(target, "MEDLIVE", { x: margin + 48, y: pageHeight - 54, size: 18.5, font: bold, color: slate900 });
    drawUnicodeText(target, "DIGITAL TELEMEDICINE CLINIC & VERIFIED RX", {
      x: margin + 48, y: pageHeight - 68, size: 7.2, font: bold, color: indigo700,
    });
    drawUnicodeText(target, "Telemedicine Practice Guidelines Compliant Electronic Record", {
      x: margin + 48, y: pageHeight - 80, size: 6.8, font: italic, color: muted,
    });

    // Right: Issuing Physician Credential + RX Ref pill
    target.drawRectangle({
      x: pageWidth - margin - 182, y: pageHeight - 98, width: 182, height: 64,
      color: white, borderColor: border, borderWidth: 0.8,
    });
    target.drawRectangle({
      x: pageWidth - margin - 182, y: pageHeight - 52, width: 182, height: 18,
      color: indigo700,
    });
    drawUnicodeText(target, `RX REF: RX-${rxShortId}`, {
      x: pageWidth - margin - 172, y: pageHeight - 46, size: 8, font: bold, color: white,
    });
    drawUnicodeText(target, docDisplay.slice(0, 30), {
      x: pageWidth - margin - 172, y: pageHeight - 66, size: 9, font: bold, color: slate900,
    });
    drawUnicodeText(target, `Reg: ${clean(doctor.registration_number || "Verified").slice(0, 26)}`, {
      x: pageWidth - margin - 172, y: pageHeight - 79, size: 7.2, font, color: muted,
    });
    drawUnicodeText(target, `Issued ${issuedDate} | ${issuedTime}`, {
      x: pageWidth - margin - 172, y: pageHeight - 91, size: 7.2, font: bold, color: teal700,
    });

    // Metadata strip below letterhead
    target.drawRectangle({
      x: margin, y: pageHeight - 134, width: contentWidth, height: 18,
      color: indigo50, borderColor: indigo100, borderWidth: 0.6,
    });
    drawUnicodeText(target, 
      isContinuation
        ? `CONTINUED PRESCRIPTION | RX-${rxShortId} | Patient: ${clean(consultation.patient_display_name || "Patient").slice(0, 28)}`
        : `AUDIO TELECONSULTATION | Specialty: ${clean(consultation.specialty || "General Medicine").slice(0, 26)} | Channel: End-to-End Clinical Call`,
      { x: margin + 10, y: pageHeight - 128, size: 7.4, font: bold, color: indigo700 },
    );
  };
  drawPageFrameAndHeader(page, false);

  const addPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - 156;
    drawPageFrameAndHeader(page, true);
  };

  const sectionHeader = (title: string, badge = "", accent = indigo700, pillBg = indigo50) => {
    if (y < 130) addPage();
    page.drawRectangle({
      x: margin, y: y - 7, width: contentWidth, height: 22,
      color: pillBg, borderColor: border, borderWidth: 0.5,
    });
    page.drawRectangle({ x: margin, y: y - 7, width: 4, height: 22, color: accent });
    drawUnicodeText(page, clean(title).toUpperCase(), { x: margin + 12, y: y + 1, size: 8.2, font: bold, color: accent });
    if (badge) {
      const bText = clean(badge);
      const bWidth = bold.widthOfTextAtSize(bText, 7.2) + 14;
      page.drawRectangle({
        x: pageWidth - margin - bWidth - 6, y: y - 3, width: bWidth, height: 14,
        color: white, borderColor: accent, borderWidth: 0.6,
      });
      drawUnicodeText(page, bText, {
        x: pageWidth - margin - bWidth + 1, y: y + 1.5, size: 7.2, font: bold, color: accent,
      });
    }
    y -= 28;
  };

  // Dual Metadata Cards: Patient & Prescribing Physician
  const cardGap = 12;
  const cardWidth = (contentWidth - cardGap) / 2;
  const cardHeight = 82;
  const cardTop = y + 10;

  // Patient Card
  page.drawRectangle({
    x: margin, y: cardTop - cardHeight, width: cardWidth, height: cardHeight,
    color: white, borderColor: border, borderWidth: 0.8,
  });
  page.drawRectangle({ x: margin, y: cardTop - 20, width: cardWidth, height: 20, color: paperSoft });
  page.drawLine({
    start: { x: margin, y: cardTop - 20 },
    end: { x: margin + cardWidth, y: cardTop - 20 },
    thickness: 0.6, color: border,
  });
  drawUnicodeText(page, "PATIENT DETAILS", { x: margin + 12, y: cardTop - 13, size: 7, font: bold, color: indigo700 });
  drawUnicodeText(page, clean(consultation.patient_display_name || "Patient").slice(0, 34), {
    x: margin + 12, y: cardTop - 37, size: 11.5, font: bold, color: slate900,
  });
  drawUnicodeText(page, `Consultation ID: ${clean(prescription.consultation_id).slice(0, 18)}...`, {
    x: margin + 12, y: cardTop - 53, size: 8, font, color: muted,
  });
  drawUnicodeText(page, `Specialty: ${clean(consultation.specialty || "General Medicine").slice(0, 32)}`, {
    x: margin + 12, y: cardTop - 67, size: 8, font: bold, color: teal700,
  });

  // Physician Card
  const docX = margin + cardWidth + cardGap;
  page.drawRectangle({
    x: docX, y: cardTop - cardHeight, width: cardWidth, height: cardHeight,
    color: white, borderColor: border, borderWidth: 0.8,
  });
  page.drawRectangle({ x: docX, y: cardTop - 20, width: cardWidth, height: 20, color: paperSoft });
  page.drawLine({
    start: { x: docX, y: cardTop - 20 },
    end: { x: docX + cardWidth, y: cardTop - 20 },
    thickness: 0.6, color: border,
  });
  drawUnicodeText(page, "PRESCRIBING CLINICIAN", { x: docX + 12, y: cardTop - 13, size: 7, font: bold, color: indigo700 });
  drawUnicodeText(page, docDisplay.slice(0, 34), {
    x: docX + 12, y: cardTop - 37, size: 11.5, font: bold, color: slate900,
  });
  drawUnicodeText(page, `Reg No: ${clean(doctor.registration_number || "Verified").slice(0, 28)} | ${docExpLabel}`, {
    x: docX + 12, y: cardTop - 53, size: 8, font, color: muted,
  });
  drawUnicodeText(page, `Council: ${clean(doctor.registration_council || "Medical Council").slice(0, 32)}`, {
    x: docX + 12, y: cardTop - 67, size: 8, font, color: muted,
  });
  y = cardTop - cardHeight - 18;

  // Presenting Symptoms + Clinical Diagnosis Card
  sectionHeader("Clinical Assessment & Diagnosis", "VERIFIED CONSULTATION", crimson, crimson50);
  const symText = clean(consultation.symptoms_summary || "").trim();
  const diagLines = wrapLines(prescription.diagnosis || "General Clinical Consultation", 11, contentWidth - 28, true);
  const symLines = symText ? wrapLines(`Chief Concern: ${symText}`, 8.6, contentWidth - 28, false) : [];
  const diagBoxH = Math.max(38, diagLines.length * 14.5 + (symLines.length ? symLines.length * 12 + 8 : 0) + 16);
  if (y - diagBoxH < 92) addPage();
  page.drawRectangle({
    x: margin, y: y - diagBoxH + 10, width: contentWidth, height: diagBoxH,
    color: white, borderColor: border, borderWidth: 0.8,
  });
  page.drawRectangle({
    x: margin, y: y - diagBoxH + 10, width: 3.5, height: diagBoxH, color: crimson,
  });
  let diagY = y - 6;
  for (const dl of diagLines) {
    drawUnicodeText(page, dl, { x: margin + 14, y: diagY, size: 11, font: bold, color: slate900 });
    diagY -= 14.5;
  }
  if (symLines.length > 0) {
    diagY -= 4;
    for (const sl of symLines) {
      drawUnicodeText(page, sl, { x: margin + 14, y: diagY, size: 8.6, font: italic, color: muted });
      diagY -= 12;
    }
  }
  y -= diagBoxH + 10;

  // Structured Medication Table with Rx badge
  sectionHeader(
    "Rx - Prescribed Medications",
    `${medicines.length} ${medicines.length === 1 ? "MEDICINE" : "MEDICINES"}`,
    indigo700,
    indigo50,
  );
  const colIdx = margin + 10;
  const colMed = margin + 34;
  const colDose = margin + 216;
  const colFreq = margin + 314;
  const colDur = margin + 436;
  const medW = 174;
  const doseW = 90;
  const freqW = 114;
  const durW = contentWidth - 442;

  const drawMedTableHeader = () => {
    page.drawRectangle({ x: margin, y: y - 7, width: contentWidth, height: 22, color: slate900 });
    drawUnicodeText(page, "#", { x: colIdx + 2, y: y + 0.5, size: 7.4, font: bold, color: white });
    drawUnicodeText(page, "MEDICINE / FORMULATION", { x: colMed, y: y + 0.5, size: 7.4, font: bold, color: white });
    drawUnicodeText(page, "DOSAGE", { x: colDose, y: y + 0.5, size: 7.4, font: bold, color: white });
    drawUnicodeText(page, "FREQUENCY / TIMING", { x: colFreq, y: y + 0.5, size: 7.4, font: bold, color: white });
    drawUnicodeText(page, "DURATION", { x: colDur, y: y + 0.5, size: 7.4, font: bold, color: white });
    y -= 9;
  };

  if (y < 120) addPage();
  drawMedTableHeader();

  for (let i = 0; i < medicines.length; i++) {
    const item = medicines[i] ?? {};
    const nameLines = wrapLines(item.name || "Medicine", 9.6, medW, true);
    const doseLines = wrapLines(item.dose || "-", 8.8, doseW, false);
    const freqLines = wrapLines(item.frequency || "-", 8.8, freqW, false);
    const durLines = wrapLines(item.duration || "-", 8.8, Math.max(55, durW), false);
    const maxRows = Math.max(nameLines.length, doseLines.length, freqLines.length, durLines.length);
    const rowHeight = Math.max(32, 16 + maxRows * 12.5);
    if (y - rowHeight < 92) {
      addPage();
      drawMedTableHeader();
    }

    page.drawRectangle({
      x: margin, y: y - rowHeight, width: contentWidth, height: rowHeight,
      color: i % 2 === 0 ? white : zebra,
      borderColor: border, borderWidth: 0.6,
    });
    page.drawCircle({ x: colIdx + 6, y: y - 16, size: 7.5, color: indigo700 });
    drawUnicodeText(page, String(i + 1), {
      x: colIdx + (i + 1 >= 10 ? 2.2 : 3.8), y: y - 18.5, size: 7, font: bold, color: white,
    });

    const ry = y - 16;
    nameLines.forEach((ln, idx) => drawUnicodeText(page, ln, { x: colMed, y: ry - idx * 12.2, size: 9.6, font: bold, color: slate900 }));
    doseLines.forEach((ln, idx) => drawUnicodeText(page, ln, { x: colDose, y: ry - idx * 12.2, size: 8.8, font, color: slate900 }));
    freqLines.forEach((ln, idx) => drawUnicodeText(page, ln, { x: colFreq, y: ry - idx * 12.2, size: 8.8, font, color: slate900 }));
    durLines.forEach((ln, idx) => drawUnicodeText(page, ln, { x: colDur, y: ry - idx * 12.2, size: 8.8, font: bold, color: indigo700 }));

    y -= rowHeight;
  }
  y -= 18;

  if (prescription.instructions) {
    sectionHeader("Clinical Advice & Care Instructions", "PATIENT GUIDANCE", teal700, teal50);
    const instLines = wrapLines(prescription.instructions, 9.4, contentWidth - 26, false);
    const instH = Math.max(34, instLines.length * 13.5 + 16);
    if (y - instH < 92) addPage();
    page.drawRectangle({
      x: margin, y: y - instH + 10, width: contentWidth, height: instH,
      color: paperSoft, borderColor: border, borderWidth: 0.7,
    });
    let iy = y - 6;
    for (const il of instLines) {
      drawUnicodeText(page, il, { x: margin + 12, y: iy, size: 9.4, font, color: slate900 });
      iy -= 13.5;
    }
    y -= instH + 8;
  }

  if (prescription.follow_up_on) {
    if (y < 130) addPage();
    page.drawRectangle({
      x: margin, y: y - 34, width: contentWidth, height: 34,
      color: amber50, borderColor: rgb(0.95, 0.78, 0.45), borderWidth: 0.8,
    });
    page.drawRectangle({ x: margin, y: y - 34, width: 4, height: 34, color: amber700 });
    drawUnicodeText(page, "SCHEDULED FOLLOW-UP REVIEW", { x: margin + 14, y: y - 14, size: 7.2, font: bold, color: amber700 });
    drawUnicodeText(page, `Recommended follow-up consultation on: ${clean(prescription.follow_up_on)}`, {
      x: margin + 14, y: y - 27, size: 9.8, font: bold, color: slate900,
    });
    y -= 48;
  }

  // Verified Digital Signature + Circular Verification Seal Card
  if (y < 168) addPage();
  const sigBoxH = 98;
  page.drawRectangle({
    x: margin, y: y - sigBoxH + 10, width: contentWidth, height: sigBoxH,
    color: white, borderColor: border, borderWidth: 0.9,
  });
  page.drawRectangle({ x: margin, y: y - 12, width: contentWidth, height: 22, color: paperSoft });
  page.drawLine({
    start: { x: margin, y: y - 12 },
    end: { x: pageWidth - margin, y: y - 12 },
    thickness: 0.6, color: border,
  });
  drawUnicodeText(page, "AUTHORIZED DIGITAL SIGNATURE & COUNCIL SEAL", {
    x: margin + 12, y: y - 4, size: 7.2, font: bold, color: indigo700,
  });

  if (signatureImage) {
    const sigScale = Math.min(1, 145 / signatureImage.width, 38 / signatureImage.height);
    const sigWidth = signatureImage.width * sigScale;
    const sigHeight = signatureImage.height * sigScale;
    page.drawImage(signatureImage, { x: margin + 14, y: y - 20 - sigHeight, width: sigWidth, height: sigHeight });
  } else {
    page.drawLine({
      start: { x: margin + 14, y: y - 48 },
      end: { x: margin + 170, y: y - 48 },
      thickness: 0.8,
      color: border,
    });
  }
  drawUnicodeText(page, docDisplay, { x: margin + 14, y: y - 68, size: 9.6, font: bold, color: slate900 });
  drawUnicodeText(page, 
    clean(`Reg: ${clean(doctor.registration_number || "Verified")} | ${clean(doctor.registration_council || "Registered Medical Practitioner")}`),
    { x: margin + 14, y: y - 80, size: 7.5, font, color: muted },
  );

  // Concentric vector verification stamp + tamper badge on right side
  const sealCx = pageWidth - margin - 146;
  const sealCy = y - 50;
  page.drawCircle({ x: sealCx, y: sealCy, size: 28, color: teal50, borderColor: teal700, borderWidth: 1.2 });
  page.drawCircle({ x: sealCx, y: sealCy, size: 22, color: white, borderColor: teal700, borderWidth: 0.6 });
  drawUnicodeText(page, "VERIFIED", { x: sealCx - 17, y: sealCy + 2, size: 6.5, font: bold, color: teal700 });
  drawUnicodeText(page, "MD RX", { x: sealCx - 12, y: sealCy - 7, size: 6.5, font: bold, color: indigo700 });

  page.drawRectangle({
    x: pageWidth - margin - 112, y: y - 78, width: 100, height: 56,
    color: teal50, borderColor: teal700, borderWidth: 0.8,
  });
  drawUnicodeText(page, "DIGEST STORED SEPARATELY", {
    x: pageWidth - margin - 104, y: y - 34, size: 6.4, font: bold, color: teal700,
  });
  drawUnicodeText(page, `ID: RX-${rxShortId}`, {
    x: pageWidth - margin - 104, y: y - 48, size: 7.2, font: bold, color: slate900,
  });
  drawUnicodeText(page, issuedDate, {
    x: pageWidth - margin - 104, y: y - 60, size: 7, font, color: muted,
  });
  drawUnicodeText(page, "SHA-256 DIGEST", {
    x: pageWidth - margin - 104, y: y - 71, size: 6.5, font: bold, color: indigo700,
  });

  const pages = pdf.getPages();
  pages.forEach((target, index) => {
    target.drawLine({
      start: { x: margin, y: 52 },
      end: { x: pageWidth - margin, y: 52 },
      thickness: 0.7,
      color: border,
    });
    drawUnicodeText(target, "Valid electronic medical prescription generated by Medlive Telehealth. Consult your physician for dosage changes.", {
      x: margin, y: 39, size: 6.7, font: italic, color: muted,
    });
    drawUnicodeText(target, "Integrity digest stored with the signed prescription record.", {
      x: margin, y: 27, size: 6.3, font, color: muted,
    });
    drawUnicodeText(target, `Page ${index + 1} of ${pages.length}`, {
      x: pageWidth - margin - 50, y: 27, size: 7.2, font: bold, color: indigo700,
    });
  });

  const finalPdfBytes = await pdf.save();
  const finalDigest = await crypto.subtle.digest("SHA-256", finalPdfBytes);
  const finalHash = Array.from(new Uint8Array(finalDigest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `prescriptions/${prescription.id}/${crypto.randomUUID()}.pdf`;

  await r2.client.send(new PutObjectCommand({
    Bucket: r2.bucket,
    Key: key,
    Body: finalPdfBytes,
    ContentType: "application/pdf",
    CacheControl: "private, no-store",
    Metadata: { sha256: finalHash, consultation_id: prescription.consultation_id },
  }));

  const base = Deno.env.get("SUPABASE_URL")!;
  const update = await fetch(
    `${base}/rest/v1/prescriptions?id=eq.${prescription.id}&doctor_id=eq.${participant.id}&status=eq.draft`,
    {
      method: "PATCH",
      headers: {
        ...doctorAdminHeaders(),
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "signed", signed_at: new Date().toISOString(), pdf_storage_path: key, pdf_sha256: finalHash }),
    },
  );
  if (!update.ok) {
    const details = await update.text().catch(() => "");
    await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
    throw new Error(
      details
        ? `The PDF was created but the prescription record could not be finalized: ${details.slice(0, 260)}`
        : "The PDF was created but the prescription record could not be finalized.",
    );
  }
  const updatedRows = await update.json();
  if (Array.isArray(updatedRows) && updatedRows.length > 0) {
    return updatedRows[0];
  }
  await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
  const existingRows = await doctorRows("prescriptions", {
    select: "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at",
    id: `eq.${prescription.id}`,
    doctor_id: `eq.${participant.id}`,
    limit: "1",
  });
  if (existingRows?.[0]?.status === "signed") {
    return existingRows[0];
  }
  throw new Error("The PDF was created but the prescription record could not be finalized.");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return response(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return response(401, { error: "A Medlive session is required." });

  let participant: Participant | null;
  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return response(400, { error: "Invalid request body." });
  }

  try {
    participant = await resolveParticipant(token);
    if (!participant) return response(401, { error: "Your session is invalid or expired." });

    const r2 = getR2();
    const action = typeof input.action === "string" ? input.action : "";

    if (action === "prepare-upload") {
      const kind = input.kind;
      const mime = typeof input.mime_type === "string" ? input.mime_type : "";
      const fileName = safeName(typeof input.file_name === "string" ? input.file_name : "document");
      if (!(mime in MIME_LIMITS)) return response(400, { error: "Only PDF, JPEG and PNG files are accepted." });
      const size = Number(input.file_size ?? 0);
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
      const isDoctorSignature = kind === "doctor_signature";
      if (isDoctorSignature && (participant.role !== "doctor" || !["image/jpeg", "image/png"].includes(mime))) {
        return response(403, { error: "Only doctors can upload a PNG or JPG prescription signature." });
      }
      const maxBytes = isDoctorSignature ? 2 * 1024 * 1024
        : kind === "consultation_attachment" ? CHAT_LIMIT : MIME_LIMITS[mime];
      if (!Number.isInteger(size) || size <= 0 || size > maxBytes) return response(413, { error: "The selected file exceeds the allowed size." });

      let key = "";
      if (kind === "patient_record") {
        if (participant.role !== "patient") return response(403, { error: "Patient account required." });
        key = `patients/${participant.id}/records/${crypto.randomUUID()}/${fileName}`;
      } else if (kind === "doctor_credential") {
        if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
        key = `doctors/${participant.id}/credentials/${crypto.randomUUID()}/${fileName}`;
      } else if (kind === "doctor_signature") {
        if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
        const extension = mime === "image/png" ? "png" : "jpg";
        key = `doctors/${participant.id}/signatures/${crypto.randomUUID()}/signature.${extension}`;
      } else if (kind === "consultation_attachment") {
        await requireConsultation(consultationId, participant, ["in_progress"]);
        key = `consultations/${consultationId}/attachments/${crypto.randomUUID()}/${fileName}`;
      } else {
        return response(400, { error: "Unsupported upload category." });
      }

      const uploadUrl = await getSignedUrl(
        r2.client,
        new PutObjectCommand({
          Bucket: r2.bucket,
          Key: key,
          ContentType: mime,
          ContentLength: size,
          CacheControl: "private, no-store",
        }),
        { expiresIn: 300 },
      );
      return response(200, {
        upload_url: uploadUrl,
        object_key: key,
        content_type: mime,
        expires_in: 300,
        max_bytes: maxBytes,
      });
    }

    if (action === "complete-upload") {
      const kind = input.kind;
      const key = typeof input.object_key === "string" ? input.object_key : "";
      const mime = typeof input.mime_type === "string" ? input.mime_type : "";
      if (!key || !(mime in MIME_LIMITS)) return response(400, { error: "Invalid upload metadata." });

      let expectedPrefix = "";
      if (kind === "patient_record" && participant.role === "patient") {
        expectedPrefix = `patients/${participant.id}/records/`;
      } else if (kind === "doctor_credential" && participant.role === "doctor") {
        expectedPrefix = `doctors/${participant.id}/credentials/`;
      } else if (kind === "doctor_signature" && participant.role === "doctor" &&
          ["image/jpeg", "image/png"].includes(mime)) {
        expectedPrefix = `doctors/${participant.id}/signatures/`;
      } else if (kind === "consultation_attachment") {
        const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
        await requireConsultation(consultationId, participant, ["in_progress"]);
        expectedPrefix = `consultations/${consultationId}/attachments/`;
      } else {
        return response(403, { error: "You are not allowed to complete this upload." });
      }
      if (!key.startsWith(expectedPrefix)) return response(403, { error: "Object key does not belong to this account or consultation." });
      const maxBytes = kind === "doctor_signature" ? 2 * 1024 * 1024
        : kind === "consultation_attachment" ? CHAT_LIMIT : MIME_LIMITS[mime];
      const verified = await verifyUploadedObject(r2, key, mime, maxBytes);

      if (kind === "doctor_signature") {
        const currentRows = await doctorRows("doctor_profiles", {
          select: "id,signature_storage_path",
          id: `eq.${participant.id}`,
          limit: "1",
        });
        if (!currentRows?.[0]) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          throw new Error("Complete your professional profile before uploading a prescription signature.");
        }
        const previousKey = currentRows[0].signature_storage_path as string | null;
        const result = await fetch(
          `${Deno.env.get("SUPABASE_URL")}/rest/v1/doctor_profiles?id=eq.${participant.id}`,
          {
            method: "PATCH",
            headers: {
              ...doctorAdminHeaders(),
              "Content-Type": "application/json",
              Prefer: "return=representation",
            },
            body: JSON.stringify({ signature_storage_path: key }),
          },
        );
        if (!result.ok) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          const details = await result.text().catch(() => "");
          throw new Error(details.includes("signature_storage_path")
            ? "The Doctor database is missing the prescription signature column. Apply the Medlive doctor signature migration."
            : "The prescription signature could not be saved to the doctor profile.");
        }
        if (previousKey && previousKey.startsWith(`doctors/${participant.id}/signatures/`) && previousKey !== key) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: previousKey })).catch(() => {});
        }
        return response(201, { signature_storage_path: key, file_size_bytes: verified.size });
      }

      if (kind === "patient_record") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const type = typeof input.record_type === "string" ? input.record_type : "";
        if (!title || title.length > 160 ||
            !["lab_report", "prescription", "imaging", "discharge_summary", "other"].includes(type)) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          return response(400, { error: "A valid record title and type are required." });
        }
        const created = await patientRows(token, "POST", "patient_health_records", {
          patient_id: participant.id,
          record_type: type,
          title,
          storage_path: key,
          mime_type: mime,
          recorded_on: input.recorded_on ?? null,
        });
        const createdRecord = created?.[0];
        if (createdRecord?.id) {
          await syncPatientVaultIndexRow({
            id: String(createdRecord.id),
            patient_id: participant.id,
            record_type: String(createdRecord.record_type ?? type),
            title: String(createdRecord.title ?? title),
            storage_path: String(createdRecord.storage_path ?? key),
            mime_type: createdRecord.mime_type ?? mime,
            recorded_on: createdRecord.recorded_on ?? null,
            created_at: createdRecord.created_at ?? null,
          });
        }
        return response(201, { record: createdRecord, file_size_bytes: verified.size });
      }

      if (kind === "doctor_credential") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const type = typeof input.credential_type === "string" ? input.credential_type : "";
        if (!title || title.length > 160 ||
            !["medical_registration", "degree", "identity", "specialty_certificate", "other"].includes(type)) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          return response(400, { error: "A valid credential title and type are required." });
        }
        const result = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/doctor_credentials`, {
          method: "POST",
          headers: { ...doctorAdminHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
          body: JSON.stringify({
            doctor_id: participant.id,
            credential_type: type,
            title,
            storage_path: key,
          }),
        });
        if (!result.ok) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          throw new Error("Credential metadata could not be saved.");
        }
        return response(201, { credential: (await result.json())?.[0], file_size_bytes: verified.size });
      }

      const consultationId = String(input.consultation_id);
      const fileName = key.split("/").pop() ?? "attachment";
      const messageType = mime.startsWith("image/") ? "image" : "document";
      const insert = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/consultation_messages`, {
        method: "POST",
        headers: { ...doctorAdminHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({
          consultation_id: consultationId,
          sender_id: participant.id,
          message_type: messageType,
          body: fileName,
          storage_path: key,
        }),
      });
      if (!insert.ok) {
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
        throw new Error("Attachment message metadata could not be saved.");
      }
      const message = (await insert.json())?.[0];
      return response(201, {
        message: { ...message, attachment_url: await signGet(r2, key) },
        file_size_bytes: verified.size,
      });
    }

    if (action === "download-url") {
      const kind = input.kind;
      const id = typeof input.id === "string" ? input.id : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) return response(400, { error: "A valid record ID is required." });
      let key = "";

      if (kind === "patient_record" && participant.role === "patient") {
        const rows = await patientRows(token, "GET", `patient_health_records?id=eq.${id}&patient_id=eq.${participant.id}&select=id,storage_path`);
        key = rows?.[0]?.storage_path ?? "";
        if (!key) return response(404, { error: "Medical record not found." });
        if (!key.startsWith(`patients/${participant.id}/records/`)) {
          const downloadUrl = await signLegacyStorageObject(
            PATIENT_URL,
            PATIENT_KEY,
            token,
            "patient-health-records",
            key,
          );
          return response(200, { download_url: downloadUrl, expires_in: 300, legacy: true });
        }
      } else if (kind === "doctor_credential" && participant.role === "doctor") {
        const rows = await doctorRows("doctor_credentials", {
          id: `eq.${id}`, doctor_id: `eq.${participant.id}`, select: "id,storage_path", limit: "1",
        });
        key = rows?.[0]?.storage_path ?? "";
        if (!key) return response(404, { error: "Doctor credential not found." });
        if (!key.startsWith(`doctors/${participant.id}/credentials/`)) {
          const downloadUrl = await signLegacyStorageObject(
            Deno.env.get("SUPABASE_URL")!,
            DOCTOR_KEY,
            token,
            "doctor-credentials",
            key,
          );
          return response(200, { download_url: downloadUrl, expires_in: 300, legacy: true });
        }
      } else if (kind === "consultation_attachment") {
        const rows = await doctorRows("consultation_messages", {
          id: `eq.${id}`, select: "id,consultation_id,storage_path", limit: "1",
        });
        const message = rows?.[0];
        if (!message?.consultation_id) return response(404, { error: "Attachment not found." });
        await requireConsultation(message.consultation_id, participant, ["in_progress", "completed"]);
        key = message.storage_path ?? "";
      } else if (kind === "prescription") {
        const rows = await doctorRows("prescriptions", {
          id: `eq.${id}`, select: "id,consultation_id,patient_id,doctor_id,status,pdf_storage_path", limit: "1",
        });
        const prescription = rows?.[0];
        if (!prescription || prescription.status !== "signed") return response(404, { error: "Issued prescription not found." });
        const isPatient = participant.role === "patient" && prescription.patient_id === participant.id;
        const isDoctor = participant.role === "doctor" && prescription.doctor_id === participant.id;
        if (!isPatient && !isDoctor) return response(403, { error: "You are not allowed to open this prescription." });
        key = prescription.pdf_storage_path ?? "";
      } else {
        return response(403, { error: "You are not allowed to open this file." });
      }
      if (!key) return response(404, { error: "The file record has no R2 object." });
      return response(200, { download_url: await signGet(r2, key), expires_in: 300 });
    }

    if (action === "delete-patient-record") {
      if (participant.role !== "patient") return response(403, { error: "Patient account required." });
      const id = typeof input.id === "string" ? input.id : "";
      const rows = await patientRows(token, "GET", `patient_health_records?id=eq.${id}&patient_id=eq.${participant.id}&select=id,storage_path`);
      const key = rows?.[0]?.storage_path;
      if (!key) return response(404, { error: "Medical record not found." });
      const r2Prefix = `patients/${participant.id}/records/`;
      if (key.startsWith(r2Prefix) && !key.split("/").includes("..")) {
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      } else {
        // The row was fetched by ID and authenticated patient_id. Legacy keys use the
        // authenticated Storage API, never the R2 bucket.
        if (key.startsWith("/") || key.includes("\\\\") || key.split("/").includes("..")) {
          return response(400, { error: "The medical record storage reference is invalid." });
        }
        await deleteLegacyStorageObject(
          PATIENT_URL,
          PATIENT_KEY,
          token,
          "patient-health-records",
          key,
        );
      }
      await patientRows(token, "DELETE", `patient_health_records?id=eq.${id}&patient_id=eq.${participant.id}`);
      await deletePatientVaultIndexRow(id, participant.id);
      return response(200, { deleted: true });
    }

    if (action === "issue-prescription") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const prescriptionId = typeof input.prescription_id === "string" ? input.prescription_id : "";
      const issued = await issuePrescription(r2, participant, prescriptionId);
      const doctorUrl = Deno.env.get("SUPABASE_URL") ?? "";
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      if (doctorUrl && serviceKey && issued?.patient_id) {
        try {
          await fetch(`${doctorUrl}/functions/v1/push-tokens`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceKey,
              "Authorization": `Bearer ${serviceKey}`,
              "x-medlive-internal-key": serviceKey,
            },
            body: JSON.stringify({
              action: "dispatch",
              app_target: "medlive_patient",
              user_ids: [String(issued.patient_id)],
              notification_type: "prescription_issued",
              channel: "medlive_updates",
              title: "Digital Prescription Ready",
              body: `Your doctor signed your prescription${issued.diagnosis ? ` for ${String(issued.diagnosis).slice(0, 60)}` : ""}. Tap to open.`,
              data: {
                consultation_id: String(issued.consultation_id ?? ""),
                prescription_id: String(issued.id ?? prescriptionId),
              },
            }),
            signal: AbortSignal.timeout(2500),
          });
        } catch (err) {
          console.error("Prescription push dispatch warning:", err);
        }
      }
      const { pdf_storage_path: _internalPdfStoragePath, ...patientSafePrescription } = issued;
      return response(200, { prescription: patientSafePrescription });
    }

    if (action === "list-patient-prescriptions") {
      if (participant.role !== "patient") return response(403, { error: "Patient account required." });
      const rows = await doctorRows("prescriptions", {
        select: "id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,created_at,pdf_sha256",
        patient_id: `eq.${participant.id}`,
        status: "eq.signed",
        order: "signed_at.desc,created_at.desc",
        limit: "100",
      });
      return response(200, { prescriptions: rows });
    }

    if (action === "sync-patient-vault-index") {
      if (participant.role !== "patient") return response(403, { error: "Patient account required." });
      const rows = Array.isArray(input.records) ? input.records.slice(0, 60) : [];
      for (const raw of rows) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const id = typeof r.id === "string" ? r.id.trim() : "";
        const title = typeof r.title === "string" ? r.title.trim() : "";
        const recordType = typeof r.record_type === "string" ? r.record_type.trim() : "other";
        const storagePath = typeof r.storage_path === "string" ? r.storage_path.trim() : "";
        if (!/^[0-9a-f-]{36}$/i.test(id) || !title || !storagePath) continue;
        await syncPatientVaultIndexRow({
          id,
          patient_id: participant.id,
          record_type: recordType,
          title,
          storage_path: storagePath,
          mime_type: typeof r.mime_type === "string" ? r.mime_type : null,
          recorded_on: typeof r.recorded_on === "string" ? r.recorded_on : null,
          created_at: typeof r.created_at === "string" ? r.created_at : null,
        });
      }
      return response(200, { synced: true });
    }

    if (action === "doctor-patient-context") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
      const { patientId, vaultUnlocked } = await verifyActiveConsultationForDoctor(consultationId, participant.id);
      if (!vaultUnlocked) {
        return response(200, {
          patient_id: patientId,
          consultation_id: consultationId,
          vault_unlocked: false,
          locked_reason: "Patient Health Vault and full prior cross-visit records are available only during an active consultation call.",
          health_vault: [],
          previous_consultations: [],
        });
      }

      // 1) Load patient Health Vault records (Patient service role if present + Doctor mirror + R2 object prefix fallback).
      const vaultByPath = new Map<string, Record<string, unknown>>();
      const remoteVault = await patientAdminRows(
        `patient_health_records?patient_id=eq.${encodeURIComponent(patientId)}&select=id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at&order=created_at.desc&limit=50`,
      );
      if (Array.isArray(remoteVault)) {
        for (const rec of remoteVault) {
          if (rec?.storage_path) {
            vaultByPath.set(String(rec.storage_path), { ...rec });
          }
        }
      }
      const indexedVault = await doctorRows("patient_health_vault_index", {
        patient_id: `eq.${patientId}`,
        select: "id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at",
        order: "created_at.desc",
        limit: "50",
      }).catch(() => []);
      if (Array.isArray(indexedVault)) {
        for (const rec of indexedVault) {
          if (rec?.storage_path && !vaultByPath.has(String(rec.storage_path))) {
            vaultByPath.set(String(rec.storage_path), { ...rec });
          }
        }
      }
      try {
        const listed = await r2.client.send(new ListObjectsV2Command({
          Bucket: r2.bucket,
          Prefix: `patients/${patientId}/records/`,
          MaxKeys: 50,
        }));
        for (const obj of listed.Contents ?? []) {
          const objKey = obj.Key ?? "";
          if (!objKey || vaultByPath.has(objKey)) continue;
          const fileName = objKey.split("/").pop() ?? "Uploaded Health Record";
          const isPdf = fileName.toLowerCase().endsWith(".pdf");
          const isPng = fileName.toLowerCase().endsWith(".png");
          vaultByPath.set(objKey, {
            id: objKey,
            patient_id: patientId,
            record_type: "health_vault",
            title: fileName,
            storage_path: objKey,
            mime_type: isPdf ? "application/pdf" : isPng ? "image/png" : "image/jpeg",
            recorded_on: obj.LastModified ? obj.LastModified.toISOString().slice(0, 10) : null,
            created_at: obj.LastModified ? obj.LastModified.toISOString() : null,
          });
        }
      } catch (err) {
        console.error("R2 vault listing warning:", err);
      }

      const healthVault = await Promise.all(
        Array.from(vaultByPath.values()).map(async (item) => {
          const storagePath = String(item.storage_path ?? "");
          const downloadUrl = storagePath.startsWith(`patients/${patientId}/records/`)
            ? await signGet(r2, storagePath).catch(() => null)
            : null;
          return { ...item, download_url: downloadUrl };
        }),
      );

      // 2) Load ALL previous consultations of this patient across the platform + complete notes/Rx/transcripts/chat.
      const prevConsultations = await doctorRows("consultation_requests", {
        patient_id: `eq.${patientId}`,
        id: `neq.${consultationId}`,
        status: "eq.completed",
        // Keep every non-optional field required by PatientConsultation in the Rust client.
        select: "id,doctor_id,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at",
        order: "created_at.desc",
        limit: "25",
      }).catch(() => []);

      const prevList = Array.isArray(prevConsultations) ? prevConsultations : [];
      const priorIds = prevList.map((c: Record<string, unknown>) => String(c.id ?? "")).filter(Boolean);
      const doctorIds = Array.from(
        new Set(prevList.map((c: Record<string, unknown>) => String(c.doctor_id ?? "")).filter((id) => /^[0-9a-f-]{36}$/i.test(id))),
      );

      let doctorMap = new Map<string, Record<string, unknown>>();
      if (doctorIds.length > 0) {
        const docs = await doctorRows("doctor_profiles", {
          id: `in.(${doctorIds.join(",")})`,
          select: "id,full_name,years_experience,registration_number,registration_council",
        }).catch(() => []);
        if (Array.isArray(docs)) {
          doctorMap = new Map(docs.map((d: Record<string, unknown>) => [String(d.id), d]));
        }
      }

      let notesByCid = new Map<string, Record<string, unknown>>();
      let rxByCid = new Map<string, Array<Record<string, unknown>>>();
      let msgsByCid = new Map<string, Array<Record<string, unknown>>>();
      let txSumByCid = new Map<string, Record<string, unknown>>();
      let txSegByCid = new Map<string, Array<Record<string, unknown>>>();

      if (priorIds.length > 0) {
        const inFilter = `in.(${priorIds.join(",")})`;
        const [notes, rxRows, msgRows, sumRows, segRows] = await Promise.all([
          doctorRows("clinical_notes", {
            consultation_id: inFilter,
            approved_at: "not.is.null",
            select: "id,consultation_id,subjective,objective,assessment,plan,approved_at,created_at,updated_at",
            order: "created_at.desc",
            limit: "100",
          }).catch(() => []),
          doctorRows("prescriptions", {
            consultation_id: inFilter,
            status: "eq.signed",
            select: "id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,created_at,pdf_sha256",
            order: "created_at.desc",
            limit: "100",
          }).catch(() => []),
          doctorRows("consultation_messages", {
            consultation_id: inFilter,
            select: "id,consultation_id,sender_id,message_type,body,created_at",
            order: "created_at.asc",
            limit: "400",
          }).catch(() => []),
          doctorRows("consultation_transcript_summaries", {
            consultation_id: inFilter,
            select: "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at",
            limit: "50",
          }).catch(() => []),
          doctorRows("consultation_transcript_segments", {
            consultation_id: inFilter,
            audio_call_session_id: "not.is.null",
            select: "id,consultation_id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
            order: "started_at_ms.asc,seq.asc",
            limit: "800",
          }).catch(() => []),
        ]);

        if (Array.isArray(notes)) {
          for (const n of notes) {
            const cid = String(n.consultation_id ?? "");
            if (cid && !notesByCid.has(cid)) notesByCid.set(cid, n);
          }
        }
        if (Array.isArray(rxRows)) {
          for (const rx of rxRows) {
            const cid = String(rx.consultation_id ?? "");
            if (!cid) continue;
            const list = rxByCid.get(cid) ?? [];
            list.push(rx);
            rxByCid.set(cid, list);
          }
        }
        if (Array.isArray(msgRows)) {
          for (const m of msgRows) {
            const cid = String(m.consultation_id ?? "");
            if (!cid) continue;
            const list = msgsByCid.get(cid) ?? [];
            list.push(m);
            msgsByCid.set(cid, list);
          }
        }
        if (Array.isArray(sumRows)) {
          for (const s of sumRows) {
            const cid = String(s.consultation_id ?? "");
            if (cid) txSumByCid.set(cid, s);
          }
        }
        if (Array.isArray(segRows)) {
          for (const seg of segRows) {
            const cid = String(seg.consultation_id ?? "");
            if (!cid) continue;
            const list = txSegByCid.get(cid) ?? [];
            list.push(seg);
            txSegByCid.set(cid, list);
          }
        }
      }

      const previousConsultations = prevList.map((c: Record<string, unknown>) => {
        const cid = String(c.id ?? "");
        const docId = String(c.doctor_id ?? "");
        return {
          consultation: c,
          doctor: doctorMap.get(docId) ?? null,
          clinical_note: notesByCid.get(cid) ?? null,
          prescriptions: rxByCid.get(cid) ?? [],
          messages: msgsByCid.get(cid) ?? [],
          transcript_summary: txSumByCid.get(cid) ?? null,
          transcript_segments: txSegByCid.get(cid) ?? [],
        };
      });

      return response(200, {
        patient_id: patientId,
        consultation_id: consultationId,
        vault_unlocked: true,
        locked_reason: null,
        health_vault: healthVault,
        previous_consultations: previousConsultations,
      });
    }

    if (action === "doctor-vault-download-url") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
      const kind = typeof input.kind === "string" ? input.kind : "";
      const itemId = typeof input.id === "string" ? input.id.trim() : "";
      const storagePathArg = typeof input.storage_path === "string" ? input.storage_path.trim() : "";
      const { patientId, vaultUnlocked } = await verifyActiveConsultationForDoctor(consultationId, participant.id);
      if (!vaultUnlocked) {
        return response(403, {
          error: "Patient Health Vault & prior attachments are only available during an active consultation or call.",
        });
      }

      let key = "";
      if (kind === "patient_vault") {
        if (storagePathArg && isPatientVaultObjectKey(storagePathArg, patientId)) {
          key = storagePathArg;
        } else if (/^[0-9a-f-]{36}$/i.test(itemId)) {
          const indexed = await doctorRows("patient_health_vault_index", {
            id: `eq.${itemId}`,
            patient_id: `eq.${patientId}`,
            select: "storage_path",
            limit: "1",
          }).catch(() => []);
          const indexedKey = typeof indexed?.[0]?.storage_path === "string"
            ? indexed[0].storage_path
            : "";
          if (isPatientVaultObjectKey(indexedKey, patientId)) {
            key = indexedKey;
          }
        }
      } else if (kind === "prior_prescription") {
        const rxRows = await doctorRows("prescriptions", {
          id: `eq.${itemId}`,
          patient_id: `eq.${patientId}`,
          status: "eq.signed",
          select: "id,status,pdf_storage_path",
          limit: "1",
        });
        key = rxRows?.[0]?.status === "signed" ? rxRows[0].pdf_storage_path ?? "" : "";
      } else if (kind === "prior_attachment") {
        const msgRows = await doctorRows("consultation_messages", {
          id: `eq.${itemId}`,
          select: "id,consultation_id,storage_path",
          limit: "1",
        });
        const msg = msgRows?.[0];
        if (!msg?.consultation_id) return response(404, { error: "Attachment not found." });
        const ownerRows = await doctorRows("consultation_requests", {
          id: `eq.${msg.consultation_id}`,
          patient_id: `eq.${patientId}`,
          select: "id",
          limit: "1",
        });
        if (!ownerRows?.[0]) return response(403, { error: "Attachment does not belong to this patient." });
        key = msg.storage_path ?? "";
      }

      if (!key) return response(404, { error: "File record not found." });
      return response(200, { download_url: await signGet(r2, key), expires_in: 300 });
    }

    return response(400, { error: "Unsupported file operation." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected file service error.";
    if (message.includes("R2 is not configured")) {
      const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]
        .filter((name) => !Deno.env.get(name));
      console.error("r2-files configuration error", {
        code: "R2_NOT_CONFIGURED",
        missing,
      });
      return response(503, {
        code: "R2_NOT_CONFIGURED",
        error: "Private document storage is not configured. Add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME to the Doctor project's Edge Function secrets.",
      });
    }
    if (message.includes("SUPABASE_SERVICE_ROLE_KEY")) {
      console.error("r2-files configuration error", {
        code: "SUPABASE_ADMIN_KEY_MISSING",
      });
      return response(503, {
        code: "SUPABASE_ADMIN_KEY_MISSING",
        error: "Doctor project server credentials are not available.",
      });
    }
    console.error("r2-files request failed", {
      message,
    });
    return response(400, { error: message });
  }
});
