import "jsr:@supabase/functions-js/edge-runtime.d.ts";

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
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return reply(401, { error: "A Medlive patient session is required." });
  const auth = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_KEY, Authorization: `Bearer ${token}` },
  });
  if (!auth.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await auth.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });
  let input: Record<string,unknown>;
  try { input = await req.json(); } catch { return reply(400, { error: "Invalid request body." }); }
  const paymentId = typeof input.payment_id === "string" ? input.payment_id : "";
  const utr = typeof input.utr === "string" ? input.utr.trim().replace(/\s+/g,"").toUpperCase() : "";
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return reply(400, { error: "A valid payment ID is required." });
  if (!/^[A-Z0-9]{6,35}$/.test(utr)) return reply(400, { error: "Enter the UTR or transaction reference from your UPI receipt." });
  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation payment service is not configured." });
  const response = await fetch(`${doctorUrl}/rest/v1/rpc/submit_upi_payment`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_payment_id: paymentId,
      p_patient_id: String(user.id),
      p_utr: utr,
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("submit_upi_payment failed", detail.slice(0,300));
    return reply(400, { error: detail.includes("duplicate key") ? "This UTR has already been submitted." : "UPI reference could not be submitted. Check the payment and try again." });
  }
  const data = await response.json();
  const row = Array.isArray(data) ? data[0] : data;
  return reply(200, {
    payment_id: row?.payment_id ?? paymentId,
    consultation_id: row?.consultation_id,
    status: row?.payment_status ?? "pending_verification",
    message: "UTR submitted. Medlive will verify the payment before assigning a doctor. Do not pay again unless support confirms the first payment failed.",
  });
});
