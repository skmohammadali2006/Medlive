import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-medlive-admin-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
type Consultation = {
  id: string;
  doctor_id: string | null;
  status: string;
  payment_status: string;
  offer_expires_at: string | null;
};
function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}
function adminHeaders(key: string) {
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}
function sleep(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function readConsultation(base: string,key: string,id: string) {
  const url = new URL(`${base}/rest/v1/consultation_requests`);
  url.searchParams.set("select","id,doctor_id,status,payment_status,offer_expires_at");
  url.searchParams.set("id",`eq.${id}`);
  url.searchParams.set("limit","1");
  const res = await fetch(url,{headers:adminHeaders(key)});
  if(!res.ok) throw new Error("Consultation state could not be loaded.");
  const rows = await res.json() as Consultation[];
  return rows[0] ?? null;
}
async function dispatch(base: string,key: string,id: string) {
  try {
    for(let attempt=0;attempt<20;attempt++) {
      const offered = await fetch(`${base}/rest/v1/rpc/offer_next_doctor`,{
        method:"POST",headers:adminHeaders(key),
        body:JSON.stringify({p_request_id:id,p_offer_seconds:10}),
      });
      if(!offered.ok) throw new Error("Next doctor offer failed.");
      const data=await offered.json();
      const offer=Array.isArray(data)?data[0]:data;
      if(!offer?.assigned_doctor_id) return;
      const assigned=String(offer.assigned_doctor_id);
      const expires=Date.parse(String(offer.offer_expires_at??""));
      const deadline=Number.isFinite(expires)?expires:Date.now()+10_000;
      while(Date.now()<deadline+200) {
        const current=await readConsultation(base,key,id);
        if(!current || ["accepted","in_progress","completed","cancelled","expired"].includes(current.status)) return;
        if(current.doctor_id!==assigned || current.status==="declined") break;
        await sleep(Math.min(1000,Math.max(150,deadline-Date.now())));
      }
    }
  } catch(error) {
    console.error("UPI approved but dispatch paused",error instanceof Error?error.message:error);
  }
}
Deno.serve(async (req: Request) => {
  if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
  if(req.method!=="POST") return reply(405,{error:"Method not allowed."});
  const expected=Deno.env.get("MEDLIVE_PAYMENT_ADMIN_TOKEN");
  const supplied=req.headers.get("x-medlive-admin-token")??"";
  if (!expected || supplied !== expected) {
    return reply(401, { error: "Admin verification access denied." });
  }
  const base=Deno.env.get("SUPABASE_URL");
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!base||!serviceKey) return reply(503,{error:"Doctor payment service is not configured."});
  let input:Record<string,unknown>;
  try{input=await req.json();}catch{return reply(400,{error:"Invalid request body."});}
  const action = typeof input.action === "string" ? input.action : "review";
  if (action === "list_pending") {
    const paymentsUrl = new URL(`${base}/rest/v1/consultation_payments`);
    paymentsUrl.searchParams.set("select", "id,consultation_id,upi_utr,upi_transaction_reference,amount_paise,currency,status,submitted_at,created_at");
    paymentsUrl.searchParams.set("provider", "eq.upi_manual");
    paymentsUrl.searchParams.set("status", "eq.pending_verification");
    paymentsUrl.searchParams.set("order", "submitted_at.asc");
    paymentsUrl.searchParams.set("limit", "100");
    const paymentsResponse = await fetch(paymentsUrl, { headers: adminHeaders(serviceKey) });
    if (!paymentsResponse.ok) {
      console.error("pending UPI payment queue failed", (await paymentsResponse.text()).slice(0, 300));
      return reply(502, { error: "Pending UPI payments could not be loaded." });
    }
    const payments = await paymentsResponse.json() as Array<Record<string, unknown>>;
    const consultationIds = [...new Set(payments.map((p) => String(p.consultation_id ?? "")).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
    let consultations: Array<Record<string, unknown>> = [];
    if (consultationIds.length) {
      const consultationUrl = new URL(`${base}/rest/v1/consultation_requests`);
      consultationUrl.searchParams.set("select", "id,patient_display_name,request_type,specialty,status,payment_status,created_at");
      consultationUrl.searchParams.set("id", `in.(${consultationIds.join(",")})`);
      const consultationResponse = await fetch(consultationUrl, { headers: adminHeaders(serviceKey) });
      if (!consultationResponse.ok) {
        console.error("pending UPI consultation details failed", (await consultationResponse.text()).slice(0, 300));
        return reply(502, { error: "UPI payment consultation details could not be loaded." });
      }
      consultations = await consultationResponse.json();
    }
    const details = new Map<string, Record<string, unknown>>(
      consultations.map((c) => [String(c.id), c] as const),
    );
    return reply(200, {
      count: payments.length,
      payments: payments.map((payment) => ({
        ...payment,
        consultation: details.get(String(payment.consultation_id)) ?? null,
      })),
    });
  }
  if (action !== "review") return reply(400, { error: "Choose list_pending or review." });

  const paymentId=typeof input.payment_id==="string"?input.payment_id:"";
  const decision=typeof input.decision==="string"?input.decision:"";
  const note=typeof input.note==="string"?input.note.slice(0,1000):null;
  if(!/^[0-9a-f-]{36}$/i.test(paymentId)||!["approved","rejected"].includes(decision)) {
    return reply(400,{error:"A valid payment ID and approved/rejected decision are required."});
  }
  const result=await fetch(`${base}/rest/v1/rpc/admin_review_upi_payment`,{
    method:"POST",headers:adminHeaders(serviceKey),
    body:JSON.stringify({p_payment_id:paymentId,p_decision:decision,p_note:note,p_reviewer:"admin_api"}),
  });
  if(!result.ok){
    const detail=await result.text();
    console.error("admin_review_upi_payment failed",detail.slice(0,400));
    return reply(409,{error:"Payment could not be reviewed. It may already have been processed."});
  }
  const raw=await result.json();
  const row=Array.isArray(raw)?raw[0]:raw;
  const shouldDispatch=decision==="approved" && row?.consultation_id && row?.request_status==="pending";
  if(shouldDispatch) {
    EdgeRuntime.waitUntil(dispatch(base,serviceKey,String(row.consultation_id)));
  }
  return reply(200,{
    payment_id:row?.payment_id,
    consultation_id:row?.consultation_id,
    payment_status:row?.payment_status,
    request_status:row?.request_status,
    dispatch_started:Boolean(shouldDispatch),
  });
});
