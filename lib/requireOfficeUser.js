import { getSupabaseAdmin } from "./supabaseAdmin";
import { authorizeOfficeRequest } from "./officeAccess.mjs";
import { authorizeOperationalOffice } from "./subscriptionEntitlement.mjs";

// Billing recovery is an explicit server-side option, never a request parameter.
// Legacy callers pass res and expect a response on authorization failure.
export async function requireOfficeUser(req, options = {}) {
  const res = typeof options?.status === "function" ? options : null;
  let auth;
  try {
    auth = await authorizeOperationalOffice(req,getSupabaseAdmin(),authorizeOfficeRequest,
      {billingRecovery:!res && options?.billingRecovery === true});
  } catch { auth={ok:false,status:503,error:"Could not verify access"}; }
  if(!auth.ok && res) res.status(auth.status || 401).json({ok:false,error:auth.error});
  return auth;
}
