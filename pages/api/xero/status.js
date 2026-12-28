import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getXeroConnection } from "../../../lib/xeroOAuth";
import { canManageXero } from "../../../lib/xeroConnectionSecurity.mjs";
export default async function handler(req,res) {
  if(req.method!=="GET") return res.status(405).json({ok:false,error:"Method not allowed"});
  res.setHeader("Cache-Control","no-store");
  const auth=await requireOfficeUser(req,{billingRecovery:true});
  if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
  try {
    const row=await getXeroConnection(auth.subscriber_id);
    const canManage=canManageXero(auth);
    if(!row) return res.json({ok:true,connected:false,can_manage:canManage});
    const tenants=(Array.isArray(row.tenants)?row.tenants:[]).filter(t=>t?.tenantId && (canManage||t.tenantId===row.tenant_id))
      .map(t=>({tenantId:t.tenantId,tenantName:t.tenantName||t.tenantId}));
    // Reading status must not make a provider call, rotate tokens or report
    // expiry of an access token as disconnection; refresh on actual use.
    return res.json({ok:true,connected:true,can_manage:canManage,tenant_id:row.tenant_id,tenants,expires_at:row.expires_at});
  }catch{return res.status(500).json({ok:false,error:"Could not load Xero status"});}
}
