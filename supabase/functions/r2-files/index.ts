import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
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

class ClientRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ClientRequestError";
  }
}
const MEDLIVE_LOGO_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEABAMAAACuXLVVAAAAMFBMVEXtICbuICbtICbuISYAAADmHiXyICfpHiXpHiXqHiXqHiXpHiXqHiXmHCXtICbsICY7Csr3AAAAAXRSTlMAQObYZgAAD9FJREFUeNrtnWtwFFUWgM+dyWsSSLrzMogsDwmuFJIRFBREgRUpASGsq6y6wuBiSstVZ3VxLVnLWOXuFqwW0ZJdjQiRh4jyCKgFS5SXIgKiWSqEIAikgAXz6gaSmUkyQ++P6Znpnnv69mM68GOnfyXTPX2+Pufcc889fe8dcjdc3cMBSYAkQBIgCZAESAIkAZIASYAkwP87QEoiX67cPt/1Jgdw4fGtxQ9avAexOi5wlSxbdrAx+q8w8sZ+ad4rB3DpaNFwDiQx9gkPcF3/4JorA+B87eEJIFAf8wBTzq03e69B5sUvcGwfIAboE4FA5+lzZR3nexjgtlUpIiZeZjjZ8fU1PdkMXX//0SOIjAuE9ulfVvScBrK2XPYHdK4JjP10SkMPaeCNIx5B/yoh7fujPdMKRh3PEY3dtdfcV3tAA9OMygepfcV++wHW1Uui0WulC7O+shtg3QuCCW1J4ux99gKsMSUfAMQHyu0EWPqUSfkA7cuq7YsDLSf85ruM7ppB523SQKpPMC8fJN95m0zgfPouS522lLnfHoAfNoqWAED4bbUdAKNLLcoHEP5QkThAqFkAy4fvgYQBpD1SAnmrNK480c7ollY9A/ARfeM9+JnE0vJQm6gjXWoZNRIADr5/M4cx+L4al5AGHtvIFC999Vrz+1xY2x82nl/F0Qh5vWoTAGi5VWSJL87/UPXJrSNqKC0QZ7N1J3T6tOUTvuPJbWr5cODdPisIF+eHvUut9wUz0zUzQJIzZSPS55/+xeApjeovdbZctAqQ0aGpAJI6blkGeqbpwG63mqD7zzstmmC/ZgjiuxZqDsNCw4YStRE+suiEGX20FMD3vVRrIn0l292WNPCwlnziu7+WrbohF1QqeMSSD6S1anggySys0gkfZ87kqbKjyQ0WNPCFqCU/v1a3E8hbpPQD6bAFEwTnaJzIvUVfPsC8Yl7ZFN3mAf6moQB+kpFkE2BfhSIitf/bdCvQagKkodDowHfHnNgtCo+a1cBLopYDGs0FQvcq3KC53CRA6nL8c+5t49lIx0sxI0irTQLcpGGyXaUm8qF5H8QIQm5TABKHWyCzn6mMTGEEcbwpgIyTeAuYZy4l7MiNqkDaagrgEVQBxFVuDgAOz4z++bPbRE6YsQP9uFcq/ZlraSQsTH+UPutfVCxGEwgTAENRC5BPRtNJb9nTES1/8WKRlxYwIZJUSueMm8DF4R64lw42W6olQT7gY2wUsip6r5ZSw72hI4T1g2RzHZ2zXaNwlsANGwfQ4ei5byPfz240qoFpokEFZNSqrhR+h3xtAceyAQrgRFM4sp628I1xOZvPg9xtbtQGboMAKai/5tIKkPj4D7Da2GtRLxhvEGABZgHSn1aA66SRVtUViQVSjTEAJ5pvca1IwKZzcizaFEdUEDQGkIKOx51IGlRJqYpgTe35gZE+udoQAG6BRxgDc8WBfdcXdYIKI3HAiWZ8Bdi7GBeV6xLpFHLdyYJAZLBvQANOrA2QKQmUSSAwQdNpHAajUG55IgDwlmyEtlIDAAOwO6RzCQHwmjenAVKxkgi5NSH50C3bQPpYH2Ax6oJViQHACFmDvfQBsKIUCSYoH/4YUYWoB+DaaSJHNm+DCxV6ABKWCxVUJwoAw2Qb7NQDeB0dpyYsH56Vn++sHsB2zAUeTRzAKfcHRA8AiwK5XOIAIN/jssgGwKOA1waAz8MEbR42ANY7kqk2yI8+OscWWIl1BG47ALrl1PAUG2AX1gg9dgBASbgZnGYCoL15iy3yoSys/FQmQBoShsh99gCkoCmBQ98HpfH2AHSEI0GTyJKI+aBNLhBJCImHBdBofACtcbi0T83B2qFDN6cl95gC8DGKFZwuQCZWGjtlCiBT+1TY/6W1DIDLSNDPNdcVM96yt4e9sIthYEnXBVxD08G7ENK9sDC9Mx3r9UZCeiekPxn2uEeVvQgpnwEAkKsa46lLtW9W0E7gUF4/7HNzYbm+RZlLrXgWAOCaBm0TDBSRqoDin9G+CeZa3tgZyvH6RQ4A4DLDBzBzK3Ko0DHB5HtsQZijGNE8gaQkDj2Hz1H45XwLr7HFpbG/s8OPUaE5OHUh3Y4zNpRIOxswDwDB2Du7lBAAgP/UeS0NBDlmZMNLV3qHtDLWRMNR2KtpAifWeGMoluSrbM7pVEgQE5M17BGDgaOtOs7JRU2AELMRWJ5IEbvFYxwAFHg1nbAEmfdzPvpZW4ZFEzREzViTEwCS3aypgYH0t3vHem+reYkUC/7dbp7nhmj7ABJmXV4WnrGjKPbnpomDJlRrdzWnmN27Z4dFAEX3F1rKbAVIKwnZMSRhnVQCuGqRTNIGgHSjAF0/0B68yQaATqMAGGnVldRAN+IDA6CHD725ZLVXEgDpbKVTVxIgCznvvZIA7fTpPM9V1kAArrYTXm2ALDtCgpgAgGTHQ3IJAPiutgmIHTJ+tskJl1uUT9JsAsjjLBLMUrn1d0ettoJOqyZQJpPOIw+qJ2KZ0IDDYlKYq+xPlt8ltM/XAuhgJ0TEoglUpe4BIkiqpSoOY+UdAAD4zBIBGau0wAwAaNupAeDXCURdM60A5CsjqIOLz3J0OiO1Ut7mzcvnHwbqGas1xgUhvUDU9dYzxpcayX6z8oTKp8T4NEsJkKp782mzmhoBQJA1gdLwkhh9UytdWjtWdfLNxQAglVbjAJ3puk+0tmtuF5RVeqoAAMre6U9FRzKSm13u+FsVeKo8UHn5vhasY1TWaJRlOtft1MAg7zum59NT78nwnYzrndkAAHnHjbeC1mpbu75UjirE6I2OK2wFeJ1u2yqAUtqLS20FCL8VdWgCIE5t77ggHIEuagKU01+xNS13Lqe7VRXAbtrlF9oKwAEAkJs0AfLovuA/dgK8J9IDXodOBsjbCbALGe7p1Qm7bZSfGQ5bkkcToEtk1Hekj9cmCBB+XRA33lSb4GY6FMrBybVu4osLJj+UEIC8ZMmpbQKkHiJHIteBFxqFtmN7jiYCcDPmaSl6o7jwR5P6CACSQCaNsN45ZMp1xmZGWr6cCgTScgCAYF34VY3U3mBdAbKLq8NAHACydKAQAOCbyKsiqWmnZYDINMXxDACCJ2WK1SbSE1blu+TkVBrAAqCcgLxTAfCg4uMmq/1jSO6F80QGgH8uNTab5o1L/awuQI28cXJ4WWPDeCckn/oALivf1Ug/W7RALV7ziAN4Nl4BbogvtQZFSwCXZMHkWiZAoVoFZCUAwHCVyDZrKULUj15lAsSV9rPGI6mipRFiZiThlrxMgG71EHwlJtFSlhZ9a1JYy66QqKLEteH/ajVvi7iDG79ytqgRauIBlO+qyWrMbZX/nzSaRIai75su6AAoqxe93HqKraf7Dg+rJwYgk3UAUuhHJVXqS6q0+lLMxMpsFLVnPIAvVoQgF/HRkSJadlAlC3ze2T+itirQA1A60Sbc1ZSdyY44G5CnUYAzokY7RwAej93Si4/YlAB1cU6dX47JT48OoklfXYDY0DW6Zn2i6jElZU7UPUx1jh+DKqBGxJs5CqBwgsjX8tXRUWXFmqrYyIHw+6ow+WmxdIKeHksXKkui5opc7FeFR3XX5L/3DsLLh+P+AlQBitW7KV4q4aDWnKb1la+PbZ2wWbH+ljwTb+ZPMqGqDAAqz+xF5Qejy92AjN6iD+Byye2/9yEungm0F69qH7tnMOgRE/i9VLenqFCS3Wbl/0uhPmSGNFKsfo6jmuyS6BcLzG595pyqCCPIDGmH9oBYUSXt3CQT8Ld7TQJMVewiQ0cBFKD7A7mkpRxVlfKMdsY4Mr4W2V0l9r7gZPhxLyn6gNBbEwnPcw8VmPWAbcrOPBMBwJZ+p14nAlC7FoydmD18sln5w5R7SJCievoKbMps98zl4VCsAt6zx3wilqrexONDtzETwCAOAKAjKt+1+eWDLzc0PGC2QuH6UpVN5WIJDrr6PqtQBCDTI4O5h65bFvYKYdSdT5nJiTc8r1KAoxVrptii1+5fNwDkbQhP3Xpv4I4j/kAgEAgEiO+H7FdqDMt//a8q+WR6rVENwOXrRcg/FrbbHeOVo0FeWtNgcGSSdaRE9b+qSK4D4MyR5Lr7MF/8Wwm+aXCtoRCo3P4AAKBPPXYZ/t4wNF7Oh974L7UZoVB43G3EAWfHySf4Pp4a24CcLMgashUgy4csFQ6kNA/V3+9rf2YceQG+e6XGm9PATIcXAL5BJ1FKab4Kveev+02cfNIHzGgAvs9pAwiO1RiK+9tPsOUvoHZS4+G8GQ2AYzUAlGmVAqSfmLUq59ZlVB3FWWtOA8G+jK1gAAK3MLady9o2l5JPJpkEAACYw2huwa+ztU7dNnAArbksrUyKAZDaxppFdMOOIrwScSjLT8sn3/LmAUqYbS0wCovs8FEfdB/RvMVbzQPobDbqn0VZyHXjhpYjmOOSDM1UkgFQcz17IteZuK2unFvyd48W0O/w2ZraZGwJJZ0uYQKQDbGBnmtoccrZRq0iJpoKMTKiyNc2v8EsCUplPwIAZH5RRbiDBwXQfrPPMSbysDbFMqYCZ38AdgGX8D9pn2TNoiGZ7PQnXDkPeQSBvfKD682KmqyN0fLW/5JJ4JvcAAB7C9jOSvaxdvhkziPyj9FRwTEAxdp+jSOXuVyQPZEpZS6bwFcKAFDJvIhMZSZQOtsDpvZjWpfkHQMAOMTaRVRnh0adqVzdvZhPJ7WWAwCMYrzgJat0UkedrWJbqtl+eKIVAIK/ErT8kKTlQyIagNAY9uvrlp0AABtnaimqVxEkBgApbrYR5lUBQOifu/DT/Cd6Kbz+br0/so0QONQMAMH36tANhLJ1F8bozycM3cM0guSfAwDwp0xs+mmB/sIcA/sVB/s5WKEu0HJnAwA0XZ+SEX8Zv05/AGNkRuUhdjhqO+IGAKhbdCHuMv4DA0MoQ/uWU8O8uHt0ve0BALjp7k3KLpnUF4FNABA6y+yYScoiDwCAc+2eTXJaQDhoOsPZBgCjjjMneZPUd0vDuqrcu55wANKlEa8cMzSMN7p1/DD2rtUkt+wF+c9L1Z+7nf0X7zVYxTC8d/2sA2yCnOLeZn+8wWgzDB+H72GOUyDgP7dujV/u+ZbcbnhZmInd+6fV67y55+Hi7wUYdLm+qHr16B4AgGnf6C03kOc+O5YYr2iaWeLx2bV6k6slQRAEaP+LiYqqqTUmdcdKdeeWEa7mJY+Je5r8HRPnrtnsmcW84673e6YVyDq+YUJaZ4b2Jspc8eAV0JMAEDx8ev52HkfgXaEt7XUm44CVn5JZUjKdowxBOGnI3Rb2y7D2YzpLLm5rVM7s5gEujug9zmvhVlZ/Tsi5Offlg9Et20eOyBk8y9qNSAK/czpmQdWLNZNga+30Vq/lm5DkD60mAZIASYAkQBIgCZAESAIkAZIAVxvgf7nZiHScwNuaAAAAAElFTkSuQmCC";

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

