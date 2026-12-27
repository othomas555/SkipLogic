import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import * as crypto from "node:crypto";
import * as access from "../lib/stripeConnectAccess.mjs";
const root=new URL("../",import.meta.url);
const owner={ok:true,subscriber_id:"tenant-a",profile:{role:"owner"},user:{id:"user-a"}};
const office={...owner,profile:{role:"office"}};
const account={id:"acct_a",type:"standard",controller:{losses:{payments:"stripe"}},charges_enabled:true,payouts_enabled:true};
const env={STRIPE_SECRET_KEY:"fixture",STRIPE_CONNECT_CLIENT_ID:"fixture",STRIPE_CONNECT_OAUTH_STATE_SECRET:"fixture-secret-only-1234567890123456"};
function response(){return {code:200,body:null,headers:{},status(n){this.code=n;return this},json(v){this.body=v;return this},setHeader(k,v){this.headers[k]=v},redirect(n,v){this.code=n;this.body=v;return this},end(){return this}}}
async function route(path,mocks){
 const ctx=vm.createContext({console,process:{env},Date,Buffer,URL});
 const mod=new vm.SourceTextModule(await readFile(new URL(path,root),"utf8"),{context:ctx});
 await mod.link(async spec=>{
  const entries=Object.entries({...mocks,"lib/stripeConnectAccess.mjs":access}).find(([key])=>spec===key||spec.endsWith(key))?.[1];
  if(!entries)throw Error("Unexpected import: "+spec);
  return new vm.SyntheticModule(Object.keys(entries),function(){for(const [k,v] of Object.entries(entries))this.setExport(k,v)},{context:ctx});
 });
 await mod.evaluate();return mod.namespace;
}
const noDb={"lib/supabaseAdmin":{getSupabaseAdmin(){throw Error("Unexpected database call")}}};
const noStripe={stripe:{default:class{constructor(){throw Error("Unexpected Stripe call")}}}};
const auth=a=>({"lib/requireOfficeUser":{requireOfficeUser:async()=>a}});
test("payment controls require company owner; unsupported or inactive accounts never ready",()=>{
 for(const role of ["office","admin","driver"])assert.equal(access.canManageConnect({...owner,profile:{role}}),false);
 assert.equal(access.canManageConnect(owner),true);
 assert.equal(access.connectReady(account,"acct_a"),true);
 assert.equal(access.connectReady({...account,controller:{losses:{payments:"application"}}},"acct_a"),false);
 assert.equal(access.connectReady({...account,controller:null,type:"express"},"acct_a"),false);
 assert.equal(access.connectReady({...account,payouts_enabled:false},"acct_a"),false);
 assert.equal(access.connectReady(account,"acct_b"),false);
});
test("ordinary office user cannot create/link accounts or inspect platform's Stripe account",async()=>{
 for(const [path,method] of [["connect-onboard","POST"],["connect-existing","POST"],["account-diagnostic","GET"]]){
  const h=(await route("pages/api/stripe/"+path+".js",{...auth(office),...noDb,...noStripe,crypto:{randomBytes:crypto.randomBytes,createHmac:crypto.createHmac}})).default;
  const res=response();await h({method,headers:{}},res);assert.equal(res.code,403);
 }
});
test("onboarding race does not issue an account link for an account that lost the database write",async()=>{
 let reads=0,links=0,createOptions;
 const db={from(name){assert.equal(name,"subscribers");return {
  select(){return this},eq(){return this},is(){return this},update(){return this},
  async single(){reads++;return {data:{id:"tenant-a",stripe_connect_account_id:reads===1?null:"acct_other"}}},
  async maybeSingle(){return {data:null,error:null}}
 }}};
 class Stripe{accounts={create:async(_body,options)=>{createOptions=options;return account},retrieve:async()=>account};accountLinks={create:async()=>{links++;return {url:"fixture"}}}}
 const h=(await route("pages/api/stripe/connect-onboard.js",{...auth(owner),"lib/supabaseAdmin":{getSupabaseAdmin:()=>db},stripe:{default:Stripe}})).default;
 const res=response();await h({method:"POST"},res);
 assert.equal(res.code,409);assert.equal(links,0);assert.equal(createOptions.idempotencyKey,"skiplogic-connect-standard-v1:tenant-a");
});
function callbackRequest(userId="user-a"){
 const nonce="fixture-nonce";
 const payload=Buffer.from(JSON.stringify({subscriberId:"tenant-a",userId,nonce,expires:Date.now()+100000})).toString("base64url");
 const signature=crypto.createHmac("sha256",env.STRIPE_CONNECT_OAUTH_STATE_SECRET).update(payload).digest("base64url");
 return {method:"GET",query:{code:"fixture",state:payload+"."+signature},headers:{cookie:"sl_stripe_oauth_nonce="+nonce}};
}
test("OAuth callback rechecks owner and subscription before exchanging code, never deauthorizes on a conflict",async()=>{
 for(const scenario of ["inactive","wrong-tenant","expired","conflict","success"]){
  let exchanges=0,deauths=0,updates=0;
  const db={from(table){let update=false;return {
   select(){return this},eq(){return this},is(){return this},
   update(){update=true;updates++;return this},
   async maybeSingle(){
    if(table==="profiles")return {data:{id:"user-a",subscriber_id:scenario==="wrong-tenant"?"tenant-b":"tenant-a",is_active:scenario!=="inactive",role:"owner"}};
    if(update)return scenario==="conflict"?{error:{code:"23505"}}:{data:{id:"tenant-a"}};
    return {data:{id:"tenant-a",stripe_connect_account_id:null}};
   }
  }}};
  class Stripe{oauth={token:async()=>{exchanges++;return {stripe_user_id:"acct_a"}},deauthorize:async()=>{deauths++}};accounts={retrieve:async()=>account}}
  const h=(await route("pages/api/stripe/connect-oauth-callback.js",{crypto:{createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual},
   stripe:{default:Stripe},"lib/supabaseAdmin":{getSupabaseAdmin:()=>db},
   "lib/subscriptionEntitlement.mjs":{checkSubscriberEntitlement:async()=>({ok:scenario!=="expired"})}})).default;
  const res=response();await h(callbackRequest(),res);assert.equal(res.code,303);
  assert.equal(res.body.endsWith("?stripe=connected"),scenario==="success");
  assert.equal(exchanges,["conflict","success"].includes(scenario)?1:0);
  assert.equal(updates,exchanges);assert.equal(deauths,0);
 }
});
test("webhook passes the verified Stripe event account, not a caller-selected account, to paid fulfilment",async()=>{
 let seen;
 class Stripe{webhooks={constructEvent:()=>({type:"checkout.session.completed",account:"acct_a",data:{object:{id:"cs_fixture",mode:"payment",payment_status:"paid",metadata:{booking_slug:"tenant-a"}}}})}}
 env.STRIPE_CONNECT_WEBHOOK_SECRET="fixture";
 const h=(await route("pages/api/stripe/connect-webhook.js",{stripe:{default:Stripe},"lib/termHirePayment":{fulfilTermHirePayment:async()=>{throw Error("Unexpected extension payment")}},"../public/confirm-booking":{confirmPaidBooking:async(req,res,eventAccount)=>{seen={req,eventAccount};res.status(200).json({ok:true})}}})).default;
 const req={method:"POST",headers:{},async *[Symbol.asyncIterator](){yield Buffer.from("fixture")}};
 const res=response();await h(req,res);assert.equal(res.code,200);assert.equal(seen.eventAccount,"acct_a");
});
test("paid booking rejects wrong signed event account before retrieving Stripe session",async()=>{
 let retrieved=0;
 const db={from(){return {select(){return this},ilike(){return this},async single(){return {data:{id:"tenant-a",stripe_connect_account_id:"acct_a"}}}}}};
 class Stripe{checkout={sessions:{retrieve:async()=>{retrieved++;throw Error("Unexpected retrieval")}}}}
 const mod=await route("pages/api/public/confirm-booking.js",{
  stripe:{default:Stripe},"lib/supabaseAdmin":{getSupabaseAdmin:()=>db},
  "lib/bookingEmailDispatch":{dispatchBookingEmail(){}},
  "lib/publicBookingCalendar":{earliestDelivery(){},ukHolidays(){},londonNow(){},isValidDeliveryDate(){}},
  "../xero/xero_create_invoice":{createInvoiceForJob(){}},
  "lib/getSkipPricesForPostcode":{getSkipPricesForPostcodeAdmin(){}}
 });
 const res=response();await mod.confirmPaidBooking({method:"POST",body:{session_id:"cs_fixture",slug:"tenant-a"}},res,"acct_b");
 assert.equal(res.code,409);assert.equal(retrieved,0);
});
