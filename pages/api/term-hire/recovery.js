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
   if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true")return res.status(503).json({ok:false,error:"Term hire actions are paused"});
   const {id,action,cycle,reason,days}=req.body||{};
   if(!["phone_notice","call_note","free_extension"].includes(action)||typeof id!=="string"||typeof cycle!=="string"||typeof reason!=="string")return res.status(400).json({ok:false,error:"Invalid action"});
   if(action==="free_extension"&&!manager)return res.status(403).json({ok:false,error:"Owner authorisation required"});
   const ok=await recoveryAction(db,tenant,id,auth.user.id,action,cycle,reason,action==="free_extension"?Number(days):null);
   return res.status(ok?200:409).json({ok,error:ok?undefined:"Job changed or action not permitted; refresh the list"});
  }
  const s=await recoverySettings(db,tenant),rows=await recoveryRows(db,tenant);
  const from=new Date(Date.now()-30*86400000).toISOString();
  const [payments,history,health,receipts]=await Promise.all([
   allRows(()=>db.from("term_hire_extensions").select("id,job_id,status,paid_at,amount,stripe_session_id,xero_invoice_id,recovery_review,recovery_live,recovery_cycle,recovery_xero_state,recovery_xero_error,recovery_xero_payment_id").eq("subscriber_id",tenant).eq("status","paid").order("id")),
   allRows(()=>db.from("term_hire_events").select("id,job_id,event_type,metadata,created_at").eq("subscriber_id",tenant).in("event_type",["recovery_phone_notice","recovery_call_note","recovery_free_extension","recovery_awaiting_collection","recovery_collection_requested","recovery_payment_paid","recovery_payment_review"]).order("id")),
   db.rpc("term_hire_recovery_health",{p_tenant:tenant}),
   allRows(()=>db.from("email_outbox").select("recovery_extension_id,status,recovery_delivered_at,recovery_failed_at").eq("subscriber_id",tenant).eq("recovery_kind","receipt").not("recovery_extension_id","is",null).order("id"))
  ]);
  if(health.error)throw health.error;
  const recent=payments.filter(p=>Date.parse(p.paid_at)>=Date.parse(from));
  const receiptMap=new Map(receipts.map(r=>[r.recovery_extension_id,r]));
  const receiptState=p=>{const r=receiptMap.get(p.id);return !r?"Not queued":r.recovery_failed_at?"Failed":r.recovery_delivered_at?"Delivered":r.status==="failed"?"Failed":r.status==="sent"?"Accepted, unconfirmed":"Queued"};
  const paymentView=p=>({id:p.id,job_id:p.job_id,amount:p.amount,paid_at:p.paid_at,live:p.recovery_live===true||(!p.recovery_cycle&&String(p.stripe_session_id||"").startsWith("cs_live_")),review:p.recovery_review,invoice_linked:!!p.xero_invoice_id,xero_state:p.recovery_xero_state,accounting_complete:p.recovery_xero_state==="complete"&&!!p.recovery_xero_payment_id,xero_error:p.recovery_xero_error,receipt:receiptState(p),can_reconcile:p.recovery_live===true&&!!p.recovery_cycle&&!p.recovery_review&&p.recovery_xero_state!=="complete"});
  const jobs=rows.map(j=>({...j,state:recoveryState(j,s),history:history.filter(h=>h.job_id===j.id).sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,10).map(h=>({event:h.event_type,reason:h.metadata?.reason,created_at:h.created_at,actor:h.metadata?.actor,days:h.metadata?.days})),payments:recent.filter(p=>p.job_id===j.id).map(paymentView)}));
  return res.json({ok:true,jobs,manager,graceHours:graceHours(s?.term_hire_grace_hours),price:Number(s?.term_hire_extension_price_per_week||0),enabled:!!s?.term_hire_enabled,actionsEnabled:process.env.TERM_HIRE_RECOVERY_ENABLED==="true",autoCollection:!!s?.term_hire_auto_book_collection,dispatchEnabled:process.env.TERM_HIRE_RECOVERY_ENABLED==="true"&&process.env.TERM_HIRE_SEND_ENABLED==="true",legacyPending:health.data?.legacy_pending||0,health:{...health.data,last_scan_at:s?.term_hire_last_scan_at,last_dispatch_at:s?.term_hire_last_dispatch_at,scan_issue:s?.term_hire_scan_issue},paid30:paymentTotal(recent),xeroEnabled:process.env.TERM_HIRE_RECOVERY_ENABLED==="true"&&process.env.TERM_HIRE_XERO_ENABLED==="true",paymentReview:payments.filter(p=>p.recovery_cycle&&(p.recovery_review||p.recovery_xero_state!=="complete"||receiptState(p)==="Failed"||receiptState(p)==="Not queued")||!p.recovery_cycle&&Date.parse(p.paid_at)>=Date.parse(from)&&!p.xero_invoice_id).map(paymentView)});
 }catch(e){console.error("Term hire action list",e?.code||"error");return res.status(500).json({ok:false,error:"Could not load or update term hire. Check staging schema."})}
}