// The caller authenticates the Patient JWT and verifies ownership before
// using this narrowly scoped service-role write. The SQL migration revokes
// direct client INSERT/UPDATE on patient_health_records so a user cannot create
// Health Vault rows outside the R2 upload and envelope-registration workflow.
async function patientAdminWriteRows(method: string, path: string, body: unknown) {
  const key = Deno.env.get("PATIENT_SUPABASE_SERVICE_ROLE_KEY");
  if (!key) throw new Error("Patient service-role access is required for secure Health Vault metadata writes.");
  const res = await fetch(`${PATIENT_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Patient Health Vault metadata write failed: ${detail.slice(0, 300)}`);
  }
  return res.status === 204 ? [] : await res.json();
}

async function getPatientPrescriptionProfile(patientId: string) {
  const key = Deno.env.get("PATIENT_SUPABASE_SERVICE_ROLE_KEY");
  if (!key) return null;
  const url = new URL(`${PATIENT_URL}/rest/v1/patient_profiles`);
  url.searchParams.set("id", `eq.${patientId}`);
  url.searchParams.set("select", "id,full_name,phone,date_of_birth,locality,profile_encrypted");
  url.searchParams.set("limit", "1");
  const result = await fetch(url, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
  }).catch(() => null);
  if (!result?.ok) return null;
  const rows = await result.json().catch(() => []);
  if (!Array.isArray(rows)) return null;
  const profile = rows[0] ?? null;
  // The authenticated assigned Doctor unwraps the patient's profile through
  // the independent broker after the consultation relationship is verified.
  return profile;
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
  metadata_encrypted?: boolean;
  file_encrypted?: boolean;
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
      record_type: record.metadata_encrypted ? "other" : record.record_type,
      title: record.metadata_encrypted ? "[encrypted]" : record.title,
      storage_path: record.storage_path,
      mime_type: record.metadata_encrypted ? "application/octet-stream" : (record.mime_type ?? null),
      recorded_on: record.metadata_encrypted ? null : (record.recorded_on ?? null),
      metadata_encrypted: record.metadata_encrypted === true,
      file_encrypted: record.file_encrypted === true,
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
    throw new ClientRequestError("A valid consultation ID is required.", 400);
  }
  const rows = await doctorRows("consultation_requests", {
    id: `eq.${consultationId}`,
    doctor_id: `eq.${doctorId}`,
    select: "id,patient_id,doctor_id,status,specialty,request_type,created_at",
    limit: "1",
  });
  const consultation = rows?.[0];
  if (!consultation) {
    throw new ClientRequestError("Consultation not found for this clinician.", 404);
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
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) throw new ClientRequestError("A valid consultation ID is required.", 400);
  const rows = await doctorRows("consultation_requests", {
    select: "id,patient_id,doctor_id,patient_display_name,status,specialty",
    id: `eq.${consultationId}`,
    limit: "1",
  });
  const consultation = rows?.[0];
  if (!consultation) throw new ClientRequestError("Consultation not found.", 404);
  const isPatient = participant.role === "patient" && consultation.patient_id === participant.id;
  const isDoctor = participant.role === "doctor" && consultation.doctor_id === participant.id;
  if (!isPatient && !isDoctor) throw new ClientRequestError("You are not a participant in this consultation.", 403);
  if (!allowedStatuses.includes(consultation.status)) throw new ClientRequestError("This operation is not available for the consultation's current status.", 409);
  return consultation;
}

async function signGet(r2: ReturnType<typeof getR2>, key: string) {
  return await getSignedUrl(
    r2.client,
    new GetObjectCommand({ Bucket: r2.bucket, Key: key, ResponseCacheControl: "private, no-store" }),
    { expiresIn: 300 },
  );
}

async function verifyUploadedObject(
  r2: ReturnType<typeof getR2>,
  key: string,
  mime: string,
  maxBytes: number,
  encrypted = false,
) {
  const head = await r2.client.send(new HeadObjectCommand({ Bucket: r2.bucket, Key: key }));
  const size = head.ContentLength ?? 0;
  if (size <= (encrypted ? 16 : 0)) throw new ClientRequestError("The uploaded object is empty or not a valid encrypted payload.", 400);
  if (size > maxBytes) throw new ClientRequestError("The uploaded object exceeds the allowed size.", 413);
  const expectedContentType = encrypted ? "application/octet-stream" : mime;
  if (head.ContentType !== expectedContentType) {
    throw new ClientRequestError("Uploaded content type does not match the requested type.", 415);
  }
  if (!encrypted) {
    const sample = await r2.client.send(new GetObjectCommand({
      Bucket: r2.bucket,
      Key: key,
      Range: "bytes=0-15",
    }));
    const bytes = await sample.Body?.transformToByteArray();
    if (!bytes || !fileSignatureMatches(mime, bytes)) {
      throw new ClientRequestError("The uploaded file signature does not match PDF, JPEG or PNG.", 415);
    }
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

type PrescriptionBrokerScope = {
  project: "doctor" | "patient";
  auth_project: "doctor" | "patient";
  resource_type: "prescription" | "prescription_pdf" | "patient_profile" | "doctor_profile" | "consultation_symptoms";
  resource_id: string;
  patient_id: string;
  consultation_id: string | null;
  purpose: "consultation" | "patient_profile_management" | "doctor_profile_management";
};

function encodeMedicalBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function decodeMedicalBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function medicalBrokerRequest<T>(
  accessToken: string,
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<T> {
  let base = (Deno.env.get("MEDLIVE_KEY_BROKER_URL") ?? "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  if (!base || !base.startsWith("https://")) {
    throw new ClientRequestError("The independent medical key broker is not configured.", 503);
  }
  const response = await fetch(base + endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ClientRequestError(
      typeof result?.error === "string" ? result.error : "Secure prescription storage is unavailable.",
      response.status >= 400 && response.status < 500 ? response.status : 503,
    );
  }
  return result as T;
}

async function unwrapPrescriptionPayload(
  accessToken: string,
  scope: PrescriptionBrokerScope,
): Promise<Record<string, unknown>> {
  const envelope = await medicalBrokerRequest<{
    envelope_version: number;
    algorithm: string;
    plaintext_key_b64: string;
    nonce_b64: string;
    ciphertext_b64: string | null;
  }>(accessToken, "/v1/data-keys/unwrap", scope);
  if (envelope.envelope_version !== 1 || envelope.algorithm !== "AES-256-GCM" || !envelope.ciphertext_b64) {
    throw new ClientRequestError("The prescription encryption envelope is incomplete.", 409);
  }

  const rawKey = decodeMedicalBase64(envelope.plaintext_key_b64);
  if (rawKey.length !== 32) throw new ClientRequestError("The prescription key has an invalid size.", 409);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["decrypt"]);
  } finally {
    rawKey.fill(0);
  }
  const aad = new TextEncoder().encode(
    "medlive:v1:" + scope.project + ":" + scope.resource_type + ":" + scope.resource_id,
  );
  const clear = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(decodeMedicalBase64(envelope.nonce_b64)),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(decodeMedicalBase64(envelope.ciphertext_b64)),
  );
  return JSON.parse(new TextDecoder().decode(clear)) as Record<string, unknown>;
}

async function decryptDoctorSignature(
  r2: ReturnType<typeof getR2>,
  accessToken: string,
  doctorId: string,
  storagePath: string,
): Promise<{ bytes: Uint8Array; mimeType: "image/png" | "image/jpeg" }> {
  const envelope = await medicalBrokerRequest<{
    envelope_version: number;
    algorithm: string;
    plaintext_key_b64: string;
    nonce_b64: string;
    storage_path: string | null;
    ciphertext_sha256: string | null;
    content_type: string | null;
  }>(accessToken, "/v1/data-keys/unwrap", {
    project: "doctor",
    auth_project: "doctor",
    resource_type: "doctor_signature",
    resource_id: doctorId,
    patient_id: doctorId,
    consultation_id: null,
    purpose: "doctor_profile_management",
  });
  if (
    envelope.envelope_version !== 1 ||
    envelope.algorithm !== "AES-256-GCM" ||
    envelope.storage_path !== storagePath ||
    !envelope.ciphertext_sha256 ||
    !/^[a-f0-9]{64}$/i.test(envelope.ciphertext_sha256) ||
    !["image/png", "image/jpeg"].includes(String(envelope.content_type))
  ) {
    throw new ClientRequestError("The encrypted Doctor signature envelope is incomplete or mismatched.", 409);
  }

  const stored = await r2.client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: storagePath }));
  if (stored.ContentType !== "application/octet-stream") {
    throw new ClientRequestError("The encrypted Doctor signature has an invalid storage type.", 409);
  }
  const ciphertext = await stored.Body?.transformToByteArray();
  if (!ciphertext || ciphertext.length < 16 || ciphertext.length > 2 * 1024 * 1024 + 16) {
    throw new ClientRequestError("The encrypted Doctor signature is missing or exceeds its size limit.", 409);
  }
  const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(ciphertext)));
  const digest = Array.from(digestBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (digest !== envelope.ciphertext_sha256.toLowerCase()) {
    throw new ClientRequestError("The encrypted Doctor signature failed its integrity check.", 409);
  }

  const rawKey = decodeMedicalBase64(envelope.plaintext_key_b64);
  if (rawKey.length !== 32) {
    rawKey.fill(0);
    throw new ClientRequestError("The Doctor signature key has an invalid size.", 409);
  }
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["decrypt"]);
  } finally {
    rawKey.fill(0);
  }

  const aad = new TextEncoder().encode(
    "medlive:v1:doctor:doctor_signature:" + doctorId,
  );
  let clear: ArrayBuffer;
  try {
    clear = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(decodeMedicalBase64(envelope.nonce_b64)),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      cryptoKey,
      toArrayBuffer(ciphertext),
    );
  } catch {
    throw new ClientRequestError("The Doctor signature failed authenticated decryption.", 409);
  }

  const bytes = new Uint8Array(clear);
  const mimeType = envelope.content_type as "image/png" | "image/jpeg";
  if (!fileSignatureMatches(mimeType, bytes)) {
    bytes.fill(0);
    throw new ClientRequestError("The decrypted Doctor signature does not match its recorded file type.", 409);
  }
  return { bytes, mimeType };
}

