// Browser smoke test against a local Next build. All Supabase and SkipLogic API calls
// are intercepted with synthetic fixtures; no provider or production endpoint is reachable.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {mkdir} from "node:fs/promises";
const origin="http://127.0.0.1:3000",tenant="00000000-0000-0000-0000-000000000001",userId="00000000-0000-0000-0000-000000000002",jobId="00000000-0000-0000-0000-000000000003",job2="00000000-0000-0000-0000-000000000004";
const user={id:userId,email:"fixture@example.invalid",aud:"authenticated",role:"authenticated",app_metadata:{provider:"email"},user_metadata:{},created_at:"2026-01-01T00:00:00Z"};
const job={id:jobId,job_number:"FIXTURE-001",customer_name:"Fixture Customer",skip_name:"6 yard",site_address:"Synthetic site",phone:"01234567890",email:null,hire_end:"2026-12-01",state:"call_required",history:[],payments:[]};
const rows=[job,{...job,id:job2,job_number:"FIXTURE-002",customer_name:"Example Collection",hire_end:"2026-12-02",state:"awaiting_collection",notice_deadline:"2026-12-03T12:00:00Z",notice_failed_at:null,email:"collection@example.invalid"}];
await mkdir("test-artifacts",{recursive:true});
const browser=await chromium.launch({headless:true});
let creates=0,collections=0,actions=0;
async function setup(role){
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 const exp=Math.floor(Date.now()/1000)+86400;
 const jwt=[Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"),Buffer.from(JSON.stringify({sub:userId,role:"authenticated",exp,aud:"authenticated"})).toString("base64url"),"fixture-signature"].join(".");
 await context.addInitScript(({session})=>{if(location.hostname==="127.0.0.1")localStorage.setItem("skiplogic-auth",JSON.stringify(session))},{session:{access_token:jwt,refresh_token:"fixture-refresh",expires_at:exp,expires_in:86400,token_type:"bearer",user}});
 const json=(route,body,status=200)=>route.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"GET,POST,OPTIONS","access-control-expose-headers":"*"},body:JSON.stringify(body)});
 await context.route("**/*",async route=>{
  const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
  if(url.hostname==="fixture.invalid"){
   if(method==="OPTIONS")return json(route,{});
   if(path==="/auth/v1/user")return json(route,user);
   if(path==="/rest/v1/profiles")return json(route,{id:userId,subscriber_id:tenant,role,email:user.email,is_active:true});
   if(path==="/rest/v1/subscribers")return json(route,{id:tenant,subscription_status:"active",locked_at:null});
   return json(route,{error:"Unexpected fixture endpoint"},404);
  }
  if(url.origin!==origin)return route.abort();
  if(path==="/api/term-hire/create-checkout"){
   creates++;const data=route.request().postDataJSON();assert.equal(data.job_id,jobId);assert.equal(data.weeks,1);
   return json(route,{ok:true,url:origin+"/extend-success?job_id="+jobId+"&session_id=cs_test_fixture"});
  }
  if(path==="/api/term-hire/checkout-status")return json(route,{ok:true,status:"review",amount_paid:"£10.00",job_number:"FIXTURE-001",new_hire_end_date:""});
  if(path==="/api/term-hire/book-collection"){collections++;return json(route,{ok:true,requested:true,job_number:"FIXTURE-001"})}
  if(path==="/api/term-hire/recovery"){
   if(method==="POST"){const data=route.request().postDataJSON();assert.equal(data.action,"call_note");assert.equal(data.reason,"Called fixture customer");actions++;return json(route,{ok:true})}
   return json(route,{ok:true,jobs:rows,manager:role==="owner",graceHours:48,price:10,enabled:true,autoCollection:true,actionsEnabled:true,dispatchEnabled:false,legacyPending:872,health:{last_scan_at:"2026-12-27T08:00:00Z",last_dispatch_at:"2026-12-27T08:10:00Z",latest_accepted_at:"2026-12-27T08:12:00Z",latest_delivered_at:"2026-12-27T08:13:00Z",queued:3,stale_queued:1,failed30:2,unconfirmed30:1},paid30:10,xeroEnabled:false,paymentReview:[{id:"fixture-payment",job_id:jobId,amount:10,paid_at:"2026-12-05T12:00:00Z",live:true,invoice_linked:true,accounting_complete:false,receipt:"Accepted, unconfirmed"}]});
  }
  if(path.startsWith("/api/"))return route.abort();
  return route.continue();
 });
 return context;
}
try{
 const publicContext=await setup("office"),p=await publicContext.newPage();
 await p.goto(origin+"/extend/"+jobId+"?token=fixture");
 await p.getByRole("button",{name:"Continue to secure payment"}).waitFor();
 assert.equal(creates,0,"viewing a link must not start checkout");
 await p.getByRole("button",{name:"Continue to secure payment"}).click();
 await p.getByText("Payment recorded; contact the office to confirm the hire. Do not pay again.").waitFor();
 assert.equal(creates,1);
 await p.screenshot({path:"test-artifacts/customer-payment-review.png"});
 await p.goto(origin+"/collection/"+jobId+"?token=fixture");
 await p.getByRole("button",{name:"Confirm collection request"}).waitFor();
 assert.equal(collections,0);
 await p.getByRole("button",{name:"Confirm collection request"}).click();
 await p.getByText("Your collection request has been received. The office will confirm the collection date.").waitFor();
 await p.getByText("To be confirmed",{exact:false}).waitFor();await p.getByText("FIXTURE-001",{exact:false}).waitFor();assert.equal(collections,1);
 await p.screenshot({path:"test-artifacts/customer-collection.png"});await publicContext.close();
 for(const role of ["office","owner"]){
  const context=await setup(role),page=await context.newPage();
  await page.goto(origin+"/app/term-hire");
  await page.getByText("Term hire action centre",{exact:true}).waitFor({timeout:20000});
  await page.getByText("Fixture Customer",{exact:true}).waitFor();
  await page.getByText("Example Collection",{exact:true}).waitFor();
  await page.getByText("Email and reminder health",{exact:true}).waitFor();
  await page.getByText("Legacy excluded",{exact:true}).waitFor();
  assert.equal(await page.getByRole("link",{name:"Term Hire",exact:true}).count(),1);
  await page.getByLabel("Filter status").selectOption("call_required");
  assert.equal(await page.getByText("Example Collection",{exact:true}).count(),0);
  assert.equal(await page.getByText("No email",{exact:true}).count(),1);
  await page.getByRole("button",{name:"Record action"}).click();
  const options=await page.locator("form select option").allTextContents();
  assert.equal(options.some(x=>x.includes("Owner-approved")),role==="owner");
  await page.screenshot({path:"test-artifacts/term-hire-action-"+role+".png",fullPage:true});
  await page.locator("form textarea").fill("Called fixture customer");
  await page.getByRole("button",{name:"Save action"}).click();
  await page.getByText("Record action — FIXTURE-001",{exact:true}).waitFor({state:"hidden"});
  await page.getByLabel("Filter status").selectOption("attention");
  await page.getByText("Invoice linked; settlement unverified",{exact:false}).waitFor();
  await page.screenshot({path:"test-artifacts/term-hire-"+role+".png",fullPage:true});
  await context.close();
 }
 assert.equal(actions,2);
 console.log("Browser acceptance passed: office, owner, payment review, collection confirmation");
}finally{await browser.close()}
