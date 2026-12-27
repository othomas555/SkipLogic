import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {isAuthorizedCronRequest} from "../../../lib/cronAccess.mjs";
import {checkSubscriberEntitlement} from "../../../lib/subscriptionEntitlement.mjs";
import {recoveryJob,recoverySettings} from "../../../lib/termHireRecoveryServer";
import {canSend} from "../../../lib/termHireRecovery.mjs";
export default async function handler(req,res){
 if(!["GET","POST"].includes(req.method))return res.status(405).json({ok:false});
 if(!isAuthorizedCronRequest(req))return res.status(401).json({ok:false});
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true"||process.env.TERM_HIRE_SEND_ENABLED!=="true")return res.json({ok:true,paused:true});
 try{
  if(!process.env.RESEND_API_KEY)throw Error("Missing provider configuration");
  const db=getSupabaseAdmin();
  // Legacy pending/queued rows are permanently excluded. No bulk replay.
  const {data:rows,error}=await db.from("email_outbox").select("*").eq("status","pending").not("recovery_cycle","is",null).not("recovery_kind","is",null).is("recovery_claimed_at",null).order("created_at").limit(50);
  if(error)throw error;let sent=0,failed=0,skipped=0;
  for(const row of rows||[]){
   const claimAt=new Date().toISOString();
   const {data:claim,error:claimError}=await db.from("email_outbox").update({recovery_claimed_at:claimAt}).eq("id",row.id).eq("subscriber_id",row.subscriber_id).eq("status","pending").is("recovery_claimed_at",null).select("id").maybeSingle();
   if(claimError)throw claimError;if(!claim)continue;
   const finish=async patch=>{const {error:e}=await db.from("email_outbox").update(patch).eq("id",row.id).eq("subscriber_id",row.subscriber_id).eq("recovery_claimed_at",claimAt);if(e)throw e};
   try{
    const s=await recoverySettings(db,row.subscriber_id);let j=null;
    if(row.recovery_kind==="receipt"){const {data,error}=await db.rpc("term_hire_receipt_valid",{p_outbox:row.id,p_tenant:row.subscriber_id});if(error)throw error;j={receipt_verified:data===true};}
    else if(row.recovery_kind==="reminder")j=await recoveryJob(db,row.subscriber_id,row.job_id);
    if(row.provider!=="resend"||!(await checkSubscriberEntitlement(db,row.subscriber_id)).ok||!canSend(row,j,s)||(row.recovery_kind==="reminder"&&process.env.TERM_HIRE_EXTENSION_CHECKOUT_ENABLED!=="true")){await finish({status:"failed",error:"Quarantined: notice no longer eligible",recovery_failed_at:new Date().toISOString()});skipped++;continue}
    // An uncertain send is never automatically retried. Provider idempotency also protects repeat requests.
    const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+process.env.RESEND_API_KEY,"Content-Type":"application/json","Idempotency-Key":"skiplogic-term-hire-"+row.id},body:JSON.stringify({from:(s.from_name||"SkipLogic")+" <"+s.from_email+">",to:[row.to_email],subject:row.subject_snapshot,html:row.recovery_body,reply_to:s.reply_to||undefined,bcc:s.send_bcc&&s.bcc_email?[s.bcc_email]:undefined,tags:[{name:"skiplogic_flow",value:"term_hire_recovery"},{name:"outbox_id",value:row.id}]})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.id){await finish({status:"failed",error:"Provider rejected or could not confirm request ("+response.status+")",...(response.status>=400&&response.status<500&&response.status!==429?{recovery_failed_at:new Date().toISOString()}:{})});failed++;continue}
    await finish({status:"sent",sent_at:new Date().toISOString(),provider_message_id:result.id,error:null});sent++;
   }catch(e){await finish({status:"failed",error:"Dispatch uncertain; review before retry"});failed++}
  }
  // A completed pass is a heartbeat, not proof of delivery or an empty queue.
  const {error:healthError}=await db.from("email_settings").update({term_hire_last_dispatch_at:new Date().toISOString()}).eq("term_hire_enabled",true).eq("is_enabled",true);
  if(healthError)throw healthError;
  return res.json({ok:true,sent,failed,skipped});
 }catch(e){console.error("Term hire dispatch",e?.code||"error");return res.status(500).json({ok:false,error:"Dispatch failed"})}
}