async function issuePrescription(r2: ReturnType<typeof getR2>, participant: Participant, prescriptionId: string, accessToken: string) {
  if (participant.role !== "doctor") throw new ClientRequestError("Only the assigned doctor can issue a prescription.", 403);
  if (!/^[0-9a-f-]{36}$/i.test(prescriptionId)) throw new Error("A valid prescription ID is required.");

  const rows = await doctorRows("prescriptions", {
    select: "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at",
    id: `eq.${prescriptionId}`,
    doctor_id: `eq.${participant.id}`,
    limit: "1",
  });
  const prescription = rows?.[0];
  if (!prescription) throw new ClientRequestError("Prescription not found for this doctor.", 404);
  if (prescription.diagnosis === "[encrypted]") {
    const clear = await unwrapPrescriptionPayload(accessToken, {
      project: "doctor",
      auth_project: "doctor",
      resource_type: "prescription",
      resource_id: String(prescription.id),
      patient_id: String(prescription.patient_id),
      consultation_id: String(prescription.consultation_id),
      purpose: "consultation",
    });
    prescription.diagnosis = typeof clear.diagnosis === "string" ? clear.diagnosis : null;
    prescription.medicines = Array.isArray(clear.medicines) ? clear.medicines : [];
    prescription.instructions = typeof clear.instructions === "string" ? clear.instructions : null;
    prescription.follow_up_on = typeof clear.follow_up_on === "string" ? clear.follow_up_on : null;
  }
  if (prescription.status === "signed") return prescription;
  if (prescription.status !== "draft") throw new ClientRequestError("Only a draft prescription can be issued.", 409);

  const consultationRows = await doctorRows("consultation_requests", {
    select: "id,patient_id,doctor_id,patient_display_name,patient_locality,status,specialty,symptoms_summary,created_at",
    id: `eq.${prescription.consultation_id}`,
    limit: "1",
  });
  const consultation = consultationRows?.[0];
  if (!consultation || consultation.doctor_id !== participant.id ||
      consultation.patient_id !== prescription.patient_id ||
      !["in_progress", "completed"].includes(consultation.status)) {
    throw new ClientRequestError("Prescription does not belong to your active or completed consultation.", 403);
  }

  // Resolve encrypted clinical concern on the server only after the assigned
  // doctor and the exact consultation relationship have been validated.
  if (consultation.symptoms_summary === "[encrypted]") {
    const clear = await unwrapPrescriptionPayload(accessToken, {
      project: "doctor",
      auth_project: "doctor",
      resource_type: "consultation_symptoms",
      resource_id: String(consultation.id),
      patient_id: String(consultation.patient_id),
      consultation_id: String(consultation.id),
      purpose: "consultation",
    });
    consultation.symptoms_summary = typeof clear.symptoms_summary === "string"
      ? clear.symptoms_summary
      : "";
  }

  // Patient demographics are unwrapped through the Patient project's broker
  // scope. The Doctor must be assigned to this exact consultation.
  const patientProfile = await getPatientPrescriptionProfile(String(prescription.patient_id));
  if (patientProfile?.profile_encrypted === true) {
    const clear = await unwrapPrescriptionPayload(accessToken, {
      project: "patient",
      auth_project: "doctor",
      resource_type: "patient_profile",
      resource_id: String(prescription.patient_id),
      patient_id: String(prescription.patient_id),
      consultation_id: String(consultation.id),
      purpose: "patient_profile_management",
    });
    Object.assign(patientProfile, {
      full_name: typeof clear.full_name === "string" ? clear.full_name : null,
      phone: typeof clear.phone === "string" ? clear.phone : null,
      date_of_birth: typeof clear.date_of_birth === "string" ? clear.date_of_birth : null,
      locality: typeof clear.locality === "string" ? clear.locality : null,
    });
  }

  const doctorRowsData = await doctorRows("doctor_profiles", {
    select: "id,full_name,registration_number,registration_council,years_experience,verification_status,profile_encrypted,signature_storage_path,signature_encrypted",
    id: `eq.${participant.id}`,
    limit: "1",
  });
  const doctor = doctorRowsData?.[0];
  if (!doctor || doctor.verification_status !== "verified") {
    throw new ClientRequestError("A verified doctor profile is required to issue a prescription.", 403);
  }
  if (doctor.profile_encrypted === true) {
    const clear = await unwrapPrescriptionPayload(accessToken, {
      project: "doctor",
      auth_project: "doctor",
      resource_type: "doctor_profile",
      resource_id: String(participant.id),
      patient_id: String(participant.id),
      consultation_id: null,
      purpose: "doctor_profile_management",
    });
    doctor.registration_number = typeof clear.registration_number === "string"
      ? clear.registration_number
      : null;
    doctor.registration_council = typeof clear.registration_council === "string"
      ? clear.registration_council
      : null;
  }
  const signatureKey = typeof doctor.signature_storage_path === "string" ? doctor.signature_storage_path : "";
  if (!signatureKey.startsWith(`doctors/${participant.id}/signatures/`)) {
    throw new ClientRequestError("Upload your own PNG or JPG prescription signature in your doctor profile before issuing a prescription.", 400);
  }

  const medicines = Array.isArray(prescription.medicines) ? prescription.medicines : [];
  if (medicines.length === 0) throw new ClientRequestError("A prescription must contain at least one medicine.", 400);

  const pdf = await PDFDocument.create();
  const prescriptionTextForFonts = [
    doctor.full_name,
    doctor.registration_number,
    doctor.registration_council,
    consultation.patient_display_name,
    patientProfile?.full_name,
    patientProfile?.phone,
    patientProfile?.date_of_birth,
    patientProfile?.locality,
    consultation.patient_locality,
    consultation.specialty,
    prescription.diagnosis,
    prescription.instructions,
    ...medicines.flatMap((item: Record<string, unknown>) => [
      item.name, item.dose, item.route, item.frequency, item.duration, item.instructions,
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
    if (doctor.signature_encrypted === true) {
      const decrypted = await decryptDoctorSignature(r2, accessToken, participant.id, signatureKey);
      signatureImage = decrypted.mimeType === "image/png"
        ? await pdf.embedPng(decrypted.bytes)
        : await pdf.embedJpg(decrypted.bytes);
    } else {
      // Existing plaintext signatures remain readable until they are replaced.
      const signatureObject = await r2.client.send(new GetObjectCommand({ Bucket: r2.bucket, Key: signatureKey }));
      const signatureBytes = await signatureObject.Body?.transformToByteArray();
      if (!signatureBytes || signatureBytes.length === 0 || signatureBytes.length > 2 * 1024 * 1024) {
        throw new ClientRequestError("The saved doctor signature image is missing or invalid. Upload it again in your profile.", 400);
      }
      const signatureMime = signatureObject.ContentType ?? "";
      if (!["image/png", "image/jpeg"].includes(signatureMime)) {
        throw new ClientRequestError("The saved doctor signature must be a PNG or JPG image.", 400);
      }
      signatureImage = signatureMime === "image/png"
        ? await pdf.embedPng(signatureBytes)
        : await pdf.embedJpg(signatureBytes);
    }
  }
  const brandLogoBytes = Uint8Array.from(atob(MEDLIVE_LOGO_PNG_BASE64), (character) => character.charCodeAt(0));
  const brandLogo = await pdf.embedPng(brandLogoBytes);
  pdf.setTitle("Medlive Clinical Prescription");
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
  const crimson = rgb(0.906, 0.122, 0.149);    // #E71F26 Medlive red
  const crimson50 = rgb(1.0, 0.965, 0.969);
  const indigo700 = crimson;
  const indigo50 = crimson50;
  const indigo100 = rgb(0.949, 0.643, 0.655);  // #F2A4A7 template rule
  const teal700 = rgb(0.392, 0.455, 0.545);
  const teal50 = rgb(0.976, 0.982, 0.992);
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
    options: NonNullable<Parameters<typeof target.drawText>[1]> = {},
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
  const issuedDateLabel = new Date(`${issuedDate}T00:00:00.000Z`).toLocaleDateString("en-IN", {
    day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
  });
  const issuedTime = `${istIso.slice(11, 16)} IST`;
  const rxShortId = String(prescription.id ?? "").slice(0, 8).toUpperCase();
  const docDisplay = /^dr\.?\s/i.test(clean(doctor.full_name))
    ? clean(doctor.full_name)
    : `Dr. ${clean(doctor.full_name)}`;
  const docExpLabel = Number(doctor.years_experience ?? 0) > 0
    ? `${Number(doctor.years_experience)} yrs experience`
    : "Verified Clinician";
  const patientName = clean(patientProfile?.full_name || consultation.patient_display_name || "Patient").slice(0, 48);
  const patientDob = typeof patientProfile?.date_of_birth === "string" ? patientProfile.date_of_birth : "";
  const patientDobLabel = /^\d{4}-\d{2}-\d{2}$/.test(patientDob)
    ? new Date(`${patientDob}T00:00:00.000Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
    : "";
  const patientAge = (() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patientDob)) return "";
    const birth = new Date(`${patientDob}T00:00:00.000Z`);
    const today = new Date(`${issuedDate}T00:00:00.000Z`);
    if (!Number.isFinite(birth.getTime()) || birth.getTime() > today.getTime()) return "";
    let age = today.getUTCFullYear() - birth.getUTCFullYear();
    if (today.getUTCMonth() < birth.getUTCMonth() ||
        (today.getUTCMonth() === birth.getUTCMonth() && today.getUTCDate() < birth.getUTCDate())) age--;
    return age >= 0 ? String(age) : "";
  })();
  const patientAddress = [
    clean(patientProfile?.locality || consultation.patient_locality || "").trim(),
    clean(patientProfile?.phone || "").trim() ? `Phone: ${clean(patientProfile.phone).trim()}` : "",
  ].filter(Boolean).join(" | ") || "Not provided";
  const patientAgeText = patientAge
    ? `${patientAge} years | DOB: ${patientDobLabel}`
    : patientDobLabel ? `DOB: ${patientDobLabel}` : "Not on file";

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 156;

  const drawPageFrameAndHeader = (target: typeof page, isContinuation = false) => {
    // Match the saved Canva prescription layout: Medlive text at top-left,
    // doctor details at top-right, dynamic patient fields, and one watermark only.
    target.drawRectangle({
      x: 16, y: 16, width: pageWidth - 32, height: pageHeight - 32,
      color: white, borderColor: indigo100, borderWidth: 0.65,
    });
    target.drawRectangle({ x: 16, y: pageHeight - 21, width: pageWidth - 32, height: 2.2, color: crimson });

    const watermarkWidth = 356.5;
    const watermarkHeight = watermarkWidth * (brandLogo.height / brandLogo.width);
    target.drawImage(brandLogo, {
      x: (pageWidth - watermarkWidth) / 2,
      y: 151.25,
      width: watermarkWidth,
      height: watermarkHeight,
      opacity: 0.045,
    });

    // Only the wordmark appears in the top-left, with no icon or website text.
    drawUnicodeText(target, "Medlive", {
      x: 36, y: pageHeight - 57, size: 22, font: bold, color: crimson,
    });

    const doctorHeader = docDisplay.slice(0, 42);
    const specialtyHeader = clean(consultation.specialty || "Medical Practitioner").slice(0, 48);
    const doctorHeaderWidth = measureText(doctorHeader, 15, bold);
    const specialtyHeaderWidth = measureText(specialtyHeader, 9.5, font);
    drawUnicodeText(target, doctorHeader, {
      x: Math.max(260, pageWidth - margin - doctorHeaderWidth),
      y: pageHeight - 54, size: 15, font: bold, color: crimson,
    });
    drawUnicodeText(target, specialtyHeader, {
      x: Math.max(260, pageWidth - margin - specialtyHeaderWidth),
      y: pageHeight - 70, size: 9.5, font, color: crimson,
    });
    drawUnicodeText(target, `Reg. No: ${clean(doctor.registration_number || "Not provided").slice(0, 35)}`, {
      x: Math.max(260, pageWidth - margin - 170),
      y: pageHeight - 84, size: 7.5, font, color: muted,
    });
    target.drawLine({
      start: { x: 24, y: pageHeight - 112 },
      end: { x: pageWidth - 24, y: pageHeight - 112 },
      thickness: 0.75,
      color: indigo100,
    });

    // Patient details follow a simple prescription-style reading order.
    // Keep these as plain text lines rather than a grid or bordered data table.
    drawUnicodeText(target, `Patient: ${patientName}`, {
      x: 36, y: pageHeight - 148, size: 10.5, font: bold, color: slate900,
    });
    drawUnicodeText(target, `Date: ${issuedDateLabel}`, {
      x: 36, y: pageHeight - 166, size: 9, font, color: slate900,
    });
    drawUnicodeText(target, `Age / DOB: ${patientAgeText}`, {
      x: 36, y: pageHeight - 183, size: 8.6, font, color: slate900,
    });
    const addressLines = wrapLines(`Address: ${patientAddress}`, 8.2, pageWidth - 72, false).slice(0, 2);
    addressLines.forEach((line, index) => {
      drawUnicodeText(target, line, {
        x: 36, y: pageHeight - 200 - index * 12, size: 8.2, font, color: slate900,
      });
    });

    if (isContinuation) {
      drawUnicodeText(target, `Continued prescription · RX-${rxShortId} · ${patientName}`, {
        x: margin, y: pageHeight - 240, size: 7.8, font: bold, color: crimson,
      });
    }
  };
  drawPageFrameAndHeader(page, false);

  const addPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    drawPageFrameAndHeader(page, true);
    y = pageHeight - 258;
  };

  // Render the prescription as a conventional single-column clinical document.
  // There are no medicine tables, boxed panels, section cards or multi-column content.
  y = pageHeight - 258;

  const ensureRoom = (height = 16) => {
    if (y - height < 170) addPage();
  };

  const drawPlainLines = (
    value: string,
    options: { size?: number; strong?: boolean; indent?: number; lineGap?: number; color?: typeof slate900 } = {},
  ) => {
    const size = options.size ?? 9.2;
    const strong = options.strong ?? false;
    const indent = options.indent ?? 0;
    const lineGap = options.lineGap ?? 13.5;
    const color = options.color ?? slate900;
    const wrapped = wrapLines(value, size, contentWidth - indent, strong);
    for (const line of wrapped) {
      ensureRoom(lineGap);
      drawUnicodeText(page, line, {
        x: margin + indent,
        y,
        size,
        font: strong ? bold : font,
        color,
      });
      y -= lineGap;
    }
  };

  const drawLabeledText = (label: string, value: string, size = 9.2) => {
    const safeValue = clean(value).trim();
    if (!safeValue) return;
    drawPlainLines(`${label}: ${safeValue}`, { size, lineGap: 14 });
  };

  const diagnosis = clean(prescription.diagnosis || "General Clinical Consultation").trim();
  drawLabeledText("Diagnosis", diagnosis, 10.2);
  const symptoms = clean(consultation.symptoms_summary || "").trim();
  if (symptoms) drawLabeledText("Presenting concern", symptoms, 8.8);
  y -= 12;

  ensureRoom(26);
  drawUnicodeText(page, "Rx", {
    x: margin,
    y,
    size: 17,
    font: bold,
    color: crimson,
  });
  y -= 27;

  if (medicines.length === 0) {
    drawPlainLines("No medicines specified.", { size: 9.4 });
  }

  for (let i = 0; i < medicines.length; i++) {
    const item = medicines[i] ?? {};
    const name = clean(item.name || "Medicine").trim();
    const detailParts = [
      item.dose ? `Dose: ${clean(item.dose)}` : "",
      item.route ? `Route: ${clean(item.route)}` : "",
      item.frequency ? `Frequency: ${clean(item.frequency)}` : "",
      item.duration ? `Duration: ${clean(item.duration)}` : "",
    ].filter(Boolean);
    const additional = item.instructions ? clean(item.instructions).trim() : "";

    drawPlainLines(`${i + 1}. ${name}`, {
      size: 10,
      strong: true,
      lineGap: 14,
    });
    if (detailParts.length > 0) {
      drawPlainLines(detailParts.join(" · "), {
        size: 8.8,
        indent: 16,
        lineGap: 12.5,
      });
    }
    if (additional) {
      drawPlainLines(additional, {
        size: 8.6,
        indent: 16,
        lineGap: 12.5,
      });
    }
    y -= 7;
  }

  if (prescription.instructions) {
    y -= 3;
    drawLabeledText("Advice", String(prescription.instructions), 9);
    y -= 7;
  }

  if (prescription.follow_up_on) {
    drawLabeledText("Follow-up", String(prescription.follow_up_on), 9);
    y -= 7;
  }

  // Keep the signature in the lower-right template position on the final page.
  // Add a continuation page if clinical content gets too close to this reserved area.
  if (y < 200) addPage();
  const signatureLeft = pageWidth - margin - 218;
  const signatureRight = pageWidth - margin - 8;
  if (signatureImage) {
    const sigScale = Math.min(1, 145 / signatureImage.width, 34 / signatureImage.height);
    const sigWidth = signatureImage.width * sigScale;
    const sigHeight = signatureImage.height * sigScale;
    page.drawImage(signatureImage, {
      x: signatureLeft + 40,
      y: 116,
      width: sigWidth,
      height: sigHeight,
    });
  }
  page.drawLine({
    start: { x: signatureLeft, y: 111 },
    end: { x: signatureRight, y: 111 },
    thickness: 0.8,
    color: indigo100,
  });
  drawUnicodeText(page, "Signature", {
    x: signatureLeft + 86, y: 95, size: 8.5, font: bold, color: crimson,
  });
  drawUnicodeText(page, docDisplay, {
    x: signatureLeft + 40, y: 79, size: 8.2, font: bold, color: slate900,
  });
  drawUnicodeText(page, `Reg. No: ${clean(doctor.registration_number || "Not provided")}`, {
    x: signatureLeft + 40, y: 66, size: 7, font, color: muted,
  });

  const pages = pdf.getPages();
  pages.forEach((target, index) => {
    target.drawLine({
      start: { x: margin, y: 52 },
      end: { x: pageWidth - margin, y: 52 },
      thickness: 0.7,
      color: border,
    });
    drawUnicodeText(target, "Prescription issued by the treating Medlive clinician. Follow the instructions listed above.", {
      x: margin, y: 39, size: 6.7, font: italic, color: muted,
    });
    drawUnicodeText(target, "Prescription integrity checksum is stored with the private medical record.", {
      x: margin, y: 27, size: 6.3, font, color: muted,
    });
    drawUnicodeText(target, `Page ${index + 1} of ${pages.length}`, {
      x: pageWidth - margin - 50, y: 27, size: 7.2, font: bold, color: indigo700,
    });
  });

  const finalPdfBytes = await pdf.save();
  const pdfScope: PrescriptionBrokerScope = {
    project: "doctor",
    auth_project: "doctor",
    resource_type: "prescription_pdf",
    resource_id: String(prescription.id),
    patient_id: String(prescription.patient_id),
    consultation_id: String(prescription.consultation_id),
    purpose: "consultation",
  };
  const generatedPdfKey = await medicalBrokerRequest<{
    plaintext_key_b64: string;
    wrapped_dek_b64: string;
    algorithm: string;
  }>(accessToken, "/v1/data-keys/generate", pdfScope);
  if (generatedPdfKey.algorithm !== "AES-256-GCM") {
    finalPdfBytes.fill(0);
    throw new ClientRequestError("Unsupported prescription PDF encryption algorithm.", 503);
  }
  const rawPdfKey = decodeMedicalBase64(generatedPdfKey.plaintext_key_b64);
  if (rawPdfKey.length !== 32) {
    finalPdfBytes.fill(0);
    throw new ClientRequestError("The prescription PDF key has an invalid size.", 503);
  }
  let pdfCryptoKey: CryptoKey;
  try {
    pdfCryptoKey = await crypto.subtle.importKey("raw", toArrayBuffer(rawPdfKey), { name: "AES-GCM" }, false, ["encrypt"]);
  } finally {
    rawPdfKey.fill(0);
  }
  const pdfNonce = crypto.getRandomValues(new Uint8Array(12));
  const pdfAad = new TextEncoder().encode(
    "medlive:v1:doctor:prescription_pdf:" + String(prescription.id),
  );
  let encryptedPdfBytes: Uint8Array;
  try {
    const encryptedPdf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(pdfNonce), additionalData: toArrayBuffer(pdfAad), tagLength: 128 },
      pdfCryptoKey,
      toArrayBuffer(finalPdfBytes),
    );
    encryptedPdfBytes = new Uint8Array(encryptedPdf);
  } finally {
    finalPdfBytes.fill(0);
  }
  const finalDigest = await crypto.subtle.digest("SHA-256", toArrayBuffer(encryptedPdfBytes));
  const finalHash = Array.from(new Uint8Array(finalDigest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `prescriptions/${prescription.id}/${crypto.randomUUID()}.pdf`;

  await r2.client.send(new PutObjectCommand({
    Bucket: r2.bucket,
    Key: key,
    Body: encryptedPdfBytes,
    ContentType: "application/octet-stream",
    CacheControl: "private, no-store",
    Metadata: { sha256: finalHash, consultation_id: prescription.consultation_id, encrypted: "true" },
  }));

  try {
    await medicalBrokerRequest(accessToken, "/v1/envelopes/register", {
      ...pdfScope,
      wrapped_dek_b64: generatedPdfKey.wrapped_dek_b64,
      nonce_b64: encodeMedicalBase64(pdfNonce),
      storage_path: key,
      ciphertext_sha256: finalHash,
      content_type: "application/pdf",
    });
  } catch (error) {
    await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key })).catch(() => undefined);
    throw error;
  }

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
      body: JSON.stringify({ status: "signed", signed_at: new Date().toISOString(), pdf_storage_path: key, pdf_sha256: finalHash, pdf_encrypted: true }),
    },
  );
  if (!update.ok) {
    const details = await update.text().catch(() => "");
    const existingRows = await doctorRows("prescriptions", {
      select: "id,consultation_id,doctor_id,patient_id,status,pdf_storage_path,pdf_sha256,pdf_encrypted",
      id: `eq.${prescription.id}`,
      doctor_id: `eq.${participant.id}`,
      limit: "1",
    }).catch(() => []);
    if (
      existingRows?.[0]?.status === "signed" &&
      existingRows[0]?.pdf_storage_path === key &&
      existingRows[0]?.pdf_sha256 === finalHash &&
      existingRows[0]?.pdf_encrypted === true
    ) return existingRows[0];
    console.warn("Prescription PDF ciphertext retained for a safe retry after the prescription-row update failed.", {
      prescriptionId: prescription.id,
    });
    throw new Error(
      details
        ? `The encrypted PDF was retained for a safe retry, but the prescription record could not be finalized: ${details.slice(0, 260)}`
        : "The encrypted PDF was retained for a safe retry, but the prescription record could not be finalized.",
    );
  }
  const updatedRows = await update.json();
  if (Array.isArray(updatedRows) && updatedRows.length > 0) {
    return updatedRows[0];
  }
  const existingRows = await doctorRows("prescriptions", {
    select: "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,pdf_storage_path,pdf_sha256,pdf_encrypted",
    id: `eq.${prescription.id}`,
    doctor_id: `eq.${participant.id}`,
    limit: "1",
  });
  if (
    existingRows?.[0]?.status === "signed" &&
    existingRows[0]?.pdf_storage_path === key &&
    existingRows[0]?.pdf_sha256 === finalHash &&
    existingRows[0]?.pdf_encrypted === true
  ) return existingRows[0];
  console.warn("Prescription PDF ciphertext retained after an empty PATCH result; retry will supersede the current envelope.", {
    prescriptionId: prescription.id,
  });
  throw new Error("The encrypted PDF was retained for a safe retry, but the prescription record could not be finalized.");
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

    if (action === "rollback-encrypted-attachment") {
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
      const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
      const objectKey = typeof input.object_key === "string" ? input.object_key.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(resourceId) ||
          !/^[0-9a-f-]{36}$/i.test(consultationId) ||
          objectKey !== `consultations/${consultationId}/attachments/${resourceId}/encrypted.bin`) {
        return response(400, { error: "A valid encrypted attachment rollback reference is required." });
      }
      await requireConsultation(consultationId, participant, ["in_progress"]);
      const existingRows = await doctorRows("consultation_messages", {
        id: `eq.${resourceId}`,
        consultation_id: `eq.${consultationId}`,
        select: "id,sender_id,body,storage_path",
        limit: "1",
      });
      const existing = existingRows?.[0];
      if (existing && (
        String(existing.sender_id) !== participant.id ||
        String(existing.storage_path ?? "") !== objectKey ||
        String(existing.body ?? "") !== "Secure attachment"
      )) {
        return response(403, { error: "This attachment cannot be rolled back by the current account." });
      }
      await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: objectKey })).catch(() => undefined);
      if (existing) {
        const doctorUrl = Deno.env.get("SUPABASE_URL") ?? "";
        const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
        const deletion = await fetch(
          `${doctorUrl}/rest/v1/consultation_messages?id=eq.${encodeURIComponent(resourceId)}&consultation_id=eq.${encodeURIComponent(consultationId)}&sender_id=eq.${encodeURIComponent(participant.id)}`,
          {
            method: "DELETE",
            headers: {
              apikey: serviceRoleKey,
              Authorization: "Bearer " + serviceRoleKey,
            },
          },
        );
        if (!deletion.ok) {
          return response(502, { error: "The encrypted attachment object was removed, but its marker row could not be cleared." });
        }
      }
      return response(200, { rolled_back: true });
    }

    if (action === "delete-doctor-signature-object") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const key = typeof input.object_key === "string" ? input.object_key.trim() : "";
      const signaturePrefix = `doctors/${participant.id}/signatures/`;
      if (
        !key.startsWith(signaturePrefix) ||
        key.startsWith("/") ||
        key.includes("\\") ||
        key.includes("%") ||
        key.split("/").some((part: string) => !part || part === "." || part === "..")
      ) {
        return response(400, { error: "The signature object path is invalid." });
      }
      const profiles = await doctorRows("doctor_profiles", {
        select: "id,signature_storage_path",
        id: `eq.${participant.id}`,
        limit: "1",
      });
      if (!profiles?.[0]) return response(404, { error: "Doctor profile not found." });
      if (profiles[0].signature_storage_path === key) {
        return response(409, { error: "The signature object is still attached to the active Doctor profile." });
      }
      await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      return response(200, { deleted: true });
    }

    if (action === "create-doctor-credential") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const id = typeof input.id === "string" ? input.id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return response(400, { error: "A valid credential ID is required." });
      }
      const expectedKey = `doctors/${participant.id}/credentials/${id}/encrypted.bin`;
      const existing = await doctorRows("doctor_credentials", {
        id: `eq.${id}`,
        doctor_id: `eq.${participant.id}`,
        select: "id",
        limit: "1",
      });
      if (existing?.[0]) return response(409, { error: "This credential ID already exists." });

      const created = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/doctor_credentials`, {
        method: "POST",
        headers: { ...doctorAdminHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({
          id,
          doctor_id: participant.id,
          credential_type: "other",
          title: "[pending]",
          storage_path: expectedKey,
          metadata_encrypted: false,
          file_encrypted: false,
        }),
      });
      if (!created.ok) {
        const details = await created.text().catch(() => "");
        console.error("Doctor credential placeholder creation failed", created.status, details.slice(0, 200));
        return response(502, { error: "The Doctor credential could not be prepared." });
      }
      return response(201, { id, pending: true });
    }

    if (action === "prepare-upload") {
      const kind = input.kind;
      const mime = typeof input.mime_type === "string" ? input.mime_type : "";
      const fileName = safeName(typeof input.file_name === "string" ? input.file_name : "document");
      if (!(mime in MIME_LIMITS)) return response(400, { error: "Only PDF, JPEG and PNG files are accepted." });
      const size = Number(input.file_size ?? 0);
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
      const isDoctorSignature = kind === "doctor_signature";
      const encrypted = input.encrypted === true &&
        (kind === "patient_record" || kind === "consultation_attachment");
      const credentialEncrypted = input.credential_encrypted === true && kind === "doctor_credential";
      const metadataEncrypted = input.metadata_encrypted === true && kind === "doctor_credential";
      const signatureEncrypted = input.signature_encrypted === true && kind === "doctor_signature";
      if (input.encrypted === true && !["patient_record", "consultation_attachment"].includes(String(kind))) {
        return response(400, { error: "Encrypted uploads are not enabled for this upload category." });
      }
      if ((input.credential_encrypted === true || input.metadata_encrypted === true) && kind !== "doctor_credential") {
        return response(400, { error: "Protected credential uploads are only valid for Doctor credentials." });
      }
      if (input.signature_encrypted === true && kind !== "doctor_signature") {
        return response(400, { error: "Encrypted signature uploads are only valid for Doctor signatures." });
      }
      if (signatureEncrypted && participant.role !== "doctor") {
        return response(403, { error: "Doctor account required." });
      }
      if ((credentialEncrypted || metadataEncrypted) && participant.role !== "doctor") {
        return response(403, { error: "Doctor account required." });
      }
      if (credentialEncrypted !== metadataEncrypted) {
        return response(400, { error: "Doctor credential files and metadata must both use the protected upload path." });
      }
      if (
        Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true" &&
        kind === "doctor_credential" &&
        (!credentialEncrypted || !metadataEncrypted)
      ) {
        return response(426, { error: "This Medlive version requires encrypted Doctor credentials. Update the app." });
      }
      if (
        Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true" &&
        kind === "doctor_signature" &&
        !signatureEncrypted
      ) {
        return response(426, { error: "This Medlive version requires encrypted Doctor signatures. Update the app." });
      }
      if (
        Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true" &&
        ["patient_record", "consultation_attachment"].includes(String(kind)) &&
        !encrypted
      ) {
        return response(426, { error: "This Medlive version requires encrypted medical uploads. Update the app." });
      }
      if (isDoctorSignature && (participant.role !== "doctor" || !["image/jpeg", "image/png"].includes(mime))) {
        return response(403, { error: "Only doctors can upload a PNG or JPG prescription signature." });
      }
      const baseMaxBytes = isDoctorSignature ? 2 * 1024 * 1024
        : kind === "consultation_attachment" ? CHAT_LIMIT : MIME_LIMITS[mime];
      const maxBytes = baseMaxBytes + ((encrypted || credentialEncrypted || signatureEncrypted) ? 16 : 0);
      if (!Number.isInteger(size) || size <= 0 || size > maxBytes) return response(413, { error: "The selected file exceeds the allowed size." });

      let key = "";
      if (kind === "patient_record") {
        if (participant.role !== "patient") return response(403, { error: "Patient account required." });
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        if (encrypted && !/^[0-9a-f-]{36}$/i.test(resourceId)) {
          return response(400, { error: "A valid medical record ID is required for encrypted upload." });
        }
        key = encrypted
          ? `patients/${participant.id}/records/${resourceId}/encrypted.bin`
          : `patients/${participant.id}/records/${crypto.randomUUID()}/${fileName}`;
      } else if (kind === "doctor_credential") {
        if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        if ((credentialEncrypted || metadataEncrypted) && !/^[0-9a-f-]{36}$/i.test(resourceId)) {
          return response(400, { error: "A valid credential resource ID is required." });
        }
        if (credentialEncrypted) {
          key = `doctors/${participant.id}/credentials/${resourceId}/encrypted.bin`;
          const pendingRows = await doctorRows("doctor_credentials", {
            id: `eq.${resourceId}`,
            doctor_id: `eq.${participant.id}`,
            select: "id,storage_path",
            limit: "1",
          });
          if (pendingRows?.[0]?.storage_path !== key) {
            return response(404, { error: "The pending Doctor credential does not belong to this account." });
          }
        } else if (metadataEncrypted) {
          const extension = mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : "jpg";
          key = `doctors/${participant.id}/credentials/${resourceId}/credential.${extension}`;
        } else {
          key = `doctors/${participant.id}/credentials/${crypto.randomUUID()}/${fileName}`;
        }
      } else if (kind === "doctor_signature") {
        if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
        if (signatureEncrypted) {
          const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
          if (resourceId !== participant.id) {
            return response(403, { error: "The encrypted signature resource must match the authenticated Doctor." });
          }
          key = `doctors/${participant.id}/signatures/${crypto.randomUUID()}/encrypted.bin`;
        } else {
          const extension = mime === "image/png" ? "png" : "jpg";
          key = `doctors/${participant.id}/signatures/${crypto.randomUUID()}/signature.${extension}`;
        }
      } else if (kind === "consultation_attachment") {
        await requireConsultation(consultationId, participant, ["in_progress"]);
        if (encrypted) {
          const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
          if (!/^[0-9a-f-]{36}$/i.test(resourceId)) {
            return response(400, { error: "A valid encrypted attachment ID is required." });
          }
          key = `consultations/${consultationId}/attachments/${resourceId}/encrypted.bin`;
        } else {
          key = `consultations/${consultationId}/attachments/${crypto.randomUUID()}/${fileName}`;
        }
      } else {
        return response(400, { error: "Unsupported upload category." });
      }

      const uploadContentType = (encrypted || credentialEncrypted || signatureEncrypted) ? "application/octet-stream" : mime;
      const uploadUrl = await getSignedUrl(
        r2.client,
        new PutObjectCommand({
          Bucket: r2.bucket,
          Key: key,
          ContentType: uploadContentType,
          ContentLength: size,
          CacheControl: "private, no-store",
        }),
        { expiresIn: 300 },
      );
      return response(200, {
        upload_url: uploadUrl,
        object_key: key,
        content_type: uploadContentType,
        media_content_type: mime,
        encrypted,
        credential_encrypted: credentialEncrypted,
        metadata_encrypted: metadataEncrypted,
        signature_encrypted: signatureEncrypted,
        expires_in: 300,
        max_bytes: maxBytes,
      });
    }

    if (action === "complete-upload") {
      const kind = input.kind;
      const key = typeof input.object_key === "string" ? input.object_key : "";
      const mime = typeof input.mime_type === "string" ? input.mime_type : "";
      const encrypted = input.encrypted === true &&
        (kind === "patient_record" || kind === "consultation_attachment");
      const credentialEncrypted = input.credential_encrypted === true && kind === "doctor_credential";
      const metadataEncrypted = input.metadata_encrypted === true && kind === "doctor_credential";
      const signatureEncrypted = input.signature_encrypted === true && kind === "doctor_signature";
      if (input.encrypted === true && !["patient_record", "consultation_attachment"].includes(String(kind))) {
        return response(400, { error: "Encrypted uploads are not enabled for this upload category." });
      }
      if ((input.credential_encrypted === true || input.metadata_encrypted === true) && kind !== "doctor_credential") {
        return response(400, { error: "Protected credential upload is only valid for Doctor credentials." });
      }
      if (input.signature_encrypted === true && kind !== "doctor_signature") {
        return response(400, { error: "Encrypted signature uploads are only valid for Doctor signatures." });
      }
      if (signatureEncrypted && participant.role !== "doctor") {
        return response(403, { error: "Doctor account required." });
      }
      if (
        Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true" &&
        kind === "doctor_signature" &&
        !signatureEncrypted
      ) {
        return response(426, { error: "This Medlive version requires encrypted Doctor signatures. Update the app." });
      }
      if ((credentialEncrypted || metadataEncrypted) && participant.role !== "doctor") {
        return response(403, { error: "Doctor account required." });
      }
      if (credentialEncrypted !== metadataEncrypted) {
        return response(400, { error: "Doctor credential files and metadata must both use the protected upload path." });
      }
      if (!key || !(mime in MIME_LIMITS)) return response(400, { error: "Invalid upload metadata." });

      let expectedPrefix = "";
      let attachmentConsultation: Record<string, unknown> | null = null;
      if (kind === "patient_record" && participant.role === "patient") {
        expectedPrefix = `patients/${participant.id}/records/`;
      } else if (kind === "doctor_credential" && participant.role === "doctor") {
        expectedPrefix = `doctors/${participant.id}/credentials/`;
      } else if (kind === "doctor_signature" && participant.role === "doctor" &&
          ["image/jpeg", "image/png"].includes(mime)) {
        expectedPrefix = `doctors/${participant.id}/signatures/`;
      } else if (kind === "consultation_attachment") {
        const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
        attachmentConsultation = await requireConsultation(consultationId, participant, ["in_progress"]);
        expectedPrefix = `consultations/${consultationId}/attachments/`;
      } else {
        return response(403, { error: "You are not allowed to complete this upload." });
      }
      if (!key.startsWith(expectedPrefix)) return response(403, { error: "Object key does not belong to this account or consultation." });
      const baseMaxBytes = kind === "doctor_signature" ? 2 * 1024 * 1024
        : kind === "consultation_attachment" ? CHAT_LIMIT : MIME_LIMITS[mime];
      const maxBytes = baseMaxBytes + ((encrypted || credentialEncrypted || signatureEncrypted) ? 16 : 0);
      if (credentialEncrypted && kind === "doctor_credential") {
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        if (!/^[0-9a-f-]{36}$/i.test(resourceId) ||
            key !== `doctors/${participant.id}/credentials/${resourceId}/encrypted.bin`) {
          return response(403, { error: "The encrypted credential object path does not match the requested resource." });
        }
        const pendingRows = await doctorRows("doctor_credentials", {
          id: `eq.${resourceId}`,
          doctor_id: `eq.${participant.id}`,
          select: "id,storage_path",
          limit: "1",
        });
        if (pendingRows?.[0]?.storage_path !== key) {
          return response(404, { error: "The pending Doctor credential does not belong to this account." });
        }
      } else if (metadataEncrypted && kind === "doctor_credential") {
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        const extension = mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : "jpg";
        if (!/^[0-9a-f-]{36}$/i.test(resourceId) ||
            key !== `doctors/${participant.id}/credentials/${resourceId}/credential.${extension}`) {
          return response(403, { error: "The credential object path does not match the requested resource." });
        }
      }
      if (signatureEncrypted) {
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        const expectedSignaturePath = new RegExp(
          "^doctors/" + participant.id + "/signatures/[0-9a-f-]{36}/encrypted\\.bin$",
          "i",
        );
        if (resourceId !== participant.id || !expectedSignaturePath.test(key)) {
          return response(403, { error: "The encrypted signature object path does not match the authenticated Doctor." });
        }
      }
      if (encrypted && kind === "patient_record") {
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        if (!/^[0-9a-f-]{36}$/i.test(resourceId) ||
            key !== `patients/${participant.id}/records/${resourceId}/encrypted.bin`) {
          return response(403, { error: "The encrypted object key does not match the requested medical record." });
        }
      } else if (encrypted && kind === "consultation_attachment") {
        const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
        const resourceId = typeof input.resource_id === "string" ? input.resource_id.trim() : "";
        if (!/^[0-9a-f-]{36}$/i.test(resourceId) ||
            key !== `consultations/${consultationId}/attachments/${resourceId}/encrypted.bin`) {
          return response(403, { error: "The encrypted attachment key does not match the requested record." });
        }
      }
      const verified = await verifyUploadedObject(
        r2,
        key,
        mime,
        maxBytes,
        encrypted || credentialEncrypted || signatureEncrypted,
      );

      if (kind === "doctor_signature") {
        const currentRows = await doctorRows("doctor_profiles", {
          select: "id,signature_storage_path",
          id: `eq.${participant.id}`,
          limit: "1",
        });
        if (!currentRows?.[0]) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          throw new ClientRequestError("Complete your professional profile before uploading a prescription signature.", 409);
        }
        if (signatureEncrypted) {
          // The broker's transaction stores the envelope and attaches the object to the Doctor profile.
          return response(201, {
            signature_storage_path: key,
            signature_encrypted: true,
            pending_envelope: true,
            file_size_bytes: verified.size,
          });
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
            body: JSON.stringify({ signature_storage_path: key, signature_encrypted: false }),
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
        return response(201, {
          signature_storage_path: key,
          signature_encrypted: false,
          file_size_bytes: verified.size,
        });
      }

      if (kind === "patient_record") {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const type = typeof input.record_type === "string" ? input.record_type : "";
        if (!title || title.length > 160 ||
            !["lab_report", "prescription", "imaging", "discharge_summary", "other"].includes(type)) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          return response(400, { error: "A valid record title and type are required." });
        }
        const resourceId = encrypted ? String(input.resource_id) : "";
        const created = await patientAdminWriteRows("POST", "patient_health_records", {
          ...(encrypted ? { id: resourceId } : {}),
          patient_id: participant.id,
          record_type: encrypted ? "other" : type,
          title: encrypted ? "[encrypted]" : title,
          storage_path: key,
          mime_type: encrypted ? "application/octet-stream" : mime,
          recorded_on: encrypted ? null : (input.recorded_on ?? null),
        });
        const createdRecord = created?.[0];
        if (createdRecord?.id) {
          await syncPatientVaultIndexRow({
            id: String(createdRecord.id),
            patient_id: participant.id,
            record_type: encrypted ? "other" : String(createdRecord.record_type ?? type),
            title: encrypted ? "[encrypted]" : String(createdRecord.title ?? title),
            storage_path: String(createdRecord.storage_path ?? key),
            mime_type: encrypted ? "application/octet-stream" : (createdRecord.mime_type ?? mime),
            recorded_on: encrypted ? null : (createdRecord.recorded_on ?? null),
            metadata_encrypted: encrypted,
            created_at: createdRecord.created_at ?? null,
          });
        }
        return response(201, { record: createdRecord, file_size_bytes: verified.size });
      }

      if (kind === "doctor_credential") {
        // Protected uploads arrive with marker values only. The actual label
        // and type remain on the Doctor device and are encrypted via the broker.
        const title = metadataEncrypted ? "[encrypted]" :
          (typeof input.title === "string" ? input.title.trim() : "");
        const type = metadataEncrypted ? "other" :
          (typeof input.credential_type === "string" ? input.credential_type : "");
        if (!title || title.length > 160 ||
            !["medical_registration", "degree", "identity", "specialty_certificate", "other"].includes(type)) {
          await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
          return response(400, { error: "A valid credential title and type are required." });
        }
        const resourceId = metadataEncrypted ? String(input.resource_id) : null;
        const credentialBody = {
          doctor_id: participant.id,
          credential_type: metadataEncrypted ? "other" : type,
          title: metadataEncrypted ? "[encrypted]" : title,
          storage_path: key,
          file_encrypted: credentialEncrypted,
        };
        const result = credentialEncrypted && metadataEncrypted && resourceId
          ? await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/doctor_credentials?id=eq.${encodeURIComponent(resourceId)}&doctor_id=eq.${encodeURIComponent(participant.id)}`, {
              method: "PATCH",
              headers: { ...doctorAdminHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
              body: JSON.stringify(credentialBody),
            })
          : await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/doctor_credentials`, {
              method: "POST",
              headers: { ...doctorAdminHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
              body: JSON.stringify({ ...(resourceId ? { id: resourceId } : {}), ...credentialBody }),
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
          ...(encrypted ? { id: String(input.resource_id) } : {}),
          consultation_id: consultationId,
          sender_id: participant.id,
          message_type: messageType,
          body: encrypted ? "Secure attachment" : fileName,
          storage_path: key,
        }),
      });
      if (!insert.ok) {
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
        throw new Error("Attachment message metadata could not be saved.");
      }
      const message = (await insert.json())?.[0];
      const doctorUrl = Deno.env.get("SUPABASE_URL");
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      const recipientId = participant.role === "patient"
        ? String(attachmentConsultation?.doctor_id ?? "")
        : String(attachmentConsultation?.patient_id ?? "");
      if (doctorUrl && serviceRoleKey && recipientId) {
        await fetch(`${doctorUrl}/functions/v1/push-tokens`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            "x-medlive-internal-key": serviceRoleKey,
          },
          body: JSON.stringify({
            action: "dispatch",
            app_target: participant.role === "patient" ? "medlive_doctor" : "medlive_patient",
            user_ids: [recipientId],
            notification_type: "chat_attachment",
            channel: "medlive_updates",
            title: participant.role === "patient" ? "New patient attachment" : "New doctor attachment",
            body: `A ${messageType === "image" ? "photo" : "document"} was shared in your Medlive consultation.`,
            data: {
              consultation_id: consultationId,
              message_id: String(message?.id ?? ""),
              message_type: messageType,
            },
          }),
          signal: AbortSignal.timeout(2500),
        }).then(async (pushRes) => {
          if (!pushRes.ok) {
            console.error("Consultation attachment push failed", pushRes.status);
          }
        }).catch((err) => {
          console.error("Consultation attachment push network error", err instanceof Error ? err.name : "UnknownError");
        });
      } else {
        console.warn("Consultation attachment push skipped because Doctor push configuration is missing.");
      }

      return response(201, {
        message: { ...message, attachment_url: encrypted ? null : await signGet(r2, key) },
        file_size_bytes: verified.size,
      });
    }

    if (action === "download-url") {
      const kind = input.kind;
      const id = typeof input.id === "string" ? input.id : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) return response(400, { error: "A valid record ID is required." });
      let key = "";
      let fileEncrypted = false;
      let prescriptionPatientId: string | null = null;
      let prescriptionConsultationId: string | null = null;

      if (kind === "patient_record" && participant.role === "patient") {
        const rows = await patientRows(token, "GET", `patient_health_records?id=eq.${id}&patient_id=eq.${participant.id}&select=id,storage_path,file_encrypted`);
        key = rows?.[0]?.storage_path ?? "";
        fileEncrypted = rows?.[0]?.file_encrypted === true;
        if (!key) return response(404, { error: "Medical record not found." });
        const expectedEncryptedPath = `patients/${participant.id}/records/${id}/encrypted.bin`;
        if (fileEncrypted && key !== expectedEncryptedPath) {
          return response(409, { error: "The encrypted Patient Health Vault path does not match its record ID." });
        }
        if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
          return response(409, { error: "The Patient file is stored as ciphertext but is not marked encrypted." });
        }
        if (!isPatientVaultObjectKey(key, participant.id)) {
          if (key.startsWith("/") || key.includes("\\") || key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
            return response(400, { error: "The legacy medical record reference is invalid." });
          }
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
          id: `eq.${id}`, doctor_id: `eq.${participant.id}`, select: "id,storage_path,file_encrypted", limit: "1",
        });
        key = rows?.[0]?.storage_path ?? "";
        fileEncrypted = rows?.[0]?.file_encrypted === true;
        if (!key) return response(404, { error: "Doctor credential not found." });
        const expectedEncryptedPath = `doctors/${participant.id}/credentials/${id}/encrypted.bin`;
        if (fileEncrypted && key !== expectedEncryptedPath) {
          return response(409, { error: "The encrypted credential path does not match its owner record." });
        }
        if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
          return response(409, { error: "The credential is stored as ciphertext but is not marked encrypted." });
        }
        if (!key.startsWith(`doctors/${participant.id}/credentials/`) ||
            key.startsWith("/") ||
            key.includes("\\") ||
            key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
          if (key.startsWith("/") || key.includes("\\") || key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
            return response(400, { error: "The legacy doctor credential reference is invalid." });
          }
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
          id: `eq.${id}`, select: "id,consultation_id,storage_path,attachment_encrypted", limit: "1",
        });
        const message = rows?.[0];
        if (!message?.consultation_id) return response(404, { error: "Attachment not found." });
        await requireConsultation(message.consultation_id, participant, ["in_progress", "completed"]);
        key = typeof message.storage_path === "string" ? message.storage_path : "";
        fileEncrypted = message.attachment_encrypted === true;
        const consultationRows = await doctorRows("consultation_requests", {
          id: `eq.${message.consultation_id}`,
          select: "id,patient_id",
          limit: "1",
        });
        const consultation = consultationRows?.[0];
        if (!consultation?.patient_id) return response(404, { error: "Attachment consultation was not found." });
        prescriptionPatientId = String(consultation.patient_id);
        prescriptionConsultationId = String(message.consultation_id);
        const expectedEncryptedPath = `consultations/${message.consultation_id}/attachments/${id}/encrypted.bin`;
        if (fileEncrypted && key !== expectedEncryptedPath) {
          return response(409, { error: "The encrypted attachment path does not match its message ID." });
        }
        if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
          return response(409, { error: "The attachment is stored as ciphertext but is not marked encrypted." });
        }
        const r2Prefix = `consultations/${message.consultation_id}/attachments/`;
        if (key.startsWith(r2Prefix)) {
          if (!key.slice(r2Prefix.length) || key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
            return response(400, { error: "The consultation attachment storage path is invalid." });
          }
        } else {
          if (!key.startsWith(`${message.consultation_id}/`) ||
              key.startsWith("/") ||
              key.includes("\\") ||
              key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
            return response(400, { error: "The consultation attachment storage path is invalid." });
          }
          const legacyUrl = await signLegacyStorageObject(
            Deno.env.get("SUPABASE_URL")!,
            DOCTOR_KEY,
            token,
            "consultation-attachments",
            key,
          );
          return response(200, { download_url: legacyUrl, expires_in: 300, legacy: true });
        }
      } else if (kind === "prescription") {
        const rows = await doctorRows("prescriptions", {
          id: `eq.${id}`,
          select: "id,consultation_id,patient_id,doctor_id,status,pdf_storage_path,pdf_encrypted,pdf_sha256",
          limit: "1",
        });
        const prescription = rows?.[0];
        if (!prescription || prescription.status !== "signed") return response(404, { error: "Issued prescription not found." });
        const isPatient = participant.role === "patient" && prescription.patient_id === participant.id;
        const isDoctor = participant.role === "doctor" && prescription.doctor_id === participant.id;
        if (!isPatient && !isDoctor) return response(403, { error: "You are not allowed to open this prescription." });
        key = prescription.pdf_storage_path ?? "";
        fileEncrypted = prescription.pdf_encrypted === true;
        if (fileEncrypted) {
          const pdfSha256 = typeof prescription.pdf_sha256 === "string" ? prescription.pdf_sha256 : "";
          if (
            !key.startsWith(`prescriptions/${id}/`) ||
            !/^prescriptions\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/i.test(key) ||
            !/^[a-f0-9]{64}$/i.test(pdfSha256)
          ) {
            return response(409, { error: "The encrypted prescription PDF pointer or checksum is invalid." });
          }
          const envelopeRows = await doctorRows("medical_encryption_envelopes", {
            resource_type: "eq.prescription_pdf",
            resource_id: `eq.${id}`,
            patient_id: `eq.${prescription.patient_id}`,
            doctor_id: `eq.${prescription.doctor_id}`,
            consultation_id: `eq.${prescription.consultation_id}`,
            storage_path: `eq.${key}`,
            is_current: "eq.true",
            select: "ciphertext_sha256",
            limit: "1",
          });
          const envelopeSha256 = envelopeRows?.[0]?.ciphertext_sha256;
          if (
            typeof envelopeSha256 !== "string" ||
            envelopeSha256.toLowerCase() !== pdfSha256.toLowerCase()
          ) {
            return response(409, { error: "The signed prescription checksum does not match its current encryption envelope." });
          }
        }
        prescriptionPatientId = String(prescription.patient_id);
        prescriptionConsultationId = String(prescription.consultation_id);
      } else {
        return response(403, { error: "You are not allowed to open this file." });
      }
      if (!key) return response(404, { error: "The file record has no R2 object." });
      return response(200, {
        download_url: await signGet(r2, key),
        expires_in: 300,
        file_encrypted: fileEncrypted,
        storage_path: key,
        patient_id: prescriptionPatientId,
        consultation_id: prescriptionConsultationId,
      });
    }

    if (action === "delete-doctor-credential") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const id = typeof input.id === "string" ? input.id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) return response(400, { error: "A valid credential ID is required." });
      const rows = await doctorRows("doctor_credentials", {
        id: `eq.${id}`,
        doctor_id: `eq.${participant.id}`,
        select: "id,storage_path",
        limit: "1",
      });
      const key = typeof rows?.[0]?.storage_path === "string" ? rows[0].storage_path : "";
      if (!key || !key.startsWith(`doctors/${participant.id}/credentials/`) ||
          key.startsWith("/") || key.includes("\\") ||
          key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")) {
        return response(404, { error: "Doctor credential not found or storage path invalid." });
      }
      await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      const doctorUrl = Deno.env.get("SUPABASE_URL") ?? "";
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      const deleted = await fetch(
        `${doctorUrl}/rest/v1/doctor_credentials?id=eq.${encodeURIComponent(id)}&doctor_id=eq.${encodeURIComponent(participant.id)}`,
        { method: "DELETE", headers: { apikey: serviceRoleKey, Authorization: "Bearer " + serviceRoleKey } },
      );
      if (!deleted.ok) return response(502, { error: "The credential file was removed, but its metadata row could not be cleared." });
      return response(200, { deleted: true });
    }

    if (action === "delete-patient-record") {
      if (participant.role !== "patient") return response(403, { error: "Patient account required." });
      const id = typeof input.id === "string" ? input.id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(id)) return response(400, { error: "A valid medical record ID is required." });

      const rows = await patientRows(
        token,
        "GET",
        `patient_health_records?id=eq.${encodeURIComponent(id)}&patient_id=eq.${encodeURIComponent(participant.id)}&select=id,storage_path`,
      );
      const key = typeof rows?.[0]?.storage_path === "string" ? rows[0].storage_path : "";
      if (!key) return response(404, { error: "Medical record not found." });

      if (isPatientVaultObjectKey(key, participant.id)) {
        await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
      } else {
        // Legacy object references must be relative, traversal-free Storage keys.
        if (
          key.startsWith("/") ||
          key.includes("\\") ||
          key.split("/").some((segment: string) => !segment || segment === "." || segment === "..")
        ) {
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

      await patientRows(
        token,
        "DELETE",
        `patient_health_records?id=eq.${encodeURIComponent(id)}&patient_id=eq.${encodeURIComponent(participant.id)}`,
      );
      await deletePatientVaultIndexRow(id, participant.id);
      return response(200, { deleted: true });
    }

    if (action === "issue-prescription") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const prescriptionId = typeof input.prescription_id === "string" ? input.prescription_id : "";
      const issued = await issuePrescription(r2, participant, prescriptionId, token);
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
              body: "Your doctor signed a prescription. Tap to open it.",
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
      const prescriptions = Array.isArray(rows)
        ? rows.map((row: Record<string, unknown>) => ({
            ...row,
            encrypted: row.diagnosis === "[encrypted]",
          }))
        : [];
      return response(200, { prescriptions });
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
        if (!/^[0-9a-f-]{36}$/i.test(id) || !title || !isPatientVaultObjectKey(storagePath, participant.id)) continue;
        await syncPatientVaultIndexRow({
          id,
          patient_id: participant.id,
          record_type: recordType,
          title,
          storage_path: storagePath,
          mime_type: typeof r.mime_type === "string" ? r.mime_type : null,
          recorded_on: typeof r.recorded_on === "string" ? r.recorded_on : null,
          created_at: typeof r.created_at === "string" ? r.created_at : null,
          metadata_encrypted: r.metadata_encrypted === true,
          file_encrypted: r.file_encrypted === true,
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
        `patient_health_records?patient_id=eq.${encodeURIComponent(patientId)}&select=id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at,metadata_encrypted,file_encrypted&order=created_at.desc&limit=50`,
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
        select: "id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at,metadata_encrypted,file_encrypted",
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
      // Patient records and the Doctor Health Vault mirror are the authoritative inventory.

      const healthVault = await Promise.all(
        Array.from(vaultByPath.values()).map(async (item) => {
          const storagePath = String(item.storage_path ?? "");
          const downloadUrl = item.file_encrypted === true
            ? null
            : isPatientVaultObjectKey(storagePath, patientId)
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

      let encryptedNoteIds = new Set<string>();
      let notesByCid = new Map<string, Record<string, unknown>>();
      let rxByCid = new Map<string, Array<Record<string, unknown>>>();
      let msgsByCid = new Map<string, Array<Record<string, unknown>>>();
      let txSumByCid = new Map<string, Record<string, unknown>>();
      let txSegByCid = new Map<string, Array<Record<string, unknown>>>();

      if (priorIds.length > 0) {
        const inFilter = `in.(${priorIds.join(",")})`;
        const [notes, rxRows, msgRows, sumRows, segRows, noteEnvelopeRows] = await Promise.all([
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
            select: "id,consultation_id,sender_id,message_type,body,storage_path,attachment_encrypted,created_at",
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
          doctorRows("medical_encryption_envelopes", {
            resource_type: "eq.clinical_note",
            consultation_id: inFilter,
            is_current: "eq.true",
            select: "resource_id",
            limit: "100",
          }).catch(() => []),
        ]);
        const encryptedNoteIds = new Set<string>(
          Array.isArray(noteEnvelopeRows)
            ? noteEnvelopeRows.map((row: Record<string, unknown>) => String(row.resource_id ?? "")).filter(Boolean)
            : [],
        );

        if (Array.isArray(noteEnvelopeRows)) {
          for (const row of noteEnvelopeRows) {
            const rid = String(row.resource_id ?? "");
            if (rid) encryptedNoteIds.add(rid);
          }
        }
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
        const note = notesByCid.get(cid) ?? null;
        const noteHasPlaintext = Boolean(note && [
          "subjective", "objective", "assessment", "plan",
        ].some((field) => {
          const val = (note as Record<string, unknown>)[field];
          return typeof val === "string" && val.trim().length > 0 && val.trim() !== "[encrypted]";
        }));
        const clinicalNoteEncrypted = Boolean(
          note && (encryptedNoteIds.has(String((note as Record<string, unknown>).id ?? "")) || !noteHasPlaintext),
        );
        const rxList = (rxByCid.get(cid) ?? []).map((rx) => ({
          ...rx,
          encrypted: rx.diagnosis === "[encrypted]",
        }));
        return {
          consultation: c,
          doctor: doctorMap.get(docId) ?? null,
          clinical_note: note,
          clinical_note_encrypted: clinicalNoteEncrypted,
          prescriptions: rxList,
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

    if (action === "doctor-vault-download-url-batch") {
      if (participant.role !== "doctor") return response(403, { error: "Doctor account required." });
      const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
      const resources = Array.isArray(input.resources) ? input.resources : [];
      if (resources.length < 1 || resources.length > 20) {
        return response(400, { error: "Batch download accepts between 1 and 20 files." });
      }
      const { patientId, vaultUnlocked } = await verifyActiveConsultationForDoctor(consultationId, participant.id);
      if (!vaultUnlocked) {
        return response(403, { error: "Prior files are only available during an active connected call with this patient." });
      }

      const downloads: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      for (const item of resources) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return response(400, { error: "Each batch file must be an object." });
        }
        const value = item as Record<string, unknown>;
        const kind = typeof value.kind === "string" ? value.kind : "";
        const itemId = typeof value.id === "string" ? value.id.trim() : "";
        const requestedPath = typeof value.storage_path === "string" ? value.storage_path.trim() : "";
        if (!["prior_attachment", "prior_prescription"].includes(kind) ||
            !/^[0-9a-f-]{36}$/i.test(itemId)) {
          return response(400, { error: "A valid prior file kind and UUID are required." });
        }
        const dedupeKey = kind + ":" + itemId;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        let key = "";
        let fileEncrypted = false;
        let priorConsultationId = "";
        if (kind === "prior_prescription") {
          const rows = await doctorRows("prescriptions", {
            id: `eq.${itemId}`,
            patient_id: `eq.${patientId}`,
            status: "eq.signed",
            select: "id,consultation_id,patient_id,status,pdf_storage_path,pdf_encrypted",
            limit: "1",
          });
          const prescription = rows?.[0];
          if (!prescription?.consultation_id || prescription.patient_id !== patientId) {
            return response(404, { error: "Signed prescription PDF not found for this patient." });
          }
          priorConsultationId = String(prescription.consultation_id);
          const parent = await doctorRows("consultation_requests", {
            id: `eq.${priorConsultationId}`,
            patient_id: `eq.${patientId}`,
            status: "eq.completed",
            select: "id",
            limit: "1",
          });
          if (!parent?.[0]) return response(403, { error: "Prescription is not part of a completed consultation for this patient." });
          key = typeof prescription.pdf_storage_path === "string" ? prescription.pdf_storage_path : "";
          fileEncrypted = prescription.pdf_encrypted === true;
          if (fileEncrypted && !/^prescriptions\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/i.test(key)) {
            return response(409, { error: "Encrypted prescription PDF path does not match its resource." });
          }
        } else {
          const rows = await doctorRows("consultation_messages", {
            id: `eq.${itemId}`,
            select: "id,consultation_id,storage_path,attachment_encrypted,message_type",
            limit: "1",
          });
          const message = rows?.[0];
          if (!message?.consultation_id || !["image", "document"].includes(String(message.message_type))) {
            return response(404, { error: "Prior consultation attachment not found." });
          }
          priorConsultationId = String(message.consultation_id);
          const parent = await doctorRows("consultation_requests", {
            id: `eq.${priorConsultationId}`,
            patient_id: `eq.${patientId}`,
            status: "eq.completed",
            select: "id",
            limit: "1",
          });
          if (!parent?.[0]) return response(403, { error: "Attachment is not part of a completed consultation for this patient." });
          key = typeof message.storage_path === "string" ? message.storage_path : "";
          fileEncrypted = message.attachment_encrypted === true;
          const expected = `consultations/${priorConsultationId}/attachments/${itemId}/encrypted.bin`;
          if (fileEncrypted && key !== expected) {
            return response(409, { error: "Encrypted attachment path does not match its message." });
          }
          if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
            return response(409, { error: "Attachment is ciphertext but is not marked encrypted." });
          }
        }

        if (!key || (requestedPath && requestedPath !== key) ||
            key.startsWith("/") || key.includes("\\") || key.includes("%") ||
            key.split("/").some((part) => !part || part === "." || part === "..")) {
          return response(409, { error: "Prior file path is missing or does not match its verified record." });
        }
        downloads.push({
          id: itemId,
          kind,
          download_url: await signGet(r2, key),
          storage_path: key,
          file_encrypted: fileEncrypted,
          patient_id: patientId,
          consultation_id: priorConsultationId,
          expires_in: 300,
        });
      }
      return response(200, { resources: downloads, active_consultation_id: consultationId });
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
      let fileEncrypted = false;
      let priorPrescriptionPatientId: string | null = patientId;
      let priorPrescriptionConsultationId: string | null = consultationId;
      if (kind === "patient_vault") {
        let record: Record<string, unknown> | null = null;
        if (/^[0-9a-f-]{36}$/i.test(itemId)) {
          const remoteRows = await patientAdminRows(
            `patient_health_records?id=eq.${encodeURIComponent(itemId)}&patient_id=eq.${encodeURIComponent(patientId)}&select=id,storage_path,file_encrypted&limit=1`,
          ).catch(() => []);
          record = Array.isArray(remoteRows) && remoteRows[0]
            ? remoteRows[0]
            : null;
          if (!record) {
            const indexed = await doctorRows("patient_health_vault_index", {
              id: `eq.${itemId}`,
              patient_id: `eq.${patientId}`,
              select: "id,storage_path,file_encrypted",
              limit: "1",
            }).catch(() => []);
            record = indexed?.[0] ?? null;
          }
        }

        if (record) {
          const recordedPath = typeof record.storage_path === "string" ? record.storage_path : "";
          if (!isPatientVaultObjectKey(recordedPath, patientId)) {
            return response(409, { error: "The Patient Health Vault record has an invalid storage reference." });
          }
          if (storagePathArg && storagePathArg !== recordedPath) {
            return response(403, { error: "The requested Patient file path does not match its owner record." });
          }
          key = recordedPath;
          fileEncrypted = record.file_encrypted === true;
          const expectedEncryptedPath = `patients/${patientId}/records/${itemId}/encrypted.bin`;
          if (fileEncrypted && key !== expectedEncryptedPath) {
            return response(409, { error: "The encrypted Patient file path does not match its record." });
          }
          if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
            return response(409, { error: "The Patient file is stored as ciphertext but is not marked encrypted." });
          }
        } else if (
          storagePathArg &&
          isPatientVaultObjectKey(storagePathArg, patientId) &&
          !storagePathArg.endsWith("/encrypted.bin")
        ) {
          // R2-only legacy listing entries have no database row or envelope.
          key = storagePathArg;
        } else {
          return response(404, { error: "Patient Health Vault file metadata could not be verified." });
        }
      } else if (kind === "prior_prescription") {
        const rxRows = await doctorRows("prescriptions", {
          id: `eq.${itemId}`,
          patient_id: `eq.${patientId}`,
          status: "eq.signed",
          select: "id,consultation_id,patient_id,status,pdf_storage_path,pdf_encrypted",
          limit: "1",
        });
        const prescription = rxRows?.[0];
        if (!prescription?.consultation_id || prescription.patient_id !== patientId || prescription.status !== "signed") {
          return response(404, { error: "Signed prescription PDF not found for this patient." });
        }
        const parentRows = await doctorRows("consultation_requests", {
          id: `eq.${prescription.consultation_id}`,
          patient_id: `eq.${patientId}`,
          status: "eq.completed",
          select: "id",
          limit: "1",
        });
        if (!parentRows?.[0]) {
          return response(403, { error: "Prescription is not part of a completed consultation for this patient." });
        }
        key = prescription.pdf_storage_path ?? "";
        fileEncrypted = prescription.pdf_encrypted === true;
        if (fileEncrypted && !/^prescriptions\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/i.test(key)) {
          return response(409, { error: "The encrypted prescription PDF path does not match its resource." });
        }
        priorPrescriptionPatientId = prescription?.patient_id ? String(prescription.patient_id) : null;
        priorPrescriptionConsultationId = prescription?.consultation_id ? String(prescription.consultation_id) : null;
      } else if (kind === "prior_attachment") {
        const msgRows = await doctorRows("consultation_messages", {
          id: `eq.${itemId}`,
          select: "id,consultation_id,storage_path,attachment_encrypted",
          limit: "1",
        });
        const msg = msgRows?.[0];
        if (!msg?.consultation_id) return response(404, { error: "Attachment not found." });
        const ownerRows = await doctorRows("consultation_requests", {
          id: `eq.${msg.consultation_id}`,
          patient_id: `eq.${patientId}`,
          status: "eq.completed",
          select: "id",
          limit: "1",
        });
        if (!ownerRows?.[0]) return response(403, { error: "Attachment is not part of a completed consultation for this patient." });
        key = typeof msg.storage_path === "string" ? msg.storage_path : "";
        fileEncrypted = msg.attachment_encrypted === true;
        if (!key) return response(404, { error: "Attachment file reference not found." });
        if (fileEncrypted && key !== `consultations/${msg.consultation_id}/attachments/${itemId}/encrypted.bin`) {
          return response(409, { error: "The encrypted attachment path does not match its message." });
        }
        if (!fileEncrypted && key.endsWith("/encrypted.bin")) {
          return response(409, { error: "The attachment is stored as ciphertext but is not marked encrypted." });
        }
        priorPrescriptionPatientId = patientId;
        priorPrescriptionConsultationId = String(msg.consultation_id);
      }

      if (!key) return response(404, { error: "File record not found." });
      return response(200, {
        id: itemId,
        kind,
        download_url: await signGet(r2, key),
        storage_path: key,
        expires_in: 300,
        file_encrypted: fileEncrypted,
        patient_id: priorPrescriptionPatientId,
        consultation_id: priorPrescriptionConsultationId,
      });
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
    if (error instanceof ClientRequestError) {
      return response(error.status, { error: error.message });
    }
    console.error("r2-files internal failure", {
      error_name: error instanceof Error ? error.name : "UnknownError",
      message,
    });
    return response(500, {
      code: "PRIVATE_FILE_SERVICE_UNAVAILABLE",
      error: "Private file service is temporarily unavailable.",
    });
  }
});
