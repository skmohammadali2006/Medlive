import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "npm:@aws-sdk/client-s3@3.850.0";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3.850.0";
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
    select: "id,patient_id,doctor_id,patient_display_name,status,specialty",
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
    select: "id,full_name,registration_number,registration_council,verification_status,signature_storage_path",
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
  pdf.setTitle("Medlive Digital Prescription");
  pdf.setAuthor("Medlive Care");
  pdf.setSubject("Verified Doctor-Approved Teleconsultation Prescription");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 38;
  const contentWidth = pageWidth - margin * 2;
  const navy = rgb(0.055, 0.133, 0.227);
  const teal = rgb(0.055, 0.455, 0.467);
  const brand = rgb(0.74, 0.12, 0.17);
  const ink = rgb(0.11, 0.145, 0.195);
  const muted = rgb(0.41, 0.455, 0.515);
  const softBg = rgb(0.968, 0.976, 0.988);
  const tealPale = rgb(0.925, 0.972, 0.972);
  const pale = rgb(0.992, 0.945, 0.949);
  const border = rgb(0.865, 0.89, 0.925);
  const issuedStamp = `${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC`;
  const rxShortId = String(prescription.id ?? "").slice(0, 8).toUpperCase();

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 134;

  const drawHeader = (target: typeof page) => {
    // Deep clinical navy header + subtle medical crimson accent stripe
    target.drawRectangle({ x: 0, y: pageHeight - 98, width: pageWidth, height: 98, color: navy });
    target.drawRectangle({ x: 0, y: pageHeight - 102, width: pageWidth, height: 4, color: brand });
    // White cross medallion
    target.drawCircle({ x: margin + 22, y: pageHeight - 49, size: 20, color: rgb(1, 1, 1) });
    target.drawRectangle({ x: margin + 18.5, y: pageHeight - 59, width: 7, height: 20, color: brand });
    target.drawRectangle({ x: margin + 12, y: pageHeight - 52.5, width: 20, height: 7, color: brand });

    target.drawText("MEDLIVE", { x: margin + 54, y: pageHeight - 45, size: 20, font: bold, color: rgb(1, 1, 1) });
    target.drawText("VERIFIED DIGITAL TELECONSULTATION PRESCRIPTION", {
      x: margin + 54, y: pageHeight - 62, size: 7.5, font: bold, color: rgb(0.74, 0.83, 0.93),
    });

    // Right verification badge
    target.drawRectangle({
      x: pageWidth - margin - 156, y: pageHeight - 68, width: 156, height: 38,
      color: rgb(0.095, 0.20, 0.32), borderColor: rgb(0.24, 0.42, 0.62), borderWidth: 0.8,
    });
    target.drawText(`RX-${rxShortId}`, {
      x: pageWidth - margin - 144, y: pageHeight - 45, size: 10, font: bold, color: rgb(1, 1, 1),
    });
    target.drawText(`Issued: ${issuedStamp}`, {
      x: pageWidth - margin - 144, y: pageHeight - 59, size: 6.8, font, color: rgb(0.78, 0.86, 0.95),
    });
  };
  drawHeader(page);

  const addPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - 130;
    drawHeader(page);
  };
  const clean = (value: unknown) => String(value ?? "")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\xFF]/g, "?");
  const wrapLines = (value: unknown, size: number, maxWidth: number, strong = false) => {
    const selectedFont = strong ? bold : font;
    const words = clean(value).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && selectedFont.widthOfTextAtSize(candidate, size) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  };
  const drawWrapped = (value: unknown, x: number, maxWidth: number, size = 10, strong = false, lineHeight = 14, color = ink) => {
    for (const line of wrapLines(value, size, maxWidth, strong)) {
      if (y < 78) addPage();
      page.drawText(line, { x, y, size, font: strong ? bold : font, color });
      y -= lineHeight;
    }
  };
  const sectionHeader = (title: string, accent = navy, pillBg = softBg) => {
    if (y < 120) addPage();
    page.drawRectangle({ x: margin, y: y - 6, width: contentWidth, height: 22, color: pillBg });
    page.drawRectangle({ x: margin, y: y - 6, width: 3.5, height: 22, color: accent });
    page.drawText(title.toUpperCase(), { x: margin + 12, y: y + 1, size: 8.5, font: bold, color: accent });
    y -= 28;
  };

  // Patient & Physician dual credential cards
  const cardGap = 12;
  const cardWidth = (contentWidth - cardGap) / 2;
  const cardHeight = 76;
  const cardTop = y + 12;

  // Left Card: Patient
  page.drawRectangle({
    x: margin, y: cardTop - cardHeight, width: cardWidth, height: cardHeight,
    color: softBg, borderColor: border, borderWidth: 0.8,
  });
  page.drawText("PATIENT DETAILS", { x: margin + 12, y: cardTop - 16, size: 7, font: bold, color: muted });
  page.drawText(clean(consultation.patient_display_name || "Patient").slice(0, 38), {
    x: margin + 12, y: cardTop - 34, size: 11.5, font: bold, color: ink,
  });
  page.drawText(`Specialty: ${clean(consultation.specialty || "General Medicine").slice(0, 36)}`, {
    x: margin + 12, y: cardTop - 50, size: 8, font, color: muted,
  });
  page.drawText(`Visit ID: ${clean(prescription.consultation_id).slice(0, 18)}`, {
    x: margin + 12, y: cardTop - 63, size: 7.5, font, color: muted,
  });

  // Right Card: Doctor
  const docX = margin + cardWidth + cardGap;
  page.drawRectangle({
    x: docX, y: cardTop - cardHeight, width: cardWidth, height: cardHeight,
    color: softBg, borderColor: border, borderWidth: 0.8,
  });
  page.drawText("PRESCRIBING PHYSICIAN", { x: docX + 12, y: cardTop - 16, size: 7, font: bold, color: muted });
  const docDisplay = /^dr\.?\s/i.test(clean(doctor.full_name)) ? clean(doctor.full_name) : `Dr. ${clean(doctor.full_name)}`;
  page.drawText(docDisplay.slice(0, 38), {
    x: docX + 12, y: cardTop - 34, size: 11.5, font: bold, color: ink,
  });
  page.drawText(`Reg No: ${clean(doctor.registration_number || "Verified").slice(0, 34)}`, {
    x: docX + 12, y: cardTop - 50, size: 8, font, color: muted,
  });
  page.drawText(`Council: ${clean(doctor.registration_council || "Medical Council").slice(0, 34)}`, {
    x: docX + 12, y: cardTop - 63, size: 7.5, font, color: muted,
  });
  y = cardTop - cardHeight - 20;

  // Clinical Diagnosis Banner
  sectionHeader("Clinical Diagnosis / Assessment", brand, pale);
  const diagLines = wrapLines(prescription.diagnosis || "General Clinical Consultation", 11, contentWidth - 24, true);
  const diagBoxH = Math.max(32, diagLines.length * 15 + 14);
  if (y - diagBoxH < 80) addPage();
  page.drawRectangle({
    x: margin, y: y - diagBoxH + 12, width: contentWidth, height: diagBoxH,
    color: rgb(1, 1, 1), borderColor: border, borderWidth: 0.8,
  });
  let diagY = y - 6;
  for (const dl of diagLines) {
    page.drawText(dl, { x: margin + 12, y: diagY, size: 11, font: bold, color: ink });
    diagY -= 15;
  }
  y -= diagBoxH + 10;

  // Structured Medication Table
  sectionHeader("Rx — Prescribed Medications", teal, tealPale);
  const colIdx = margin + 10;
  const colMed = margin + 32;
  const colDose = margin + 215;
  const colFreq = margin + 315;
  const colDur = margin + 435;
  const medW = 175;
  const doseW = 92;
  const freqW = 112;
  const durW = contentWidth - 442;

  if (y < 110) addPage();
  page.drawRectangle({ x: margin, y: y - 6, width: contentWidth, height: 22, color: navy });
  page.drawText("#", { x: colIdx, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  page.drawText("MEDICINE", { x: colMed, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  page.drawText("DOSAGE", { x: colDose, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  page.drawText("FREQUENCY", { x: colFreq, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  page.drawText("DURATION", { x: colDur, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
  y -= 10;

  for (let i = 0; i < medicines.length; i++) {
    const item = medicines[i] ?? {};
    const nameLines = wrapLines(item.name || "Medicine", 9.5, medW, true);
    const doseLines = wrapLines(item.dose || "-", 8.8, doseW, false);
    const freqLines = wrapLines(item.frequency || "-", 8.8, freqW, false);
    const durLines = wrapLines(item.duration || "-", 8.8, Math.max(55, durW), false);
    const maxRows = Math.max(nameLines.length, doseLines.length, freqLines.length, durLines.length);
    const rowHeight = Math.max(30, 14 + maxRows * 12.5);
    if (y - rowHeight < 80) {
      addPage();
      page.drawRectangle({ x: margin, y: y - 6, width: contentWidth, height: 22, color: navy });
      page.drawText("#", { x: colIdx, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
      page.drawText("MEDICINE", { x: colMed, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
      page.drawText("DOSAGE", { x: colDose, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
      page.drawText("FREQUENCY", { x: colFreq, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
      page.drawText("DURATION", { x: colDur, y: y + 1, size: 7.5, font: bold, color: rgb(1, 1, 1) });
      y -= 10;
    }

    page.drawRectangle({
      x: margin, y: y - rowHeight, width: contentWidth, height: rowHeight,
      color: i % 2 === 0 ? rgb(1, 1, 1) : softBg,
      borderColor: border, borderWidth: 0.6,
    });
    page.drawCircle({ x: colIdx + 5, y: y - 15, size: 7.5, color: teal });
    page.drawText(String(i + 1), { x: colIdx + (i + 1 >= 10 ? 1.5 : 3), y: y - 17.5, size: 7, font: bold, color: rgb(1, 1, 1) });

    let ry = y - 16;
    nameLines.forEach((ln, idx) => page.drawText(ln, { x: colMed, y: ry - idx * 12, size: 9.5, font: bold, color: ink }));
    doseLines.forEach((ln, idx) => page.drawText(ln, { x: colDose, y: ry - idx * 12, size: 8.8, font, color: ink }));
    freqLines.forEach((ln, idx) => page.drawText(ln, { x: colFreq, y: ry - idx * 12, size: 8.8, font, color: ink }));
    durLines.forEach((ln, idx) => page.drawText(ln, { x: colDur, y: ry - idx * 12, size: 8.8, font, color: ink }));

    y -= rowHeight;
  }
  y -= 18;

  if (prescription.instructions) {
    sectionHeader("Clinical Advice & Usage Instructions", navy, softBg);
    drawWrapped(prescription.instructions, margin + 8, contentWidth - 16, 9.5, false, 14, ink);
    y -= 10;
  }
  if (prescription.follow_up_on) {
    sectionHeader("Scheduled Follow-Up", teal, tealPale);
    drawWrapped(`Recommended follow-up date: ${prescription.follow_up_on}`, margin + 8, contentWidth - 16, 10, true, 14, navy);
    y -= 12;
  }

  // Verified Digital Signature Card
  if (y < 145) addPage();
  const sigBoxH = 88;
  page.drawRectangle({
    x: margin, y: y - sigBoxH + 10, width: contentWidth, height: sigBoxH,
    color: softBg, borderColor: border, borderWidth: 0.8,
  });
  page.drawText("AUTHORIZED CLINICIAN SIGNATURE", { x: margin + 12, y: y - 6, size: 7, font: bold, color: muted });
  if (signatureImage) {
    const sigScale = Math.min(1, 140 / signatureImage.width, 38 / signatureImage.height);
    const sigWidth = signatureImage.width * sigScale;
    const sigHeight = signatureImage.height * sigScale;
    page.drawImage(signatureImage, { x: margin + 12, y: y - 14 - sigHeight, width: sigWidth, height: sigHeight });
  } else {
    page.drawLine({
      start: { x: margin + 12, y: y - 42 },
      end: { x: margin + 162, y: y - 42 },
      thickness: 0.8,
      color: border,
    });
  }
  page.drawText(docDisplay, { x: margin + 12, y: y - 62, size: 9.5, font: bold, color: ink });
  page.drawText(`Reg: ${clean(doctor.registration_number || "Verified")} • ${clean(doctor.registration_council || "Registered Medical Practitioner")}`, {
    x: margin + 12, y: y - 74, size: 7.5, font, color: muted,
  });

  // Right-side digital authenticity stamp inside signature box
  page.drawRectangle({
    x: pageWidth - margin - 178, y: y - sigBoxH + 22, width: 166, height: 52,
    color: tealPale, borderColor: teal, borderWidth: 0.8,
  });
  page.drawText("SIGNED & TAMPER-VERIFIED", {
    x: pageWidth - margin - 166, y: y - 34, size: 7.5, font: bold, color: teal,
  });
  page.drawText(`Consultation: ${clean(prescription.consultation_id).slice(0, 14)}...`, {
    x: pageWidth - margin - 166, y: y - 48, size: 7, font, color: ink,
  });
  page.drawText(`Rx Ref: RX-${rxShortId}`, {
    x: pageWidth - margin - 166, y: y - 60, size: 7, font: bold, color: navy,
  });

  const pdfBytes = await pdf.save();
  const digest = await crypto.subtle.digest("SHA-256", pdfBytes);
  const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");

  const pages = pdf.getPages();
  pages.forEach((target, index) => {
    target.drawLine({
      start: { x: margin, y: 42 },
      end: { x: pageWidth - margin, y: 42 },
      thickness: 0.7,
      color: border,
    });
    target.drawText(`MedLive Telehealth Digital Rx  |  SHA-256: ${hash.slice(0, 20)}...`, {
      x: margin, y: 27, size: 7, font, color: muted,
    });
    target.drawText(`Page ${index + 1} of ${pages.length}`, {
      x: pageWidth - margin - 52, y: 27, size: 7, font: bold, color: navy,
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
        return response(201, { record: created?.[0], file_size_bytes: verified.size });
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
      if (!key || !key.startsWith(`patients/${participant.id}/records/`)) return response(404, { error: "Medical record not found." });
      if (key.startsWith(`patients/${participant.id}/records/`)) {
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      } else {
        await deleteLegacyStorageObject(
          PATIENT_URL,
          PATIENT_KEY,
          token,
          "patient-health-records",
          key,
        );
      }
      await patientRows(token, "DELETE", `patient_health_records?id=eq.${id}&patient_id=eq.${participant.id}`);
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
      return response(200, { prescription: issued });
    }

    if (action === "list-patient-prescriptions") {
      if (participant.role !== "patient") return response(403, { error: "Patient account required." });
      const rows = await doctorRows("prescriptions", {
        select: "id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,created_at,pdf_storage_path",
        patient_id: `eq.${participant.id}`,
        status: "eq.signed",
        order: "created_at.desc",
        limit: "100",
      });
      return response(200, { prescriptions: rows });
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
