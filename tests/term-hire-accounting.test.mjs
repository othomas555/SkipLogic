import test from "node:test";
import assert from "node:assert/strict";
import {reconcileRecoveryAccounting,eligibleAccounting,recoveryReference} from "../lib/termHireAccounting.mjs";
const context={tenantId:"xero-tenant-fixture",contactId:"xero-contact-fixture",salesAccountCode:"200",taxType:"OUTPUT2",paymentAccountKey:"800"};
function fixture(options={}){
 const e={id:"00000000-0000-0000-0000-000000000099",job_number:"FIXTURE-01",status:"paid",recovery_cycle:"2027-01-01",recovery_live:true,recovery_review:false,stripe_session_id:"cs_live_fixture",recovery_expected_pence:1000,amount:10,paid_at:"2027-01-03T12:00:00Z",weeks:1};
 const ref=recoveryReference(e.id);
 let invoice=null,payment=null,creates=0,pays=0,invoiceClaim=false,paymentClaim=false,completed=false;
 const store={
  async bind(e,c){if(!e.recovery_xero_tenant_id)Object.assign(e,{recovery_xero_tenant_id:c.tenantId,recovery_xero_contact_id:c.contactId,recovery_xero_sales_code:c.salesAccountCode,recovery_xero_tax_type:c.taxType,recovery_xero_account_key:c.paymentAccountKey});return e},
  async claimInvoice(){if(invoiceClaim)return false;invoiceClaim=true;return true},
  async claimPayment(){if(paymentClaim)return false;paymentClaim=true;return true},
  async linkInvoice(e,inv){e.xero_invoice_id=inv.InvoiceID},
  async complete(e,inv,p){completed=true;e.xero_invoice_id=inv.InvoiceID;e.recovery_xero_payment_id=p.PaymentID}
 };
 const xero={
  async findInvoices(r){assert.equal(r,ref);return invoice?[invoice]:[]},
  async getInvoice(id){assert.equal(id,invoice?.InvoiceID);return invoice},
  async createInvoice(payload,key){
   creates++;assert.equal(key,"skiplogic-inv-"+e.id);assert.equal(payload.Reference,ref);assert.equal(payload.LineItems[0].UnitAmount,10);assert.equal(payload.Date,"2027-01-03");
   if(options.invoiceNoWrite)throw Error("timeout before response");
   invoice={...payload,InvoiceID:"invoice-fixture",InvoiceNumber:"INV-FIXTURE",Total:10,AmountDue:10,AmountPaid:0,AmountCredited:0,Payments:[]};
   if(options.invoiceLost)throw Error("response lost after invoice created");
   return invoice;
  },
  async createPayment(payload,key){
   pays++;assert.equal(key,"skiplogic-pay-"+e.id);assert.equal(payload.Reference,ref);assert.equal(payload.Amount,10);assert.equal(payload.Account.Code,"800");
   if(options.paymentNoWrite)throw Error("timeout before response");
   payment={...payload,PaymentID:"payment-fixture",Status:"AUTHORISED"};invoice={...invoice,Status:"PAID",AmountDue:0,AmountPaid:10,Payments:[{PaymentID:payment.PaymentID}]};
   if(options.paymentLost)throw Error("response lost after payment created");
   return payment;
  },
  async getPayment(id){assert.equal(id,payment.PaymentID);return payment}
 };
 return {e,store,xero,run:(ctx=context)=>reconcileRecoveryAccounting({extension:e,context:ctx,store,xero}),counts:()=>({creates,pays,completed}),alterInvoice:p=>{invoice={...invoice,...p}},alterPayment:p=>{payment={...payment,...p}}};
}
test("paid extension invoice and clearing payment are independently verified and linked; retry creates neither again",async()=>{
 const a=fixture();assert.equal((await a.run()).paymentId,"payment-fixture");await a.run();assert.deepEqual(a.counts(),{creates:1,pays:1,completed:true});
});
test("lost invoice response recovers by reference without second invoice POST",async()=>{
 const a=fixture({invoiceLost:true});await assert.rejects(a.run(),/response lost/);assert.equal((await a.run()).paymentId,"payment-fixture");assert.deepEqual(a.counts(),{creates:1,pays:1,completed:true});
});
test("lost payment response recovers verified payment without posting twice",async()=>{
 const a=fixture({paymentLost:true});await assert.rejects(a.run(),/response lost/);await a.run();assert.deepEqual(a.counts(),{creates:1,pays:1,completed:true});
});
test("uncertain invoice or payment with no matching external object never posts again",async()=>{
 const a=fixture({invoiceNoWrite:true});await assert.rejects(a.run());await assert.rejects(a.run(),/already attempted/);assert.equal(a.counts().creates,1);
 const b=fixture({paymentNoWrite:true});await assert.rejects(b.run());await assert.rejects(b.run(),/already attempted/);assert.equal(b.counts().pays,1);
});
test("Xero account, contact, tax, amount, currency or clearing payment mismatch cannot silently complete",async()=>{
 for(const patch of [{Total:20},{CurrencyCode:"USD"},{Contact:{ContactID:"someone-else"}},{LineItems:[{AccountCode:"999"}]},{Reference:"other"}]){
  const a=fixture({invoiceLost:true});await assert.rejects(a.run());a.alterInvoice(patch);await assert.rejects(a.run(),/does not match/);assert.equal(a.counts().pays,0);
 }
 const b=fixture({paymentLost:true});await assert.rejects(b.run());b.alterPayment({Account:{Code:"999"}});await assert.rejects(b.run(),/does not match/);assert.equal(b.counts().completed,false);
});
test("test/review/unverified records and switched Xero organisation cannot be reconciled",async()=>{
 const a=fixture();
 for(const patch of [{recovery_live:false},{recovery_review:true},{stripe_session_id:"cs_test_fixture"},{recovery_expected_pence:2000},{status:"pending"}])assert.equal(eligibleAccounting({...a.e,...patch}),false);
 await a.run();await assert.rejects(a.run({...context,tenantId:"different"}),/changed/);
});
