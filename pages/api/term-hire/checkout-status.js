import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";

function asMoneyString(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(n);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control","no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const sessionId = String(req.query?.session_id || "").trim();
    const jobId=String(req.query?.job_id||"").trim();
    if (!/^cs_(live|test)_[A-Za-z0-9_]+$/.test(sessionId)||!jobId) {
      return res.status(400).json({ ok: false, error: "Missing session_id" });
    }

    const supabase = getSupabaseAdmin();

    const { data: ext, error: extErr } = await supabase
      .from("term_hire_extensions")
      .select("job_id, subscriber_id, amount, new_hire_end_date, status, recovery_review")
      .eq("stripe_session_id", sessionId)
      .eq("job_id",jobId)
      .maybeSingle();

    if (extErr) throw extErr;
    if(!ext)return res.status(404).json({ok:false,error:"Payment not found; contact the office"});

    let jobNumber = "";
    if (ext?.job_id) {
      const { data: job, error: jobErr } = await supabase
        .from("jobs")
        .select("job_number")
        .eq("id", ext.job_id)
        .eq("subscriber_id",ext.subscriber_id)
        .maybeSingle();

      if (jobErr) throw jobErr;
      jobNumber = job?.job_number || "";
    }

    return res.status(200).json({
      ok: true,
      status: ext?.recovery_review ? "review" : ext?.status || "pending",
      job_number: jobNumber,
      new_hire_end_date: ext.status==="paid"&&!ext.recovery_review?ext.new_hire_end_date||"":"",
      amount_paid: ext.status==="paid"&&ext.amount!=null?asMoneyString(ext.amount):"",
    });
  } catch (err) {
    console.error("checkout-status error", err);
    return res.status(500).json({
      ok: false,
      error: "Failed to load checkout status",
    });
  }
}
