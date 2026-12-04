import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-medlive-admin-token",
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

  const expected = Deno.env.get("MEDLIVE_PAYOUT_ADMIN_TOKEN");
  const supplied = req.headers.get("x-medlive-admin-token") ?? "";
  if (!expected || supplied !== expected) {
    return reply(401, { error: "Payout administration access denied." });
  }

  const base = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !serviceKey) {
    return reply(503, { error: "Doctor payout service is not configured." });
  }

  let input: Record<string, unknown>;
  try { input = await req.json(); } catch {
    return reply(400, { error: "Invalid request body." });
  }

  const action = typeof input.action === "string" ? input.action : "review";
  if (action === "list_pending") {
    const queueUrl = new URL(base + "/rest/v1/doctor_withdrawal_requests");
    queueUrl.searchParams.set(
      "select",
      "id,doctor_id,amount_paise,method,upi_id,bank_beneficiary_name,bank_name,bank_account_number,bank_ifsc_code,status,requested_at,reviewed_at,admin_note"
    );
    queueUrl.searchParams.set("status", "in.(requested,processing)");
    queueUrl.searchParams.set("order", "requested_at.asc");
    queueUrl.searchParams.set("limit", "100");
    const queueResponse = await fetch(queueUrl, {
      headers: {
        apikey: serviceKey,
        Authorization: "Bearer " + serviceKey,
        "Content-Type": "application/json",
      },
    });
    if (!queueResponse.ok) {
      console.error("pending doctor withdrawal queue failed", (await queueResponse.text()).slice(0, 300));
      return reply(502, { error: "Pending withdrawal requests could not be loaded." });
    }
    const withdrawals = await queueResponse.json();
    return reply(200, { count: withdrawals.length, withdrawals });
  }
  if (action !== "review") {
    return reply(400, { error: "Choose list_pending or review." });
  }

  const withdrawalId = typeof input.withdrawal_id === "string" ? input.withdrawal_id : "";
  const decision = typeof input.decision === "string" ? input.decision : "";
  const note = typeof input.admin_note === "string" ? input.admin_note.slice(0, 1000) : null;
  const reference = typeof input.transfer_reference === "string"
    ? input.transfer_reference.trim().slice(0, 120)
    : null;

  if (!/^[0-9a-f-]{36}$/i.test(withdrawalId) ||
      !["processing", "paid", "rejected"].includes(decision)) {
    return reply(400, { error: "A valid withdrawal ID and processing, paid or rejected decision are required." });
  }
  if (decision === "paid" && (!reference || reference.length < 6)) {
    return reply(400, { error: "Enter the UTR or settlement reference after the transfer is completed." });
  }

  const response = await fetch(base + "/rest/v1/rpc/admin_review_doctor_withdrawal", {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_withdrawal_id: withdrawalId,
      p_decision: decision,
      p_admin_note: note,
      p_transfer_reference: reference,
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error("admin_review_doctor_withdrawal failed", detail.slice(0, 400));
    return reply(409, { error: "Withdrawal could not be updated. It may already be closed or the transfer reference may be invalid." });
  }

  const raw = await response.json();
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (row?.doctor_id) {
    try {
      const amountRupees = (Number(row.amount_paise ?? 0) / 100).toFixed(2);
      const title = decision === "paid"
        ? "Doctor Payout Settled"
        : decision === "processing"
          ? "Withdrawal Processing"
          : "Withdrawal Request Update";
      const body = decision === "paid"
        ? `₹${amountRupees} has been settled to your account${reference ? ` (Ref: ${reference})` : ""}.`
        : decision === "processing"
          ? `Your ₹${amountRupees} withdrawal request is being processed.`
          : `Your ₹${amountRupees} withdrawal request was declined${note ? `: ${note}` : ". Funds remain in your available balance."}`;
      await fetch(`${base}/functions/v1/push-tokens`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`,
          "x-medlive-internal-key": serviceKey,
        },
        body: JSON.stringify({
          action: "dispatch",
          app_target: "medlive_doctor",
          user_ids: [String(row.doctor_id)],
          notification_type: "withdrawal_update",
          channel: "medlive_updates",
          title,
          body,
          data: { withdrawal_id: String(row.id ?? withdrawalId), status: String(row.status ?? decision) },
        }),
        signal: AbortSignal.timeout(2500),
      });
    } catch (err) {
      console.error("Withdrawal push dispatch warning:", err);
    }
  }
  return reply(200, {
    withdrawal_id: row?.id ?? withdrawalId,
    doctor_id: row?.doctor_id,
    amount_paise: row?.amount_paise,
    method: row?.method,
    status: row?.status,
    transfer_reference: row?.transfer_reference,
    message: decision === "paid"
      ? "Withdrawal marked paid. The doctor ledger has been updated idempotently."
      : decision === "processing"
        ? "Withdrawal marked as processing."
        : "Withdrawal request rejected. The funds remain in the doctor's available balance.",
  });
});
