import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {createHmac,randomBytes} from "node:crypto";
import * as recovery from "../lib/termHireRecovery.mjs";
import * as access from "../lib/stripeConnectAccess.mjs";
import * as accounting from "../lib/termHireAccounting.mjs";
import * as delivery from "../lib/resendDelivery.mjs";
const root=new URL("../",import.meta.url);
const t="00000000-0000-0000-0000-000000000001",j="00000000-0000-0000-0000-000000000002",customer="00000000-0000-0000-0000-000000000003",oid="00000000-0000-0000-0000-000000000004";
const now=Date.now(),today=recovery.day(now),email="fixture@example.invalid",account="acct_fixture";
const settings={subscriber_id:t,term_hire_enabled:true,is_enabled:true,term_hire_email_enabled:true,term_hire_final_notice_enabled:true,term_hire_auto_book_collection:true,from_email:email,term_hire_extension_price_per_week:10};
const job={id:j,subscriber_id:t,customer_id:customer,job_status:"delivered",delivery_actual_date:"2020-01-01",hire_end:today,email,job_number:"FIXTURE"};
const out={id:oid,subscriber_id:t,job_id:j,customer_id:customer,provider:"resend",status:"pending",template_key:recovery.FINAL,recovery_kind:"reminder",recovery_cycle:today,recovery_body:"<p>Fixture</p>",to_email:email,subject_snapshot:"Fixture",created_at:new Date(now-1000).toISOString(),recovery_claimed_at:null,provider_message_id:null,recovery_delivered_at:null,recovery_failed_at:null};
const env={TERM_HIRE_RECOVERY_ENABLED:"true",TERM_HIRE_SEND_ENABLED:"true",TERM_HIRE_EXTENSION_CHECKOUT_ENABLED:"true",TERM_HIRE_XERO_ENABLED:"true",RESEND_API_KEY:"fixture-no-real-key",RESEND_WEBHOOK_SECRET:"whsec_"+Buffer.from("fixture-secret").toString("base64"),STRIPE_SECRET_KEY:"sk_test_fixture_only",STRIPE_CONNECT_WEBHOOK_SECRET:"fixture",NEXT_PUBLIC_BASE_URL:"https://fixture.invalid"};
function response(){return {code:200,body:null,status(n){this.code=n;return this},json(v){this.body=v;return this},end(){return this},setHeader(){}}}
function database(seed,rpcs={}){
 const tables=Object.fromEntries(Object.entries(seed).map(([k,v])=>[k,v.map(row=>({...row}))]));
 class Query{
  constructor(rows){this.rows=rows;this.filters=[];this.mode="select";this.returnRows=false;this.take=Infinity;this.start=0}
  select(){this.returnRows=true;return this}
  eq(k,v){this.filters.push(r=>r[k]===v);return this}
  neq(k,v){this.filters.push(r=>r[k]!==v);return this}
  is(k,v){this.filters.push(r=>v===null?r[k]==null:r[k]===v);return this}
  not(k,op,v){assert.equal(op,"is");this.filters.push(r=>v===null?r[k]!=null:r[k]!==v);return this}
  in(k,v){this.filters.push(r=>v.includes(r[k]));return this}
  order(){return this}
  limit(v){this.take=v;return this}
  range(a,b){this.start=a;this.take=b-a+1;return this}
  update(v){this.mode="update";this.patch=v;return this}
  insert(v){this.mode="insert";this.patch=Array.isArray(v)?v:[v];return this}
  evaluate(){
   if(this.mode==="insert"){for(const r of this.patch)this.rows.push({...r});return {data:this.returnRows?this.patch:null,error:null}}
   const list=this.rows.filter(r=>this.filters.every(fn=>fn(r))).slice(this.start,this.start+this.take);
   if(this.mode==="update")for(const row of list)Object.assign(row,this.patch);
   return {data:this.returnRows||this.mode==="select"?list.map(r=>({...r})):null,error:null};
  }
  async maybeSingle(){const r=this.evaluate();return {data:r.data?.[0]||null,error:r.data?.length>1?{code:"MULTIPLE"}:null}}
  async single(){const r=await this.maybeSingle();return r.data?r:{data:null,error:{code:"MISSING"}}}
  then(resolve,reject){return Promise.resolve(this.evaluate()).then(resolve,reject)}
 }
 return {tables,from(name){if(!tables[name])throw Error("Unexpected table "+name);return new Query(tables[name])},rpc(name,args){if(name==="term_hire_recovery_rows"){assert.equal(args.p_tenant,t);return new Query(tables.recoveryRows||[])}if(!rpcs[name])throw Error("Unexpected RPC "+name);return rpcs[name](args)}}
}
async function module(path,mocks={},override={}){
 const ctx=vm.createContext({console,process:{env:{...env,...override}},Date,Buffer,URL,Intl,AbortSignal,fetch:mocks.fetch||(()=>{throw Error("Unexpected network access")})});
 const cache=new Map(),defaults={"lib/termHireRecovery.mjs":recovery,"lib/resendDelivery.mjs":delivery,"lib/stripeConnectAccess.mjs":access,"lib/termHireAccounting.mjs":accounting,"crypto":{randomBytes,createHmac},"lib/cronAccess.mjs":{isAuthorizedCronRequest:req=>req.headers?.authorization==="Bearer fixture"},"lib/subscriptionEntitlement.mjs":{checkSubscriberEntitlement:async()=>({ok:true})}};
 async function make(url){
  if(cache.has(url.href))return cache.get(url.href);
  const mod=new vm.SourceTextModule(await readFile(url,"utf8"),{context:ctx,identifier:url.href});cache.set(url.href,mod);return mod;
 }
 const main=await make(new URL(path,root));
 await main.link(async(spec,from)=>{
  const resolved=spec.startsWith(".")?new URL(spec,from.identifier).pathname:"";
  const match=Object.entries({...defaults,...mocks}).find(([key])=>spec===key||spec.endsWith(key)||resolved.endsWith("/"+key)||resolved.endsWith("/"+key+".js"))?.[1];
  if(match)return new vm.SyntheticModule(Object.keys(match),function(){for(const [k,v] of Object.entries(match))this.setExport(k,v)},{context:ctx});
  if(!spec.startsWith("."))throw Error("Unexpected import "+spec);
  const url=new URL(spec,from.identifier);if(!/\.(?:m?js)$/.test(url.pathname))url.pathname+=".js";return make(url);
 });
 await main.evaluate();return main.namespace;
}
const supa=db=>({"lib/supabaseAdmin":{getSupabaseAdmin:()=>db}});
function hook(event,signature=true){
 const raw=Buffer.from(JSON.stringify(event)),ts=String(Math.floor(Date.now()/1000)),id="msg_fixture";
 const sig=createHmac("sha256",Buffer.from(env.RESEND_WEBHOOK_SECRET.slice(6),"base64")).update(id+"."+ts+".").update(raw).digest("base64");
 return {method:"POST",headers:{"svix-id":id,"svix-timestamp":ts,"svix-signature":"v1,"+(signature?sig:"bad")},async *[Symbol.asyncIterator](){yield raw}};
}
const evt=(type,to=email,tags={skiplogic_flow:"term_hire_recovery",outbox_id:oid})=>({type,data:{email_id:"provider-fixture",to:[to],tags}});
test("real outbox route scans none of 872 legacy rows; concurrent workers send once, tagged delivery is correlated even before response",async()=>{
 const legacy=Array.from({length:872},(_,i)=>({...out,id:"legacy-"+i,recovery_cycle:null,recovery_kind:null}));
 const db=database({email_outbox:[...legacy,out],email_settings:[settings],recoveryRows:[job]});
 const handler=(await module("pages/api/term-hire/delivery-webhook.js",supa(db))).default;
 let sends=0;
 const worker=(await module("pages/api/cron/process-email-outbox.js",{...supa(db),fetch:async(url,opts)=>{
  assert.equal(url,"https://api.resend.com/emails");assert.equal(opts.headers["Idempotency-Key"],"skiplogic-term-hire-"+oid);
  const body=JSON.parse(opts.body);assert.equal(body.to[0],email);assert.equal(body.tags.find(t=>t.name==="outbox_id").value,oid);sends++;
  const res=response();await handler(hook(evt("email.delivered")),res);assert.equal(res.code,200);
  return {ok:true,status:200,json:async()=>({id:"provider-fixture"})};
 }})).default;
 const unauthorized=response();await worker({method:"GET",headers:{}},unauthorized);assert.equal(unauthorized.code,401);
 const req={method:"GET",headers:{authorization:"Bearer fixture"}},a=response(),b=response();await Promise.all([worker(req,a),worker(req,b)]);assert.equal(a.code,200);assert.equal(b.code,200);assert.equal(sends,1);
 const stored=db.tables.email_outbox.find(r=>r.id===oid);assert.equal(stored.status,"sent");assert.ok(stored.recovery_delivered_at);const delivered=stored.recovery_delivered_at;
 const duplicate=response();await handler(hook(evt("email.delivered")),duplicate);assert.equal(stored.recovery_delivered_at,delivered);
 const unrelated=response();await handler(hook(evt("email.bounced",email,{})),unrelated);assert.equal(unrelated.body.ignored,true);
 const wrong=response();await handler(hook(evt("email.bounced","bcc@example.invalid")),wrong);assert.equal(stored.recovery_failed_at,null);
 const malformed=response();await handler(hook(evt("email.bounced"),false),malformed);assert.equal(malformed.code,400);
 const bounced=response();await handler(hook(evt("email.bounced")),bounced);assert.ok(stored.recovery_failed_at);
 assert.equal(db.tables.email_outbox.filter(r=>r.recovery_cycle==null&&r.status==="pending").length,872);
 assert.ok(db.tables.email_settings[0].term_hire_last_dispatch_at);
});
test("dispatch with disabled switches never reads data or contacts Resend",async()=>{
 let calls=0;const worker=(await module("pages/api/cron/process-email-outbox.js",{"lib/supabaseAdmin":{getSupabaseAdmin(){calls++;throw Error("DB")}},fetch(){calls++;throw Error("Provider")}}, {TERM_HIRE_SEND_ENABLED:"false"})).default;
 const r=response();await worker({method:"GET",headers:{authorization:"Bearer fixture"}},r);assert.equal(r.body.paused,true);assert.equal(calls,0);
});
test("real checkout route uses only the connected account, reuses the immutable quote, rejects stale/collection links",async()=>{
 const token={subscriber_id:t,job_id:j,customer_id:customer,token:"fixture-token",action_type:"extend",status:"active",expires_at:new Date(now+86400000).toISOString(),metadata:{recovery_cycle:today,recovery_price_pence:1000}};
 const db=database({term_hire_actions:[token],subscribers:[{id:t,stripe_connect_account_id:account}],term_hire_extensions:[],email_settings:[settings],recoveryRows:[job]});
 let creates=0,retrieves=0;
 class Stripe{accounts={retrieve:async(id)=>({id,type:"standard",charges_enabled:true,payouts_enabled:true})};checkout={sessions:{create:async(body,opts)=>{creates++;assert.equal(opts.stripeAccount,account);assert.equal(opts.idempotencyKey,"skiplogic-term-hire-"+t+"-"+j+"-"+today);assert.equal(body.line_items[0].price_data.unit_amount,1000);return {id:"cs_live_fixture",url:"https://checkout.fixture.invalid"}},retrieve:async(id,opts)=>{retrieves++;assert.equal(opts.stripeAccount,account);return {status:"open",url:"https://checkout.fixture.invalid",amount_total:1000}}}}}
 const h=(await module("pages/api/term-hire/create-checkout.js",{...supa(db),stripe:{default:Stripe}})).default;
 const req={method:"POST",body:{job_id:j,token:"fixture-token",weeks:1}};
 for(let i=0;i<2;i++){const r=response();await h(req,r);assert.equal(r.code,200);assert.equal(r.body.url,"https://checkout.fixture.invalid")}
 assert.equal(creates,1);assert.equal(retrieves,1);
 const changed=response();await h({...req,body:{...req.body,weeks:2}},changed);assert.equal(changed.code,409);
 db.tables.recoveryRows[0].term_hire_status="collection_requested";
 const stopped=response();await h(req,stopped);assert.equal(stopped.code,409);assert.equal(creates,1);
});
test("signed Connect webhook retrieves the session in the signed account; mismatched amount/account never enters payment transaction",async()=>{
 const ext={subscriber_id:t,job_id:j,recovery_account_id:account,recovery_expected_pence:1000,stripe_session_id:"cs_live_fixture"};
 let applied=0,mode=true,amount=1000,sessionAccount=account;
 const db=database({term_hire_extensions:[ext]},{term_hire_recovery_payment:async args=>{applied++;assert.equal(args.p_account,account);assert.equal(args.p_amount,1000);return {data:args.p_live?"paid":"review",error:null}}});
 class Stripe{webhooks={constructEvent:(_raw,sig)=>{if(sig!=="fixture-signed")throw Error("bad signature");return {type:"checkout.session.completed",account:sessionAccount,data:{object:{id:mode?"cs_live_fixture":"cs_test_fixture",mode:"payment",payment_status:"paid",metadata:{flow:"term_hire_recovery"}}}}}};checkout={sessions:{retrieve:async(id,opts)=>{assert.equal(opts.stripeAccount,sessionAccount);return {id,mode:"payment",payment_status:"paid",currency:"gbp",livemode:mode,amount_total:amount,payment_intent:"pi_fixture",metadata:{flow:"term_hire_recovery",subscriber_id:t,job_id:j}}}}}}
 const handler=(await module("pages/api/stripe/connect-webhook.js",{...supa(db),stripe:{default:Stripe},"../public/confirm-booking":{confirmPaidBooking(){throw Error("Wrong flow")}}})).default;
 const req=sig=>({method:"POST",headers:{"stripe-signature":sig},async *[Symbol.asyncIterator](){yield Buffer.from("fixture")}});
 let r=response();await handler(req("bad"),r);assert.equal(r.code,400);
 r=response();await handler(req("fixture-signed"),r);assert.equal(r.code,200);assert.equal(applied,1);
 amount=2000;r=response();await handler(req("fixture-signed"),r);assert.equal(r.code,500);assert.equal(applied,1);
 amount=1000;sessionAccount="acct_wrong";r=response();await handler(req("fixture-signed"),r);assert.equal(r.code,500);assert.equal(applied,1);
 sessionAccount=account;mode=false;db.tables.term_hire_extensions[0].stripe_session_id="cs_test_fixture";r=response();await handler(req("fixture-signed"),r);assert.equal(r.code,200);assert.equal(applied,2);
});
test("office cannot use manager accounting route and disabled gate does not contact accounting",async()=>{
 const rejectDb={"lib/supabaseAdmin":{getSupabaseAdmin(){throw Error("DB")}},"lib/termHireXero":{reconcileRecoveryXero(){throw Error("Provider")}}};
 for(const role of ["office","owner"]){
  const h=(await module("pages/api/term-hire/reconcile-payment.js",{...rejectDb,"lib/requireOfficeUser":{requireOfficeUser:async()=>({ok:true,subscriber_id:t,profile:{role}})}},{TERM_HIRE_XERO_ENABLED:"false"})).default;
  const r=response();await h({method:"POST",body:{extension_id:"fixture"}},r);assert.equal(r.code,role==="owner"?503:403);
 }
});

