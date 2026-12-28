import test from "node:test";
import assert from "node:assert/strict";
import {reconcileDirectJobPayment,receiptReference} from "../lib/xeroJobPayment.mjs";
const JOB="10000000-0000-4000-8000-000000000001",SUB="20000000-0000-4000-8000-000000000001",
  INV="30000000-0000-4000-8000-000000000001",ORG="40000000-0000-4000-8000-000000000001",
  USER="50000000-0000-4000-8000-000000000001",PAY="60000000-0000-4000-8000-000000000001";
const baseJob={id:JOB,subscriber_id:SUB,job_number:"FIX-001",payment_type:"cash",xero_invoice_id:INV,paid_at:null};
function fixture(overrides={}){
  const state={claim:null,inv:{InvoiceID:INV,Reference:"FIX-001",Type:"ACCREC",Status:"AUTHORISED",CurrencyCode:"GBP",Total:160,AmountDue:160,AmountPaid:0,AmountCredited:0,Payments:[]},payment:null,posts:0,completed:0};
  const settle=payload=>{
    state.payment={PaymentID:PAY,Status:"AUTHORISED",Invoice:{InvoiceID:INV},Account:payload.Account,Amount:payload.Amount,Reference:payload.Reference};
    state.inv={...state.inv,Status:"PAID",AmountDue:0,AmountPaid:160,Payments:[{PaymentID:PAY}]};
  };
  const store={load:async()=>state.claim,claim:async c=>{if(state.claim)return false;state.claim={...c};return true;},
    complete:async(c,inv,p)=>{state.completed++;state.claim={...state.claim,xero_payment_id:p.PaymentID};return {id:JOB,paid_at:"fixture",xero_payment_id:p.PaymentID};}};
  const xero={getInvoice:async()=>({...state.inv}),getPayment:async()=>state.payment,createPayment:async(p,k)=>{
    state.posts++;assert.equal(k,"skiplogic-job-pay-"+JOB);assert.equal(p.Reference,receiptReference(JOB));settle(p);
  }};
  const args={job:{...baseJob},tenantId:ORG,method:"cash",amountInput:null,accountKey:"800",userId:USER,
    paidReference:"Till receipt",paymentDate:"2026-12-28",store,xero,...overrides};
  return {state,args,settle};
}
test("one full personal job receipt is posted and verified",async()=>{
 const {state,args}=fixture();const r=await reconcileDirectJobPayment(args);
 assert.equal(r.job.xero_payment_id,PAY);assert.equal(state.posts,1);assert.equal(state.completed,1);assert.equal(state.claim.amount_pence,16000);
 await reconcileDirectJobPayment(args);assert.equal(state.posts,1);
});
test("partial, excess and invalid-precision amounts never claim or mark a job paid",async()=>{
 for(const amount of [80,161,0,NaN,159.999]){
  const {state,args}=fixture({amountInput:amount});await assert.rejects(reconcileDirectJobPayment(args));assert.equal(state.posts,0);assert.equal(state.claim,null);assert.equal(state.completed,0);
 }
});
test("monthly account invoice cannot be settled as one job",async()=>{
 const {state,args}=fixture({job:{...baseJob,payment_type:"account"}});await assert.rejects(reconcileDirectJobPayment(args),/monthly/);assert.equal(state.posts,0);
});
test("wrong invoice reference, currency or previously settled invoice cannot post",async()=>{
 for(const patch of [{Reference:"OTHER"},{CurrencyCode:"EUR"},{AmountPaid:20,AmountDue:140},{Status:"PAID",AmountPaid:160,AmountDue:0}]){
  const {state,args}=fixture();state.inv={...state.inv,...patch};await assert.rejects(reconcileDirectJobPayment(args));assert.equal(state.posts,0);assert.equal(state.claim,null);
 }
});
test("lost provider response can be reconciled by reads without a second PUT",async()=>{
 const {state,args,settle}=fixture();
 args.xero.createPayment=async p=>{state.posts++;settle(p);throw Error("response lost")};
 await assert.rejects(reconcileDirectJobPayment(args),/response lost/);assert.equal(state.posts,1);assert.equal(state.completed,0);
 const result=await reconcileDirectJobPayment(args);assert.equal(result.payment.PaymentID,PAY);assert.equal(state.posts,1);assert.equal(state.completed,1);
});
test("unconfirmed receipt stays claimed and never retries provider write",async()=>{
 const {state,args}=fixture();args.xero.createPayment=async()=>{state.posts++;throw Error("timeout")};
 await assert.rejects(reconcileDirectJobPayment(args));await assert.rejects(reconcileDirectJobPayment(args),/will not post another/);
 assert.equal(state.posts,1);assert.equal(state.completed,0);
});
test("parallel claim loser must not post",async()=>{
 const {state,args}=fixture();args.store.claim=async c=>{state.claim=c;return false};
 await assert.rejects(reconcileDirectJobPayment(args),/will not post another/);assert.equal(state.posts,0);
});
test("actual receipt identity/account is verified, not just Xero PAID status",async()=>{
 const {state,args,settle}=fixture();args.xero.createPayment=async p=>{state.posts++;settle(p);state.payment.Account={Code:"WRONG"}};
 await assert.rejects(reconcileDirectJobPayment(args),/does not match/);assert.equal(state.posts,1);assert.equal(state.completed,0);
});
test("different Xero organisation or payment method cannot reuse a claim",async()=>{
 const {state,args}=fixture();args.xero.createPayment=async()=>{state.posts++;throw Error("timeout")};
 await assert.rejects(reconcileDirectJobPayment(args));
 await assert.rejects(reconcileDirectJobPayment({...args,tenantId:"40000000-0000-4000-8000-000000000002"}),/different details/);
 await assert.rejects(reconcileDirectJobPayment({...args,method:"card"}),/different details/);assert.equal(state.posts,1);
});
test("balance changes after claim block payment",async()=>{
 const {state,args}=fixture();const claim=args.store.claim;args.store.claim=async c=>{const ok=await claim(c);state.inv.AmountDue=140;state.inv.AmountPaid=20;return ok;};
 await assert.rejects(reconcileDirectJobPayment(args),/balance changed/);assert.equal(state.posts,0);
});
