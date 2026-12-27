import { sendJobEmail } from "./jobEmails";

function asText(v) {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

function chooseTemplateKey(body) {
  const explicit = asText(body.template_key);
  if (
    explicit === "booking_confirmed" ||
    explicit === "swap_confirmed" ||
    explicit === "custom_skip_confirmed"
  ) {
    return explicit;
  }

  const jobType = asText(body.job_type).toLowerCase();

  if (jobType === "swap") return "swap_confirmed";
  if (jobType === "custom" || jobType === "custom_skip" || jobType === "custom-skip") {
    return "custom_skip_confirmed";
  }

  return "booking_confirmed";
}

async function resolveJob({ supabase, body, subscriberId }) {
  const jobId =
    asText(body.job_id) ||
    asText(body.jobId) ||
    asText(body.id) ||
    asText(body.booking_id) ||
    "";

  const jobNumber = asText(body.job_number) || asText(body.booking_number);

  let query = supabase
    .from("jobs")
    .select("id, subscriber_id, job_number, customer_id")
    .eq("subscriber_id", subscriberId)
    .limit(1);

  if (jobId) {
    query = query.eq("id", jobId);
  } else if (jobNumber) {
    query = query.eq("job_number", jobNumber);
  } else {
    return null;
  }

  const { data, error } = await query.maybeSingle();

  if (error) throw error;
  return data || null;
}

async function hasRecentSentBookingEmail({ supabase, subscriberId, jobId, templateKey }) {
  const { data, error } = await supabase
    .from("email_outbox")
    .select("id, created_at, status")
    .eq("subscriber_id", subscriberId)
    .eq("job_id", jobId)
    .eq("template_key", templateKey)
    .eq("status", "sent")
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) throw error;

  return Array.isArray(data) && data.length > 0;
}

export async function dispatchBookingEmail({supabase,subscriberId,body}) {
  if(!subscriberId) throw new Error("Company workspace required");
  const job=await resolveJob({supabase,body,subscriberId});
  if(!job) return {ok:false,notFound:true,error:"Booking not found"};
  const templateKey=chooseTemplateKey(body);
  if(await hasRecentSentBookingEmail({supabase,subscriberId,jobId:job.id,templateKey}))
    return {ok:true,skipped:true,reason:"Booking email already sent",job_id:job.id,template_key:templateKey};
  const result=await sendJobEmail({subscriberId,jobId:job.id,templateKey});
  return {job_id:job.id,template_key:templateKey,...result};
}
