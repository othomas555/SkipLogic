import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {isAuthorizedCronRequest} from "../../../lib/cronAccess.mjs";
import {reconcileRecoveryXero} from "../../../lib/termHireXero";
export default async function handler(req,res){
 if(!["GET","POST"].includes(req.method))return res.status(405).json({ok:false});
 if(!isAuthorizedCronRequest(req))return res.status(401).json({ok:false});
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true"||process.env.TERM_HIRE_XERO_ENABLED!=="true")return res.json({ok:true,paused:true});
 try{
  const db=getSupabaseAdmin();
  const {data,error}=await db.from("term_hire_extensions").select("id,subscriber_id").eq("status","paid").eq("recovery_live",true).eq("recovery_review",false).eq("recovery_xero_state","pending").order("paid_at").limit(3);
  if(error)throw error;let reconciled=0,review=0;
  for(const ext of data||[])try{await reconcileRecoveryXero(db,ext.subscriber_id,ext.id);reconciled++}catch{review++}
  return res.json({ok:true,reconciled,review});
 }catch{return res.status(500).json({ok:false,error:"Accounting processing failed"})}
}
