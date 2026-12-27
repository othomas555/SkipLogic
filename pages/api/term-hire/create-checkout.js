import Stripe from "stripe";
import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {checkSubscriberEntitlement} from "../../../lib/subscriptionEntitlement.mjs";
import {connectReady} from "../../../lib/stripeConnectAccess.mjs";
import {recoveryJob,recoverySettings,publicOrigin} from "../../../lib/termHireRecoveryServer";
import {eligible} from "../../../lib/termHireRecovery.mjs";
export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).json({ok:false});
 if(process.env.TERM_HIRE_EXTENSION_CHECKOUT_ENABLED!=="true")return res.status(503).json({ok:false,error:"Online extensions are not enabled; contact your skip provider."});
 try{
  const {job_id,token}=req.body||{},weeks=Number(req.body?.weeks??1);
  if(typeof job_id!=="string"||typeof token!=="string"||!Number.isInteger(weeks)||weeks<1||weeks>52)return res.status(400).json({ok:false,error:"Invalid extension request"});
  const db=getSupabaseAdmin(),{data:a,error}=await db.from("term_hire_actions").select("*").eq("job_id",job_id).eq("token",token).eq("action_type","extend").eq("status","active").maybeSingle();if(error)throw error;
  if(!a?.metadata?.recovery_cycle||!a.expires_at||Date.parse(a.expires_at)<=Date.now())return res.status(409).json({ok:false,error:"Link expired; ask your skip provider for a new notice"});
  const tenant=a.subscriber_id,j=await recoveryJob(db,tenant,job_id),s=await recoverySettings(db,tenant);
  if(!eligible(j)||j.customer_id!==a.customer_id||j.hire_end!==a.metadata.recovery_cycle||!(await checkSubscriberEntitlement(db,tenant)).ok)return res.status(409).json({ok:false,error:"Hire no longer eligible; contact office"});
  const {data:sub,error:subError}=await db.from("subscribers").select("stripe_connect_account_id").eq("id",tenant).single();if(subError)throw subError;
  const accountId=sub.stripe_connect_account_id;
  if(!accountId)return res.status(503).json({ok:false,error:"Operator payments not configured"});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY),account=await stripe.accounts.retrieve(accountId);
  if(!connectReady(account,accountId))return res.status(503).json({ok:false,error:"Operator payments not ready"});
  const {data:existing,error:readError}=await db.from("term_hire_extensions").select("stripe_session_id,status,recovery_account_id").eq("subscriber_id",tenant).eq("job_id",job_id).eq("recovery_cycle",j.hire_end).maybeSingle();if(readError)throw readError;
  if(existing){
   if(existing.status!=="pending"||existing.recovery_account_id!==accountId)return res.status(409).json({ok:false,error:"Payment already recorded or requires review"});
   const previous=await stripe.checkout.sessions.retrieve(existing.stripe_session_id,{stripeAccount:accountId});
   if(previous.status==="open"&&previous.url)return res.json({ok:true,url:previous.url});
   return res.status(409).json({ok:false,error:"Checkout expired or processing; contact office before paying again"});
  }
  const amount=Math.round(Number(s?.term_hire_extension_price_per_week||0)*100)*weeks;
  if(!Number.isSafeInteger(amount)||amount<50)return res.status(409).json({ok:false,error:"Extension price not configured"});
  const origin=publicOrigin();
  const session=await stripe.checkout.sessions.create({mode:"payment",payment_method_types:["card"],line_items:[{price_data:{currency:"gbp",unit_amount:amount,product_data:{name:"Skip hire extension – "+j.job_number}},quantity:1}],success_url:origin+"/extend-success?job_id="+encodeURIComponent(j.id)+"&session_id={CHECKOUT_SESSION_ID}",cancel_url:origin+"/extend-cancelled?job_id="+encodeURIComponent(j.id),metadata:{flow:"term_hire_recovery",subscriber_id:tenant,job_id:j.id}}, {stripeAccount:accountId,idempotencyKey:"skiplogic-term-hire-"+tenant+"-"+j.id+"-"+j.hire_end});
  const {error:writeError}=await db.from("term_hire_extensions").insert({subscriber_id:tenant,job_id:j.id,customer_id:j.customer_id,weeks,amount:amount/100,old_hire_end_date:j.hire_end,new_hire_end_date:j.hire_end,stripe_session_id:session.id,status:"pending",recovery_cycle:j.hire_end,recovery_account_id:accountId,recovery_expected_pence:amount});
  if(writeError&&writeError.code!=="23505")throw writeError;
  const {data:saved,error:savedError}=await db.from("term_hire_extensions").select("stripe_session_id,recovery_account_id,status").eq("subscriber_id",tenant).eq("job_id",j.id).eq("recovery_cycle",j.hire_end).single();
  if(savedError||saved.stripe_session_id!==session.id||saved.recovery_account_id!==accountId||saved.status!=="pending")return res.status(409).json({ok:false,error:"Payment already exists; contact office"});
  return res.json({ok:true,url:session.url});
 }catch(e){console.error("Term hire checkout",e?.code||"error");return res.status(500).json({ok:false,error:"Could not start payment; contact office"})}
}
