import "jsr:@supabase/functions-js/edge-runtime.d.ts";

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

// This legacy endpoint accepted a static MEDLIVE_PAYOUT_ADMIN_TOKEN and performed
// payout actions outside the Admin Control Plane's RBAC, two-person approvals,
// and audit trail. All payout reviews now go through the Admin API and the
// admin_review_doctor_withdrawal service-role RPC.
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  console.warn(JSON.stringify({
    event: "legacy_payout_review_endpoint_disabled",
    at: new Date().toISOString(),
    method: req.method,
  }));
  return reply(410, {
    error: "This legacy payout endpoint is disabled. Use the Medlive Admin Control Plane payout approval workflow.",
    code: "LEGACY_PAYOUT_ENDPOINT_DISABLED",
  });
});