test("Xero adapter sends only to the selected organisation and stores invoice plus payment verification; no real calls",async()=>{
 const paid={id:"ext_fixture",subscriber_id:t,job_id:j,customer_id:customer,job_number:"FIXTURE",status:"paid",paid_at:new Date().toISOString(),recovery_live:true,recovery_review:false,recovery_cycle:today,recovery_expected_pence:1000,amount:10,weeks:1,stripe_session_id:"cs_live_fixture",recovery_xero_state:"pending"};
 const db=database({term_hire_extensions:[paid],jobs:[{id:j,subscriber_id:t,customer_id:customer,job_number:"FIXTURE"}],customers:[{id:customer,subscriber_id:t,account_code:"C-FIXTURE",email}],invoice_settings:[{subscriber_id:t,term_hire_extension_sales_account_code:"200",card_clearing_account_code:"800"}],email_settings:[{...settings,term_hire_xero_tax_rate_name:"Fixture tax"}]});
 let inv,pay,posts=0,reads=0;
 const mockFetch=async(url,opts)=>{
  assert.equal(opts.headers["Xero-tenant-id"],"xero-fixture");assert.equal(opts.headers.Authorization,"Bearer fixture-only");assert.ok(url.startsWith("https://api.xero.com/api.xro/2.0/"));
  const path=url.split("/api.xro/2.0")[1],method=opts.method;let data;
  if(path==="/TaxRates")data={TaxRates:[{Name:"Fixture tax",Status:"ACTIVE",TaxType:"OUTPUT2"}]};
  else if(path.startsWith("/Contacts?"))data={Contacts:[{ContactID:"contact-fixture",ContactNumber:"C-FIXTURE",ContactStatus:"ACTIVE"}]};
  else if(path.startsWith("/Invoices?"))data={Invoices:inv?[inv]:[]};
  else if(path==="/Invoices"&&method==="POST"){posts++;assert.equal(opts.headers["Idempotency-Key"],"skiplogic-inv-ext_fixture");const body=JSON.parse(opts.body).Invoices[0];inv={...body,InvoiceID:"invoice-fixture",InvoiceNumber:"INV-FIXTURE",Total:10,AmountPaid:0,AmountDue:10,AmountCredited:0,Payments:[]};data={Invoices:[inv]}}
  else if(path==="/Invoices/invoice-fixture")data={Invoices:[inv]};
  else if(path==="/Payments"&&method==="PUT"){posts++;assert.equal(opts.headers["Idempotency-Key"],"skiplogic-pay-ext_fixture");const body=JSON.parse(opts.body).Payments[0];pay={...body,PaymentID:"payment-fixture",Status:"AUTHORISED"};inv={...inv,Status:"PAID",AmountDue:0,AmountPaid:10,Payments:[{PaymentID:pay.PaymentID}]};data={Payments:[pay]}}
  else if(path==="/Payments/payment-fixture")data={Payments:[pay]};
  else throw Error("Unexpected Xero fixture request "+path);
  reads++;return {ok:true,status:200,json:async()=>data};
 };
 const mod=await module("lib/termHireXero.js",{fetch:mockFetch,"lib/xeroOAuth":{getValidXeroClient:async tenant=>{assert.equal(tenant,t);return {tenantId:"xero-fixture",accessToken:"fixture-only"}}}});
 const result=await mod.reconcileRecoveryXero(db,t,paid.id);assert.equal(result.paymentId,"payment-fixture");assert.equal(db.tables.term_hire_extensions[0].recovery_xero_state,"complete");
 assert.equal(db.tables.term_hire_extensions[0].xero_invoice_id,"invoice-fixture");assert.equal(posts,2);
 const first=reads;await mod.reconcileRecoveryXero(db,t,paid.id);assert.equal(reads,first);
 await assert.rejects(mod.reconcileRecoveryXero(db,"other",paid.id),/not found/);assert.equal(posts,2);
});

test("generator records a completed scan even with no due hires and flags checkout unavailability",async()=>{
 const db=database({email_settings:[settings],email_templates:[],subscribers:[{id:t,stripe_connect_account_id:null}],recoveryRows:[]});
 const h=(await module("pages/api/cron/send-term-hire-reminders.js",{...supa(db),stripe:{default:class{constructor(){throw Error("Unexpected Stripe call")}}}})).default;
 const r=response();await h({method:"GET",headers:{authorization:"Bearer fixture"}},r);assert.equal(r.code,200);assert.equal(r.body.scanned,0);assert.ok(db.tables.email_settings[0].term_hire_last_scan_at);assert.match(db.tables.email_settings[0].term_hire_scan_issue,/not ready/);
});
