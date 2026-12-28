import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { getXeroConnection,noActiveLease } from "../../../lib/xeroOAuth";
import { canManageXero,uuid } from "../../../lib/xeroConnectionSecurity.mjs";
import {randomUUID} from "node:crypto";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({ok:false,error:"Method not allowed"});
  const auth=await requireOfficeUser(req);
  if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
  if(!canManageXero(auth)) return res.status(403).json({ok:false,error:"Company owner required"});
  const tenantId=req.body?.tenant_id;
  if(!uuid(tenantId)) return res.status(400).json({ok:false,error:"Select a valid organisation"});
  try {
    const row=await getXeroConnection(auth.subscriber_id);
    if(!row) return res.status(400).json({ok:false,error:"Xero not connected"});
    if(row.tenant_id===tenantId) return res.json({ok:true,tenant_id:tenantId});
    if(row.tenant_id) return res.status(409).json({ok:false,error:"An organisation is already selected. Review accounting links before changing it."});
    if(!Array.isArray(row.tenants)||!row.tenants.some(t=>t.tenantId===tenantId)) return res.status(400).json({ok:false,error:"Organisation not authorised in this connection"});
    const {data,error}=await noActiveLease(getSupabaseAdmin().from("xero_connections").update({tenant_id:tenantId,
      connection_revision:randomUUID(),updated_at:new Date().toISOString()}).eq("subscriber_id",auth.subscriber_id)
      .eq("connection_revision",row.connection_revision).is("tenant_id",null)).select("id").maybeSingle();
    if(error?.code==="23505") return res.status(409).json({ok:false,error:"Organisation already connected to another workspace"});
    if(error||!data) return res.status(409).json({ok:false,error:"Connection changed; refresh and try again"});
    return res.json({ok:true,tenant_id:tenantId});
  }catch{return res.status(500).json({ok:false,error:"Could not save organisation"});}
}
