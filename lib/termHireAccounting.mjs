// Pure orchestration: no credentials or networking here. The caller supplies tenant-scoped
// Xero and durable database adapters. A lost POST response is reconciled with GET only.
const same=(a,b)=>String(a??"").toLowerCase()===String(b??"").toLowerCase();
const pence=n=>Number.isFinite(Number(n))&&n!==null&&n!==""?Math.round(Number(n)*100):NaN;
export const recoveryReference=id=>"SL-EXT-"+id;
export function eligibleAccounting(e){
 return !!e?.id&&e.status==="paid"&&!!e.recovery_cycle&&e.recovery_live===true&&!e.recovery_review&&String(e.stripe_session_id||"").startsWith("cs_live_")&&Number.isSafeInteger(e.recovery_expected_pence)&&e.recovery_expected_pence>0&&pence(e.amount)===e.recovery_expected_pence&&!!e.paid_at;
}
function checkInvoice(inv,ref,contact,amount,sales,tax){
 if(!inv?.InvoiceID||inv.Reference!==ref||inv.Type!=="ACCREC"||!["AUTHORISED","PAID"].includes(inv.Status)||!same(inv.Contact?.ContactID,contact)||inv.CurrencyCode!=="GBP"||pence(inv.Total)!==amount||inv.LineAmountTypes!=="Inclusive"||!Array.isArray(inv.LineItems)||inv.LineItems.length!==1||!same(inv.LineItems[0].AccountCode,sales)||inv.LineItems[0].TaxType!==tax)
  throw Error("Invoice identity, value, contact, tax or account does not match; manual review required");
 return inv;
}
function paymentMatches(p,ref,invoiceId,amount,account){
 return !!p?.PaymentID&&p.Reference===ref&&same(p.Invoice?.InvoiceID,invoiceId)&&pence(p.Amount)===amount&&(same(p.Account?.Code,account)||same(p.Account?.AccountID,account))&&p.Status==="AUTHORISED";
}
export async function reconcileRecoveryAccounting({extension,context,store,xero}){
 if(!eligibleAccounting(extension))throw Error("Not an applied live recovery payment");
 const {tenantId,contactId,salesAccountCode,taxType,paymentAccountKey}=context;
 if(!tenantId||!contactId||!salesAccountCode||!taxType||!paymentAccountKey)throw Error("Xero settings or contact not verified");
 const e=await store.bind(extension,context);
 // A previous request may have started against another organisation, tax rate or account.
 if(e.recovery_xero_tenant_id!==tenantId||!same(e.recovery_xero_contact_id,contactId)||e.recovery_xero_sales_code!==salesAccountCode||e.recovery_xero_tax_type!==taxType||e.recovery_xero_account_key!==paymentAccountKey)throw Error("Xero organisation or accounting settings changed; manual review required");
 const ref=recoveryReference(e.id),amount=e.recovery_expected_pence,paidDate=e.paid_at.slice(0,10);
 let invoice;
 if(e.xero_invoice_id){
   invoice=checkInvoice(await xero.getInvoice(e.xero_invoice_id),ref,contactId,amount,salesAccountCode,taxType);
 }else{
   const matches=await xero.findInvoices(ref);
   if(!Array.isArray(matches)||matches.length>1)throw Error("Ambiguous Xero invoice reference; manual review required");
   if(matches.length===1)invoice=checkInvoice(await xero.getInvoice(matches[0].InvoiceID),ref,contactId,amount,salesAccountCode,taxType);
   else{
     if(!await store.claimInvoice(e))throw Error("Invoice creation already attempted; verify Xero before any further action");
     const created=await xero.createInvoice({Type:"ACCREC",Status:"AUTHORISED",Contact:{ContactID:contactId},Date:paidDate,DueDate:paidDate,CurrencyCode:"GBP",Reference:ref,LineAmountTypes:"Inclusive",LineItems:[{Description:"Skip hire extension — "+e.weeks+" week(s), job "+e.job_number,Quantity:1,UnitAmount:amount/100,AccountCode:salesAccountCode,TaxType:taxType}]}, "skiplogic-inv-"+e.id);
     if(!created?.InvoiceID)throw Error("Xero did not confirm invoice; manual reconciliation required");
     invoice=checkInvoice(await xero.getInvoice(created.InvoiceID),ref,contactId,amount,salesAccountCode,taxType);
   }
   await store.linkInvoice(e,invoice);
 }
 // Never infer payment from a successful POST or from a zero invoice balance alone.
 async function verifyPayment(inv){
   const entries=inv.Payments||[];
   if(!Array.isArray(entries)||entries.length!==1||!entries[0].PaymentID||pence(inv.AmountDue)!==0||pence(inv.AmountPaid)!==amount||pence(inv.AmountCredited)!==0||inv.Status!=="PAID")throw Error("Invoice has unexpected settlement; verify Xero manually");
   const payment=await xero.getPayment(entries[0].PaymentID);
   if(!paymentMatches(payment,ref,inv.InvoiceID,amount,paymentAccountKey))throw Error("Payment reference, amount or clearing account does not match");
   await store.complete(e,inv,payment);
   return {invoiceId:inv.InvoiceID,invoiceNumber:inv.InvoiceNumber||null,paymentId:payment.PaymentID};
 }
 if(invoice.Status==="PAID"||pence(invoice.AmountPaid)>0||invoice.Payments?.length||pence(invoice.AmountCredited)>0)return verifyPayment(invoice);
 if(pence(invoice.AmountPaid)!==0||pence(invoice.AmountCredited)!==0||pence(invoice.AmountDue)!==amount||invoice.Status!=="AUTHORISED")throw Error("Unexpected invoice balance; manual review required");
 if(!await store.claimPayment(e))throw Error("Accounting payment already attempted; verify Xero before any further action");
 await xero.createPayment({Invoice:{InvoiceID:invoice.InvoiceID},Account:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentAccountKey)?{AccountID:paymentAccountKey}:{Code:paymentAccountKey},Date:paidDate,Amount:amount/100,Reference:ref}, "skiplogic-pay-"+e.id);
 return verifyPayment(checkInvoice(await xero.getInvoice(invoice.InvoiceID),ref,contactId,amount,salesAccountCode,taxType));
}
