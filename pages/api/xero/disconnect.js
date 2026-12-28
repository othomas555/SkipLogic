import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { canManageXero } from "../../../lib/xeroConnectionSecurity.mjs";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({ok:false,error:"Method not allowed"});
  const auth=await requireOfficeUser(req,{billingRecovery:true});
  if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
  if(!canManageXero(auth)) return res.status(403).json({ok:false,error:"Company owner required"});
  const {error}=await getSupabaseAdmin().from("xero_connections").delete().eq("subscriber_id",auth.subscriber_id);
  if(error) return res.status(500).json({ok:false,error:"Failed to disconnect"});
  return res.json({ok:true});
}
