import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {requireOfficeUser} from "../../../lib/requireOfficeUser";
import {reconcileRecoveryXero} from "../../../lib/termHireXero";
export default async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="POST")return res.status(405).json({ok:false,error:"Method not allowed"});
 const auth=await requireOfficeUser(req);if(!auth.ok)return res.status(auth.status||401).json({ok:false,error:auth.error});
 if(!["owner","platform_admin"].includes(auth.profile?.role))return res.status(403).json({ok:false,error:"Company owner required"});
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true"||process.env.TERM_HIRE_XERO_ENABLED!=="true")return res.status(503).json({ok:false,error:"Accounting reconciliation is paused"});
 if(typeof req.body?.extension_id!=="string")return res.status(400).json({ok:false,error:"Extension required"});
 try{const result=await reconcileRecoveryXero(getSupabaseAdmin(),auth.subscriber_id,req.body.extension_id);return res.json({ok:true,...result})}
 catch(e){return res.status(409).json({ok:false,error:"Xero reconciliation requires review. See the payment status in Term Hire."})}
}
