import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import QRCode from "npm:qrcode@1.5.4";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}
function adminHeaders(key: string) {
  return { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
}
async function rows(base: string, key: string, table: string, params: Record<string,string>) {
  const url = new URL(base + "/rest/v1/" + table);
  for (const [name,value] of Object.entries(params)) url.searchParams.set(name,value);
  const response = await fetch(url, { headers: adminHeaders(key) });
  if (!response.ok) throw new Error("Payment records could not be loaded.");
  return await response.json();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return reply(401, { error: "Patient session required." });
  const auth = await fetch(PATIENT_URL + "/auth/v1/user", {
    headers: { apikey: PATIENT_KEY, Authorization: "Bearer " + token },
  });
  if (!auth.ok) return reply(401, { error: "Patient session is invalid." });
  const patient = await auth.json();
  if (!patient?.id) return reply(401, { error: "Patient identity could not be verified." });
  let input: Record<string,unknown>;
  try { input = await req.json(); } catch { return reply(400,{error:"Invalid request body."}); }

  const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) return reply(400,{error:"A valid consultation ID is required."});
  const base = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vpa = Deno.env.get("MEDLIVE_UPI_VPA")?.trim();
  const payee = Deno.env.get("MEDLIVE_UPI_PAYEE_NAME")?.trim() || "Medlive";
  if (!base || !key) return reply(503,{error:"Payment service is not configured."});
  if (!vpa || !/^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$/.test(vpa)) {
    return reply(503,{error:"Medlive UPI receiving ID is not configured."});
  }
  try {
    const consults = await rows(base,key,"consultation_requests",{
      select:"id,patient_id,status,payment_status,request_type,patient_price_paise",
      id:"eq." + consultationId,
      patient_id:"eq." + String(patient.id),
      limit:"1",
    });
    const consultation = consults[0];
    if (!consultation) return reply(404,{error:"Consultation request not found."});
    if (consultation.patient_price_paise !== 20000) {
      return reply(400,{error:"The consultation amount is not valid for UPI checkout."});
    }
    const standardDue = consultation.request_type === "standard"
      && consultation.status === "payment_pending"
      && ["pending","failed"].includes(consultation.payment_status);
    const emergencyDue = consultation.request_type === "emergency"
      && consultation.status === "completed"
      && consultation.payment_status === "deferred";
    if (!standardDue && !emergencyDue) {
      return reply(409,{error:"This consultation is not waiting for UPI payment."});
    }
    const existing = await rows(base,key,"consultation_payments",{
      select:"id,upi_transaction_reference,payment_link_url,amount_paise,status,expires_at",
      consultation_id:"eq." + consultationId,
      patient_id:"eq." + String(patient.id),
      provider:"eq.upi_manual",
      status:"eq.created",
      order:"created_at.desc",
      limit:"1",
    });
    let payment = existing[0];
    if (payment?.expires_at && Date.parse(payment.expires_at) <= Date.now()) {
      await fetch(base + "/rest/v1/consultation_payments?id=eq." + payment.id, {
        method:"PATCH",
        headers:{...adminHeaders(key),Prefer:"return=minimal"},
        body:JSON.stringify({status:"expired"}),
      });
      payment = null;
    }
    if (!payment) {
      const reference = "ML" + crypto.randomUUID().replaceAll("-","").slice(0,20).toUpperCase();
      const params = new URLSearchParams({
        pa:vpa,pn:payee.slice(0,50),tr:reference,
        tn:"Medlive consultation " + consultationId.slice(0,8),
        am:"200.00",cu:"INR",
      });
      const upiUri = "upi://pay?" + params.toString();
      const expiresAt = new Date(Date.now()+15*60*1000).toISOString();
      const inserted = await fetch(base + "/rest/v1/consultation_payments",{
        method:"POST",
        headers:{...adminHeaders(key),Prefer:"return=representation"},
        body:JSON.stringify({
          consultation_id:consultationId,patient_id:String(patient.id),
          provider:"upi_manual",upi_transaction_reference:reference,
          payment_link_url:upiUri,amount_paise:20000,currency:"INR",
          status:"created",expires_at:expiresAt,
        }),
      });
      if (!inserted.ok) throw new Error("UPI payment session could not be created.");
      payment = (await inserted.json())[0];
    }
    if (!payment?.id || !payment.payment_link_url || !payment.upi_transaction_reference) {
      throw new Error("UPI payment session is incomplete.");
    }
    const qr = await QRCode.toDataURL(payment.payment_link_url,{errorCorrectionLevel:"M",margin:2,width:340});
    return reply(200,{
      payment_id:payment.id,consultation_id:consultationId,
      transaction_reference:payment.upi_transaction_reference,
      amount_paise:20000,currency:"INR",upi_vpa:vpa,payee_name:payee,
      upi_uri:payment.payment_link_url,qr_code_data_url:qr,
      expires_at:payment.expires_at,status:"created",
      instructions:"Scan this QR in your UPI app and pay exactly ₹200. Return to Medlive and submit the UTR shown in your UPI receipt. A doctor is assigned only after payment verification.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "UPI checkout failed.";
    console.error("create-upi-payment failed",message);
    return reply(400,{error:message});
  }
});
