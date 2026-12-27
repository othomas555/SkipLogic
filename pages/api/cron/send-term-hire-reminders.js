import Stripe from "stripe";
import {connectReady} from "../../../lib/stripeConnectAccess.mjs";
import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {isAuthorizedCronRequest} from "../../../lib/cronAccess.mjs";
import {checkSubscriberEntitlement} from "../../../lib/subscriptionEntitlement.mjs";
import {recoveryRows,recoveryAction,queueRecoveryNotice,allRows} from "../../../lib/termHireRecoveryServer";
import {day,dueTemplate,recoveryState,REMINDERS} from "../../../lib/termHireRecovery.mjs";
export default async function handler(req,res){
 if(!["GET","POST"].includes(req.method))return res.status(405).json({ok:false});
 if(!isAuthorizedCronRequest(req))return res.status(401).json({ok:false});
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true")return res.json({ok:true,paused:true});
 try{
  const db=getSupabaseAdmin();let queued=0,flagged=0,scanned=0,errors=0;
  const settings=await allRows(()=>db.from("email_settings").select("*").eq("term_hire_enabled",true).order("subscriber_id"));
  for(const s of settings){
   const tenant=s.subscriber_id;
   try{
   if(!(await checkSubscriberEntitlement(db,tenant)).ok)continue;
   const {data:templates,error}=await db.from("email_templates").select("*").eq("subscriber_id",tenant).in("template_key",REMINDERS);if(error)throw error;
   let paymentsReady=false;
   if(process.env.TERM_HIRE_EXTENSION_CHECKOUT_ENABLED==="true"&&process.env.STRIPE_SECRET_KEY){
    const {data:operator,error:operatorError}=await db.from("subscribers").select("stripe_connect_account_id").eq("id",tenant).single();if(operatorError)throw operatorError;
    if(operator.stripe_connect_account_id){const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);try{paymentsReady=connectReady(await stripe.accounts.retrieve(operator.stripe_connect_account_id),operator.stripe_connect_account_id)}catch{paymentsReady=false}}
   }
   for(const j of await recoveryRows(db,tenant)){
    scanned++;
    if(recoveryState(j,s)==="awaiting_collection"&&!j.term_hire_auto_collection_due){if(await recoveryAction(db,tenant,j.id,null,"awaiting_collection",j.hire_end))flagged++;continue}
    const key=dueTemplate(j,s,day());
    if(!paymentsReady)continue;
    // A confirmed phone notice or delivered final notice already started the grace period.
    if(!key||j.notice_deadline||j.term_hire_auto_collection_due)continue;
    if(await queueRecoveryNotice(db,j,s,templates.find(t=>t.template_key===key)))queued++;
   }
   const {error:healthError}=await db.from("email_settings").update({term_hire_last_scan_at:new Date().toISOString(),term_hire_scan_issue:!paymentsReady?"Connected checkout is not ready; new notices are paused":!s.is_enabled||!s.term_hire_email_enabled?"Term hire email is disabled":!(Number(s.term_hire_extension_price_per_week)>=0.5)?"Extension price is not configured":!s.term_hire_final_notice_enabled?"Final expiry notices are disabled":null}).eq("subscriber_id",tenant);if(healthError)throw healthError;
   }catch(e){errors++;console.error("Term hire company scan requires review",e?.code||"error");await db.from("email_settings").update({term_hire_scan_issue:"Reminder scan failed; check the worker logs"}).eq("subscriber_id",tenant)}
  }
  return res.json({ok:errors===0,queued,flagged,scanned,errors});
 }catch(e){console.error("Term hire recovery scan",e?.code||"error");return res.status(500).json({ok:false,error:"Term hire scan failed"})}
}
