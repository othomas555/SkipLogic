// Direct job receipts only. No network or credentials in orchestration.
// Never infer settlement from an HTTP success or issue a second Xero PUT.
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();
const pence=n=>n!==null&&n!==""&&Number.isFinite(Number(n))?Math.round(Number(n)*100):NaN;
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export class PaymentReviewError extends Error {
  constructor(message,status=409){super(message);this.status=status;}
}
const review=message=>{throw new PaymentReviewError(message);};
export const receiptReference=jobId=>"SL-JOB-PAY-"+jobId;
function checkInvoice(invoice,job) {
  if(!uuid(invoice?.InvoiceID)||!same(invoice.InvoiceID,job.xero_invoice_id)||
    !job.job_number||invoice.Reference!==job.job_number||invoice.Type!=="ACCREC"||
    invoice.CurrencyCode!=="GBP"||!["AUTHORISED","PAID"].includes(invoice.Status)||
    !Number.isSafeInteger(pence(invoice.Total))||pence(invoice.Total)<=0)
    review("The Xero invoice identity, currency or status requires review.");
  return invoice;
}
function checkClaim(c,job,tenant,method,input) {
  if(!c||c.subscriber_id!==job.subscriber_id||c.job_id!==job.id||
    !same(c.xero_tenant_id,tenant)||!same(c.xero_invoice_id,job.xero_invoice_id)||
    c.payment_method!==method||!Number.isSafeInteger(c.amount_pence)||c.amount_pence<=0||
    (input!=null&&pence(input)!==c.amount_pence))
    review("An accounting receipt is already associated with different details. Verify it before continuing.");
  return c;
}
function unpaid(invoice) {
  return invoice.Status==="AUTHORISED"&&pence(invoice.AmountPaid)===0&&pence(invoice.AmountCredited)===0&&
    pence(invoice.AmountDue)===pence(invoice.Total)&&Array.isArray(invoice.Payments??[])&&(invoice.Payments??[]).length===0;
}
export async function reconcileDirectJobPayment({job,tenantId,method,amountInput,accountKey,userId,paidReference,paymentDate,store,xero}) {
  if(!["cash","card"].includes(method)||!["cash","card"].includes(job?.payment_type))
    throw new PaymentReviewError("Only individual cash/card job invoices can be settled here. Use the account invoice workflow for monthly invoices.",400);
  if(!uuid(job.id)||!uuid(job.xero_invoice_id)||!uuid(tenantId)||!uuid(userId))
    throw new PaymentReviewError("Missing verified job, invoice, organisation or office user.",400);
  if(amountInput!=null&&(!Number.isFinite(amountInput)||amountInput<=0||Math.abs(amountInput*100-pence(amountInput))>1e-6))
    throw new PaymentReviewError("Enter a positive amount in pounds and pence.",400);
  let claim=await store.load();
  let invoice=checkInvoice(await xero.getInvoice(job.xero_invoice_id),job);
  if(!claim) {
    // An existing payment or credit may have been entered manually in Xero.
    // Do not assume it is today's receipt or post the remainder.
    if(job.paid_at||job.xero_payment_id||!unpaid(invoice))
      review("This job or invoice already has settlement activity. Verify it in Xero; no new receipt was posted.");
    const amount=pence(invoice.Total);
    if(amountInput!=null&&pence(amountInput)!==amount)
      throw new PaymentReviewError("Partial receipts are not supported by the job-paid flag. Record and reconcile partial receipts in Xero.",400);
    if(!accountKey||!paymentDate)throw new PaymentReviewError("Set the payment clearing/bank account before recording a receipt.",400);
    const candidate={subscriber_id:job.subscriber_id,job_id:job.id,xero_tenant_id:tenantId,
      xero_invoice_id:job.xero_invoice_id,amount_pence:amount,payment_method:method,account_key:accountKey,
      recorded_by:userId,recorded_reference:paidReference||null,payment_date:paymentDate};
    const fresh=await store.claim(candidate);
    claim=checkClaim(fresh?candidate:await store.load(),job,tenantId,method,amountInput);
    if(fresh) {
      // A durable claim precedes all provider writes. Recheck current invoice
      // balance so a manual settlement between reads cannot be overwritten.
      invoice=checkInvoice(await xero.getInvoice(job.xero_invoice_id),job);
      if(!unpaid(invoice)||pence(invoice.Total)!==claim.amount_pence)
        review("Invoice balance changed after reserving the receipt. Review Xero.");
      await xero.createPayment({Invoice:{InvoiceID:claim.xero_invoice_id},
        Account:uuid(claim.account_key)?{AccountID:claim.account_key}:{Code:claim.account_key},
        Date:claim.payment_date,Amount:claim.amount_pence/100,Reference:receiptReference(job.id)},
        "skiplogic-job-pay-"+job.id);
    }
    invoice=checkInvoice(await xero.getInvoice(job.xero_invoice_id),job);
  } else {
    claim=checkClaim(claim,job,tenantId,method,amountInput);
  }
  const payments=invoice.Payments;
  if(invoice.Status!=="PAID"||pence(invoice.Total)!==claim.amount_pence||
    pence(invoice.AmountPaid)!==claim.amount_pence||pence(invoice.AmountDue)!==0||
    pence(invoice.AmountCredited)!==0||!Array.isArray(payments)||payments.length!==1||!uuid(payments[0].PaymentID))
    review("Receipt is pending or settlement differs. Check Xero; SkipLogic will not post another receipt.");
  const payment=await xero.getPayment(payments[0].PaymentID);
  if(!uuid(payment?.PaymentID)||!same(payment.PaymentID,payments[0].PaymentID)||
    !same(payment.Invoice?.InvoiceID,invoice.InvoiceID)||payment.Reference!==receiptReference(job.id)||
    pence(payment.Amount)!==claim.amount_pence||payment.Status!=="AUTHORISED"||
    !(same(payment.Account?.AccountID,claim.account_key)||same(payment.Account?.Code,claim.account_key))||
    (claim.xero_payment_id&&!same(claim.xero_payment_id,payment.PaymentID)))
    review("Xero receipt identity, amount or account does not match. Reconcile manually.");
  const updatedJob=await store.complete(claim,invoice,payment);
  return {job:updatedJob,invoice,payment,claim};
}
