import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {requireOfficeUser} from "../../../lib/requireOfficeUser";
import {recoveryRows,recoverySettings,recoveryAction,allRows} from "../../../lib/termHireRecoveryServer";
import {recoveryState,paymentTotal,MANAGERS,graceHours} from "../../../lib/termHireRecovery.mjs";
export default async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(!["GET","POST"].includes(req.method))return res.status(405).json({ok:false});
 const auth=await requireOfficeUser(req);if(!auth.ok)return res.status(auth.status||401).json({ok:false,error:auth.error});
 const db=getSupabaseAdmin(),tenant=auth.subscriber_id,manager=MANAGERS.includes(auth.profile?.role);
 try{
  if(req.method==="POST"){
   const {id,action,cycle,reason,days}=req.body||{};
   if(!["phone_notice","call_note","free_extension"].includes(action)||typeof id!=="string"||typeof cycle!=="string"||typeof reason!=="string")return res.status(400).json({ok:false,error:"Invalid action"});
   if(action==="free_extension"&&!manager)return res.status(403).json({ok:false,error:"Owner authorisation required"});
   const ok=await recoveryAction(db,tenant,id,auth.user.id,action,cycle,reason,action==="free_extension"?Number(days):null);
   return res.status(ok?200:409).json({ok,error:ok?undefined:"Job changed or action not permitted; refresh the list"});
  }
  const s=await recoverySettings(db,tenant),rows=await recoveryRows(db,tenant);
  const from=new Date(Date.now()-30*86400000).toISOString();
  const [payments,history,legacy]=await Promise.all([
   allRows(()=>db.from("term_hire_extensions").select("id,job_id,status,paid_at,amount,stripe_session_id,xero_invoice_id,recovery_review").eq("subscriber_id",tenant).gte("paid_at",from).order("id")),
   allRows(()=>db.from("term_hire_events").select("id,job_id,event_type,metadata,created_at").eq("subscriber_id",tenant).in("event_type",["recovery_phone_notice","recovery_call_note","recovery_free_extension","recovery_awaiting_collection"]).order("id")),
   db.from("email_outbox").select("id",{count:"exact",head:true}).eq("subscriber_id",tenant).in("status",["pending","queued"]).is("recovery_cycle",null)
  ]);
  if(legacy.error)throw legacy.error;
  const jobs=rows.map(j=>({...j,state:recoveryState(j,s),history:history.filter(h=>h.job_id===j.id).sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,10).map(h=>({event:h.event_type,reason:h.metadata?.reason,created_at:h.created_at,actor:h.metadata?.actor,days:h.metadata?.days})),payments:payments.filter(p=>p.job_id===j.id).map(p=>({amount:p.amount,paid_at:p.paid_at,live:String(p.stripe_session_id||"").startsWith("cs_live_"),invoice_linked:!!p.xero_invoice_id,review:p.recovery_review}))}));
  return res.json({ok:true,jobs,manager,graceHours:graceHours(s?.term_hire_grace_hours),price:Number(s?.term_hire_extension_price_per_week||0),enabled:!!s?.term_hire_enabled,autoCollection:!!s?.term_hire_auto_book_collection,dispatchEnabled:process.env.TERM_HIRE_RECOVERY_ENABLED==="true"&&process.env.TERM_HIRE_SEND_ENABLED==="true",legacyPending:legacy.count||0,paid30:paymentTotal(payments),paymentReview:payments.filter(p=>p.recovery_review||!p.xero_invoice_id).map(p=>({job_id:p.job_id,amount:p.amount,paid_at:p.paid_at,live:String(p.stripe_session_id||"").startsWith("cs_live_"),review:p.recovery_review,invoice_linked:!!p.xero_invoice_id}))});
 }catch(e){console.error("Term hire action list",e?.code||"error");return res.status(500).json({ok:false,error:"Could not load or update term hire. Check staging schema."})}
}
