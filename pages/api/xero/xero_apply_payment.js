// pages/api/xero/xero_apply_payment.js
//
// POST { job_id, paid_method, amount?, paid_reference? }
// Auth: Office user via Authorization: Bearer <supabase access token>
//
// Applies a Payment in Xero against the job's Xero invoice.
//
// IMPORTANT:
// - Xero Payments must post to a BANK-type account.
// - In some orgs, BANK accounts do not have a "Code" via /Accounts (Code may be null).
// - Therefore we support invoice_settings.* storing either:
//   - a chart account Code (legacy), OR
//   - a Xero AccountID (UUID) for a BANK account.
//
// paid_method:
// - "cash" uses invoice_settings.cash_bank_account_code
// - "card" uses invoice_settings.card_clearing_account_code
//
// Response:
// { ok:true, job, xero: { invoice_id, payment_id, amount_paid, amount_due_after, invoice_status }, account_used }
// or { ok:false, error, details? }

import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { reconcileDirectJobPayment, PaymentReviewError } from "../../../lib/xeroJobPayment.mjs";
import { getValidXeroClient } from "../../../lib/xeroOAuth";

const XERO_API_BASE = "https://api.xero.com/api.xro/2.0";

function asText(x) {
  return typeof x === "string" ? x.trim() : "";
}

