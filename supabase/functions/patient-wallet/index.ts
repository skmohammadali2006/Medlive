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

async function fetchWalkPayload(doctorUrl: string, serviceRoleKey: string, patientId: string) {
  const pid = encodeURIComponent(patientId);
  const [summaryRes, logsRes, txRes, withdrawRes] = await Promise.all([
    fetch(`${doctorUrl}/rest/v1/rpc/get_patient_walk_summary`, {
      method: "POST",
      headers: adminHeaders(serviceRoleKey),
      body: JSON.stringify({ p_patient_id: patientId }),
    }),
    fetch(
      `${doctorUrl}/rest/v1/patient_walk_daily_logs?select=activity_date,steps,coins_awarded,distance_meters,calories,source,updated_at&patient_id=eq.${pid}&order=activity_date.desc&limit=31`,
      { headers: adminHeaders(serviceRoleKey) },
    ),
    fetch(
      `${doctorUrl}/rest/v1/patient_walk_transactions?select=id,entry_type,coins_delta,coins_after,rupees_paise,description,created_at&patient_id=eq.${pid}&order=created_at.desc&limit=40`,
      { headers: adminHeaders(serviceRoleKey) },
    ),
    fetch(
      `${doctorUrl}/rest/v1/patient_walk_withdrawals?select=id,coins_spent,amount_paise,channel,destination_label,status,created_at&patient_id=eq.${pid}&order=created_at.desc&limit=30`,
      { headers: adminHeaders(serviceRoleKey) },
    ),
  ]);

  if (!summaryRes.ok) {
    const detail = await summaryRes.text();
    throw new Error(`Could not load Walk&Earn summary: ${detail.slice(0, 200)}`);
  }

  const summaryRows = await summaryRes.json();
  const summary = Array.isArray(summaryRows) ? summaryRows[0] : summaryRows;
  const dailyLogs = logsRes.ok ? await logsRes.json() : [];
  const transactions = txRes.ok ? await txRes.json() : [];
  const withdrawals = withdrawRes.ok ? await withdrawRes.json() : [];

  return {
    patient_id: patientId,
    coin_balance: Number(summary?.coin_balance ?? 0),
    lifetime_coins_earned: Number(summary?.lifetime_coins_earned ?? 0),
    lifetime_steps: Number(summary?.lifetime_steps ?? 0),
    daily_step_goal: Number(summary?.daily_step_goal ?? 6000),
    coins_per_1000_steps: Number(summary?.coins_per_1000_steps ?? 20),
    paise_per_coin: Number(summary?.paise_per_coin ?? 10),
    daily_logs: Array.isArray(dailyLogs) ? dailyLogs : [],
    transactions: Array.isArray(transactions) ? transactions : [],
    withdrawals: Array.isArray(withdrawals) ? withdrawals : [],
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
      const payload = await fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id));
      return reply(200, payload);
    }

    if (action === "walk_summary") {
      return reply(200, await fetchWalkPayload(doctorUrl, serviceRoleKey, String(user.id)));
    }

    if (action === "walk_sync") {
      const steps = Number(input.steps ?? 0);
      if (!Number.isFinite(steps) || steps < 0 || steps > 100000) {
        return reply(400, { error: "Invalid step count." });
      }
      const activityDate = typeof input.activity_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.activity_date)
        ? input.activity_date
        : new Date().toISOString().slice(0, 10);
      const source = input.source === "manual_sync" ? "manual_sync" : "device_sensor";
      const dailyGoal = typeof input.daily_goal === "number" && input.daily_goal >= 1000 && input.daily_goal <= 50000
        ? Math.round(input.daily_goal)
        : null;

      const syncRes = await fetch(`${doctorUrl}/rest/v1/rpc/sync_patient_walk_steps`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_patient_id: String(user.id),
          p_activity_date: activityDate,
          p_steps: Math.round(steps),
          p_source: source,
          p_daily_goal: dailyGoal,
        }),
      });
      if (!syncRes.ok) {
        const detail = await syncRes.text();
        console.error("sync_patient_walk_steps failed", detail.slice(0, 300));
        return reply(400, { error: "Could not sync today's steps. Please try again." });
      }
      const syncRows = await syncRes.json();
      const syncItem = Array.isArray(syncRows) ? syncRows[0] : syncRows;
      const payload = await fetchWalkPayload(doctorUrl, serviceRoleKey, String(user.id));
      return reply(200, { ...payload, newly_earned_coins: Number(syncItem?.newly_earned_coins ?? 0) });
    }

    if (action === "walk_redeem_wallet") {
      const coins = Number(input.coins ?? 0);
      if (!Number.isInteger(coins) || coins < 50 || coins > 100000) {
        return reply(400, { error: "Minimum 50 coins (₹5) required to redeem to MedLive Wallet." });
      }
      const redeemRes = await fetch(`${doctorUrl}/rest/v1/rpc/redeem_walk_coins_to_wallet`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({ p_patient_id: String(user.id), p_coins: coins }),
      });
      if (!redeemRes.ok) {
        const detail = await redeemRes.text();
        console.error("redeem_walk_coins_to_wallet failed", detail.slice(0, 300));
        return reply(400, { error: "Insufficient Walk&Earn coins or invalid redemption amount." });
      }
      const redeemRows = await redeemRes.json();
      const redeem = Array.isArray(redeemRows) ? redeemRows[0] : redeemRows;
      const [walkPayload, walletPayload] = await Promise.all([
        fetchWalkPayload(doctorUrl, serviceRoleKey, String(user.id)),
        fetchWalletPayload(doctorUrl, serviceRoleKey, String(user.id)),
      ]);
      return reply(200, {
        ...walkPayload,
        wallet: walletPayload,
        credited_paise: Number(redeem?.credited_paise ?? coins * 10),
      });
    }

    if (action === "walk_withdraw") {
      const coins = Number(input.coins ?? 0);
      const channel = input.channel === "bank" ? "bank" : "upi";
      const destination = typeof input.destination === "string" ? input.destination.trim().slice(0, 120) : "";
      if (!Number.isInteger(coins) || coins < 200 || coins > 100000) {
        return reply(400, { error: "Minimum 200 coins (₹20) required for UPI or Bank withdrawal." });
      }
      if (destination.length < 4) {
        return reply(400, { error: "Enter a valid UPI ID or bank account reference." });
      }
      const withdrawRes = await fetch(`${doctorUrl}/rest/v1/rpc/request_walk_withdrawal`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_patient_id: String(user.id),
          p_coins: coins,
          p_channel: channel,
          p_destination: destination,
        }),
      });
      if (!withdrawRes.ok) {
        const detail = await withdrawRes.text();
        console.error("request_walk_withdrawal failed", detail.slice(0, 300));
        return reply(400, { error: "Could not submit withdrawal request. Check coin balance." });
      }
      return reply(200, await fetchWalkPayload(doctorUrl, serviceRoleKey, String(user.id)));
    }

    return reply(400, { error: "Unsupported wallet action." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Wallet operation failed.";
    console.error("patient-wallet failed", message);
    return reply(502, { error: message });
  }
});
