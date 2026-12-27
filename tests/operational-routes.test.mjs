import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {connectReady} from "../lib/stripeConnectAccess.mjs";
import {subscriptionAllowsOperations} from "../lib/subscriptionEntitlement.mjs";

const root = new URL("../", import.meta.url);
const owner = {ok:true,subscriber_id:"company-a",profile:{role:"owner"},user:{id:"owner-a"}};
const denied={ok:false,status:402,error:"Subscription required"};
const noDb=()=>({from(){throw new Error("Unexpected database mutation or query")}});
function response() {return {code:null,body:null,status(n){this.code=n;return this},json(v){this.body=v;return this},setHeader(){}}}
async function loadRoute(path,mocks) {
  const ctx=vm.createContext({console,process:{env:{}},Date});
  const mod=new vm.SourceTextModule(await readFile(new URL(path,root),"utf8"),{context:ctx,identifier:path});
  await mod.link(async spec=>{
    const entries=Object.entries(mocks).find(([key])=>spec===key||spec.endsWith(key))?.[1];
    if(!entries) throw new Error("Unexpected import: "+spec);
    return new vm.SyntheticModule(Object.keys(entries),function(){for(const [key,value] of Object.entries(entries))this.setExport(key,value)},{context:ctx});
  });
  await mod.evaluate();
  return mod.namespace;
}
function authMock(auth) {
  return {"lib/requireOfficeUser":{requireOfficeUser:async(_req,res)=>{
    if(!auth.ok && res?.status)res.status(auth.status).json({ok:false,error:auth.error});
    return auth;
  }}};
}
const invoiceMock={"../xero/xero_create_invoice":{createInvoiceForJob:()=>{throw Error("Unexpected invoice")}}};
const stubAdmin={"lib/supabaseAdmin":{getSupabaseAdmin:noDb}};
test("swap endpoint rejects unsubscribed or cross-tenant requests before querying jobs",async()=>{
  for(const auth of [denied,owner]){
    const h=(await loadRoute("pages/api/jobs/book-swap.js",{...authMock(auth),...stubAdmin,...invoiceMock,crypto:{default:{}}})).default;
    const res=response();await h({method:"POST",body:{subscriber_id:"company-b"}},res);
    assert.equal(res.code,auth.ok?403:402);
  }
});
test("move-incomplete terminates denied authorization and rejects a different tenant ID",async()=>{
  for(const auth of [denied,owner]){
    const h=(await loadRoute("pages/api/jobs/move-incomplete.js",{...authMock(auth),...stubAdmin})).default;
    const res=response();await h({method:"POST",body:{subscriber_id:"company-b"}},res);
    assert.equal(res.code,auth.ok?403:402);
  }
});
test("driver-password endpoint rejects unpaid users, ordinary office users and cross-tenant requests",async()=>{
  for(const [auth,status] of [[denied,402],[{...owner,profile:{role:"office"}},403],[owner,403]]){
    const h=(await loadRoute("pages/api/admin/drivers/set-password.js",{...authMock(auth),...stubAdmin})).default;
    const res=response();await h({method:"POST",body:{subscriber_id:"company-b",driver_id:"driver",password:"fixture-only"}},res);
    assert.equal(res.code,status);
  }
});
test("booking email endpoint always dispatches with verified company, never client company",async()=>{
  let call;
  const dispatch={"lib/bookingEmailDispatch":{dispatchBookingEmail:async args=>{call=args;return {ok:true}}}};
  for(const auth of [denied,owner]){
    call=undefined;
    const h=(await loadRoute("pages/api/send_booking_email.js",{...authMock(auth),...stubAdmin,...dispatch})).default;
    const res=response();await h({method:"POST",body:{subscriber_id:"company-b",job_id:"job-1"}},res);
    assert.equal(res.code,auth.ok?200:402);
    if(auth.ok)assert.equal(call.subscriberId,"company-a");else assert.equal(call,undefined);
  }
});
test("public checkout for canceled company stops before constructing Stripe",async()=>{
  const db={from(table){assert.equal(table,"subscribers");return {
    select(cols){assert.ok(cols.includes("subscription_status"));return this},ilike(){return this},
    async single(){return {data:{id:"company-a",public_booking_enabled:true,subscription_status:"canceled",stripe_connect_account_id:"acct_fixture"}}}
  }}};
  const h=(await loadRoute("pages/api/public/create-checkout-session.js",{
    "lib/subscriptionEntitlement.mjs":{subscriptionAllowsOperations},
    "lib/stripeConnectAccess.mjs":{connectReady},
    stripe:{default:class{constructor(){throw Error("Unexpected Stripe call")}}},
    "lib/supabaseAdmin":{getSupabaseAdmin:()=>db},
    "lib/getSkipPricesForPostcode":{getSkipPricesForPostcodeAdmin:()=>{throw Error("Unexpected quote")}},
    "lib/publicBookingCalendar":{earliestDelivery(){},ukHolidays(){},londonNow(){},isValidDeliveryDate(){}}
  })).default;
  const res=response();await h({method:"POST",body:{slug:"fixture",postcode:"CF1",scheduled_date:"2027-01-01",skip_type_id:"skip"}},res);
  assert.equal(res.code,404);
});
test("billing recovery endpoint opts into recovery without trusting the request body",async()=>{
  let access;
  const h=(await loadRoute("pages/api/stripe/create-checkout-session.js",{
    stripe:{default:class{constructor(){throw Error("Unexpected Stripe call")}}},
    "lib/requireOfficeUser":{requireOfficeUser:async(_req,options)=>{access=options;return {ok:false,status:401,error:"Invalid session"}}},
    ...stubAdmin,
    "lib/subscriptionBilling.mjs":{beginCheckout(){},billingOrigin(){},BillingError:class extends Error{}}
  })).default;
  const res=response();await h({method:"POST",body:{billingRecovery:false}},res);
  assert.equal(access.billingRecovery,true);assert.equal(res.code,401);
});