function looksLikeUuid(x) {
  const v = asText(x);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

function ymdTodayUTC() {
  const dt = new Date();
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function xeroRequest({ accessToken, tenantId, path, method = "GET", body = null, key = null }) {
  const url = `${XERO_API_BASE}${path}`;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Xero-tenant-id": tenantId,
    Accept: "application/json",
  };
  if (body != null) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;

  const res = await fetch(url, {
    method,
    signal: AbortSignal.timeout(15000),
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok || !json || json.Status === "ERROR") {
    throw new PaymentReviewError("Xero did not confirm the accounting request (" + res.status + "). Review before retrying.");
  }

  return json;
}

async function getInvoiceById({ accessToken, tenantId, invoiceId }) {
  const res = await xeroRequest({ accessToken, tenantId, path: `/Invoices/${invoiceId}`, method: "GET" });
  const inv = Array.isArray(res?.Invoices) ? res.Invoices[0] : null;
  if (!inv?.InvoiceID) throw new Error("Could not load invoice from Xero");
  return inv;
}

async function loadPaymentAccountKey({ supabase, subscriberId, paidMethod }) {
  const { data, error } = await supabase
    .from("invoice_settings")
    .select("cash_bank_account_code, card_clearing_account_code")
    .eq("subscriber_id", subscriberId)
    .maybeSingle();

  if (error) throw new Error("Failed to load invoice_settings");

  const cashKey = asText(data?.cash_bank_account_code);
  const cardKey = asText(data?.card_clearing_account_code);

  if (paidMethod === "cash") {
    if (!cashKey) {
      throw new Error(
        'Missing invoice_settings.cash_bank_account_code. Set it to a Xero BANK AccountID (preferred) or an account Code.'
      );
    }
    return cashKey;
  }

  if (paidMethod === "card") {
    if (!cardKey) {
      throw new Error(
        'Missing invoice_settings.card_clearing_account_code. Set it to a Xero BANK AccountID (preferred) or an account Code for the card clearing account.'
      );
    }
    return cardKey;
  }

  throw new Error(`Unsupported paid_method "${paidMethod}"`);
}

const resultColumns="id,job_number,payment_type,xero_invoice_id,xero_invoice_number,xero_invoice_status,xero_payment_id,paid_at,paid_method,paid_reference";
export default async function handler(req,res) {
  if(req.method!=="POST")return res.status(405).json({ok:false,error:"Method Not Allowed"});
  try {
    const auth=await requireOfficeUser(req);
    if(!auth.ok)return res.status(auth.status||401).json({ok:false,error:auth.error});
    const subscriberId=auth.subscriber_id,userId=auth.user?.id;
    const body=req.body&&typeof req.body==="object"?req.body:{};
    const jobId=asText(body.job_id), method=asText(body.paid_method)||"cash";
    const amountInput=body.amount==null?null:Number(body.amount);
    if(!looksLikeUuid(jobId)||!userId)return res.status(400).json({ok:false,error:"A valid job and office user are required"});
    if(!["cash","card"].includes(method))return res.status(400).json({ok:false,error:"Select cash or card"});
    const db=getSupabaseAdmin();
    const {data:job,error:jobError}=await db.from("jobs")
      .select(resultColumns+",subscriber_id,job_status,cancelled_at").eq("id",jobId).eq("subscriber_id",subscriberId).maybeSingle();
    if(jobError||!job)return res.status(404).json({ok:false,error:"Job not found"});
    if(!job.xero_invoice_id)return res.status(400).json({ok:false,error:"Job has no linked Xero invoice"});
    if(!["cash","card"].includes(job.payment_type))return res.status(400).json({ok:false,error:"Use the account invoice workflow for monthly invoices"});
    const scope=()=>db.from("xero_job_payment_claims");
    const load=async()=>{
      const {data,error}=await scope().select("*").eq("subscriber_id",subscriberId).eq("job_id",job.id).maybeSingle();
      if(error)throw new PaymentReviewError("Cannot verify receipt history");
      return data;
    };
    const initial=await load();
    if(!initial&&(job.cancelled_at||["cancelled","canceled"].includes(job.job_status)))
      return res.status(409).json({ok:false,error:"Cancelled job requires accounting review"});
    if(!initial&&(job.paid_at||job.xero_payment_id))return res.status(409).json({ok:false,error:"Job already has a payment; verify Xero before recording another"});
    const accountKey=initial?.account_key||await loadPaymentAccountKey({supabase:db,subscriberId,paidMethod:method});
    const client=await getValidXeroClient(subscriberId);
    if(!client?.tenantId)return res.status(400).json({ok:false,error:"Connect and select a Xero organisation"});
    const accessToken=client.accessToken,tenantId=client.tenantId;
    const xero={
      getInvoice:invoiceId=>getInvoiceById({accessToken,tenantId,invoiceId:encodeURIComponent(invoiceId)}),
      async getPayment(id){const result=await xeroRequest({accessToken,tenantId,path:"/Payments/"+encodeURIComponent(id)});return result.Payments?.[0];},
      async createPayment(payment,key){return xeroRequest({accessToken,tenantId,path:"/Payments",method:"PUT",body:{Payments:[payment]},key});}
    };
    const store={
      load,
      async claim(candidate){
        const {error}=await scope().insert(candidate);
        if(error?.code==="23505")return false;
        if(error)throw new PaymentReviewError("Could not reserve an accounting receipt");
        return true;
      },
      async complete(claim,invoice,payment){
        const now=new Date().toISOString();
        const {data:receipt,error:receiptError}=await scope().update({xero_payment_id:payment.PaymentID,completed_at:now})
          .eq("subscriber_id",subscriberId).eq("job_id",job.id).eq("xero_tenant_id",tenantId)
          .eq("xero_invoice_id",claim.xero_invoice_id)
          .or("xero_payment_id.is.null,xero_payment_id.eq."+payment.PaymentID).select("job_id").maybeSingle();
        if(receiptError||!receipt)throw new PaymentReviewError("Verified Xero receipt could not be saved; retry to reconcile only");
        const patch={xero_invoice_status:invoice.Status,xero_payment_id:payment.PaymentID,paid_at:now,
          paid_by_user_id:claim.recorded_by,paid_method:claim.payment_method,paid_reference:claim.recorded_reference};
        const {data,error}=await db.from("jobs").update(patch).eq("id",job.id).eq("subscriber_id",subscriberId)
          .eq("xero_invoice_id",claim.xero_invoice_id).is("paid_at",null)
          .or("xero_payment_id.is.null,xero_payment_id.eq."+payment.PaymentID).select(resultColumns).maybeSingle();
        if(!error&&data)return data;
        const {data:latest,error:latestError}=await db.from("jobs").select(resultColumns)
          .eq("id",job.id).eq("subscriber_id",subscriberId).maybeSingle();
        if(!latestError&&latest?.paid_at&&latest.xero_payment_id===payment.PaymentID&&latest.xero_invoice_id===claim.xero_invoice_id)return latest;
        throw new PaymentReviewError("Verified receipt exists in Xero, but the job has changed. Review before editing its payment status.");
      }
    };
    const out=await reconcileDirectJobPayment({job,tenantId,method,amountInput,accountKey,userId,
      paidReference:asText(body.paid_reference).slice(0,200),paymentDate:ymdTodayUTC(),store,xero});
    return res.json({ok:true,job:out.job,xero:{invoice_id:out.invoice.InvoiceID,payment_id:out.payment.PaymentID,
      amount_paid:out.claim.amount_pence/100,amount_due_after:0,invoice_status:out.invoice.Status},
      account_used:looksLikeUuid(out.claim.account_key)?{type:"AccountID",value:out.claim.account_key}:{type:"Code",value:out.claim.account_key}});
  }catch(e){
    if(e instanceof PaymentReviewError)return res.status(e.status).json({ok:false,error:e.message});
    return res.status(409).json({ok:false,error:"Could not confirm the accounting receipt. Verify Xero before trying again; no automatic duplicate posting will be made."});
  }
}
