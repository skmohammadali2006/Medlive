import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return reply(405, { error: "Method not allowed" });
  const authorization = req.headers.get("Authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken || accessToken === authorization) return reply(401, { error: "A Medlive patient session is required." });

  const authResponse = await fetch(`${MEDLIVE_URL}/auth/v1/user`, {
    headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await authResponse.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation service is not configured." });

  const url = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  url.searchParams.set("select", "id,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at");
  url.searchParams.set("patient_id", `eq.${user.id}`);
  url.searchParams.set("order", "created_at.desc");
  url.searchParams.set("limit", "50");
  const [response, walletRes] = await Promise.all([
    fetch(url, {
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
    }),
    fetch(`${doctorUrl}/rest/v1/rpc/get_patient_wallet_summary`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_patient_id: String(user.id) }),
    }).catch(() => null),
  ]);
  if (!response.ok) return reply(502, { error: "Consultation history is temporarily unavailable." });
  let walletBalancePaise: number | null = null;
  if (walletRes && walletRes.ok) {
    const walletRows = await walletRes.json();
    const row = Array.isArray(walletRows) ? walletRows[0] : walletRows;
    if (row && row.balance_paise != null) walletBalancePaise = Number(row.balance_paise);
  }
  return reply(200, { consultations: await response.json(), wallet_balance_paise: walletBalancePaise });
});
