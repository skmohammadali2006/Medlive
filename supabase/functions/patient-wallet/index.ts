import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = Deno.env.get("MEDLIVE_PATIENT_SUPABASE_URL") ?? "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = Deno.env.get("MEDLIVE_PATIENT_SUPABASE_PUBLISHABLE_KEY") ?? "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const CONSULTATION_FEE_PAISE = 20000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

function adminHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

async function sendPatientPush(
  doctorUrl: string,
  serviceRoleKey: string,
  patientId: string,
  notificationType: string,
  title: string,
  body: string,
  extraData: Record<string, string> = {},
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
      body: JSON.stringify({
        action: "dispatch",
        app_target: "medlive_patient",
        user_ids: [patientId],
        notification_type: notificationType,
        channel: "medlive_updates",
        title,
        body,
        data: { deep_link: "wallet", ...extraData },
      }),
      signal: AbortSignal.timeout(2500),
    });
  } catch (err) {
    console.error("Wallet push warning:", err);
  }
}

async function fetchWalletPayload(doctorUrl: string, serviceRoleKey: string, patientId: string) {
  const [summaryRes, txRes] = await Promise.all([
    fetch(`${doctorUrl}/rest/v1/rpc/get_patient_wallet_summary`, {
      method: "POST",
      headers: adminHeaders(serviceRoleKey),
      body: JSON.stringify({ p_patient_id: patientId }),
    }),
    fetch(
      `${doctorUrl}/rest/v1/patient_wallet_transactions?select=id,entry_type,amount_paise,balance_after_paise,currency,consultation_id,description,created_at&patient_id=eq.${encodeURIComponent(patientId)}&order=created_at.desc&limit=50`,
      { headers: adminHeaders(serviceRoleKey) },
    ),
  ]);

  if (!summaryRes.ok) {
    const detail = await summaryRes.text();
    throw new Error(`Could not load wallet summary: ${detail.slice(0, 200)}`);
  }

  const summaryRows = await summaryRes.json();
  const summary = Array.isArray(summaryRows) ? summaryRows[0] : summaryRows;
  const transactions = txRes.ok ? await txRes.json() : [];

  return {
    patient_id: patientId,
    balance_paise: Number(summary?.balance_paise ?? 0),
    currency: String(summary?.currency ?? "INR"),
    consultation_fee_paise: Number(summary?.consultation_fee_paise ?? CONSULTATION_FEE_PAISE),
    transactions: Array.isArray(transactions) ? transactions : [],
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET" && req.method !== "POST") {
    return reply(405, { error: "Method not allowed." });
  }

  const authorization = req.headers.get("Authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken || accessToken === authorization) {
    return reply(401, { error: "A Medlive patient session is required." });
  }

  const authResponse = await fetch(`${MEDLIVE_URL}/auth/v1/user`, {
    headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await authResponse.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) {
    return reply(503, { error: "Wallet service is not configured." });
  }

  try {
    if (req.method === "GET") {
      return reply(200, await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id)));
    }

    let input: Record<string, unknown> = {};
    try {
      input = await req.json();
    } catch {
      return reply(400, { error: "Invalid request body." });
    }

    const action = typeof input.action === "string" ? input.action : "summary";
    if (action === "summary") {
      return reply(200, await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id)));
    }

    if (action === "topup") {
      const amountPaise = Number(input.amount_paise);
      if (!Number.isInteger(amountPaise) || amountPaise < 10000 || amountPaise > 5000000) {
        return reply(400, { error: "Enter a wallet top-up amount between ₹100 and ₹50,000." });
      }
      const note = typeof input.note === "string" ? input.note.trim().slice(0, 200) : null;
      const topupRes = await fetch(`${doctorUrl}/rest/v1/rpc/top_up_patient_wallet`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_patient_id: String(user.id),
          p_amount_paise: amountPaise,
          p_note: note || "Added money to MedLive Wallet",
        }),
      });
      if (!topupRes.ok) {
        const detail = await topupRes.text();
        console.error("top_up_patient_wallet failed", detail.slice(0, 300));
        return reply(400, { error: "Could not add money to your wallet. Please try again." });
      }
      await sendPatientPush(
        doctorUrl,
        serviceRoleKey,
        String(user.id),
        "wallet_credit",
        "MedLive Wallet Credited",
        `₹${(amountPaise / 100).toFixed(2)} added to your MedLive Wallet cleanly.`,
        { amount_paise: String(amountPaise) },
      );
      return reply(200, await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id)));
    }

    if (action === "walk_redeem_wallet") {
      const withdrawalId = typeof input.withdrawal_id === "string" ? input.withdrawal_id.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(withdrawalId)) {
        return reply(400, { error: "Valid Walk&Earn redemption ID is required." });
      }

      // Verify redemption row directly from the Patient Supabase project using the authenticated patient JWT.
      const lookupRes = await fetch(
        `${MEDLIVE_URL}/rest/v1/patient_walk_withdrawals?id=eq.${encodeURIComponent(withdrawalId)}&select=id,patient_id,coins_spent,amount_paise,channel,status`,
        {
          headers: {
            apikey: MEDLIVE_PUBLISHABLE_KEY,
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );
      if (!lookupRes.ok) {
        return reply(400, { error: "Could not verify Walk&Earn redemption from Patient Supabase." });
      }
      const rows = await lookupRes.json();
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row || String(row.patient_id) !== String(user.id) || row.channel !== "medlive_wallet") {
        return reply(404, { error: "Walk&Earn wallet transfer record not found." });
      }
      const coinsSpent = Number(row.coins_spent ?? 0);
      const amountPaise = Number(row.amount_paise ?? 0);
      if (!Number.isInteger(coinsSpent) || coinsSpent < 50 || amountPaise !== coinsSpent * 10) {
        return reply(400, { error: "Walk&Earn transfer amount is invalid." });
      }

      // A cross-project redemption is a two-step saga. Only rows still marked
      // processing may be credited. Replays after completion are read-only.
      if (row.status === "completed") {
        const wallet = await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id));
        return reply(200, { wallet, credited_paise: amountPaise, already_completed: true });
      }
      if (row.status !== "processing") {
        return reply(409, { error: "This Walk&Earn redemption is not awaiting transfer.", status: row.status ?? "unknown" });
      }

      const creditRes = await fetch(`${doctorUrl}/rest/v1/rpc/credit_wallet_from_walk_redemption`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_patient_id: String(user.id),
          p_withdrawal_id: withdrawalId,
          p_amount_paise: amountPaise,
          p_coins: coinsSpent,
        }),
      });
      if (!creditRes.ok) {
        const detail = await creditRes.text();
        console.error("credit_wallet_from_walk_redemption failed", detail.slice(0, 300));
        return reply(400, { error: "Could not credit Walk&Earn rewards to MedLive Wallet." });
      }

      const completeRes = await fetch(`${MEDLIVE_URL}/rest/v1/rpc/complete_my_walk_wallet_redemption`, {
        method: "POST",
        headers: {
          apikey: MEDLIVE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_withdrawal_id: withdrawalId }),
      });
      if (!completeRes.ok) {
        const detail = await completeRes.text().catch(() => "");
        console.error("complete_my_walk_wallet_redemption failed after idempotent Doctor credit", detail.slice(0, 260));
        return reply(502, {
          error: "Your wallet credit has been recorded. The redemption status is still being reconciled. Retry this same redemption to finish safely.",
          status: "processing",
          withdrawal_id: withdrawalId,
        });
      }

      await sendPatientPush(
        doctorUrl,
        serviceRoleKey,
        String(user.id),
        "walk_reward",
        "Walk & Earn Coins Redeemed!",
        `${coinsSpent} coins (₹${(amountPaise / 100).toFixed(2)}) transferred to your MedLive Wallet.`,
        { coins: String(coinsSpent), amount_paise: String(amountPaise), deep_link: "walk_earn" },
      );

      const wallet = await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id));
      return reply(200, {
        wallet,
        credited_paise: amountPaise,
        already_completed: false,
      });
    }

    return reply(400, { error: "Unsupported wallet action." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Wallet operation failed.";
    console.error("patient-wallet failed", message);
    return reply(502, { error: message });
  }
});
