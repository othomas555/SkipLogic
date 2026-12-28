import { exchangeCodeForToken,fetchConnections,saveXeroConnection,getXeroConnection } from "../../../lib/xeroOAuth";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { checkSubscriberEntitlement } from "../../../lib/subscriptionEntitlement.mjs";
import { verifyState,readCookies,oauthCookie,canManageXero,chooseOrganisation } from "../../../lib/xeroConnectionSecurity.mjs";

async function verifyOwner(state) {
  const db=getSupabaseAdmin();
  const {data:profile,error}=await db.from("profiles").select("id,subscriber_id,role,is_active").eq("id",state.userId).maybeSingle();
  if(error||profile?.id!==state.userId||profile.subscriber_id!==state.subscriberId||profile.is_active!==true||!canManageXero({ok:true,profile})) return false;
  return (await checkSubscriberEntitlement(db,state.subscriberId)).ok===true;
}

export default async function handler(req,res) {
  if(req.method!=="GET") return res.status(405).send("Method not allowed");
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Set-Cookie",[oauthCookie("sl_xero_state","",0),oauthCookie("sl_xero_verifier","",0)]);
  const cookies=readCookies(req.headers?.cookie);
  const state=verifyState(req.query?.state,cookies.sl_xero_state,cookies.sl_xero_verifier,process.env.XERO_CLIENT_SECRET);
  const failure=()=>res.redirect(303,"/app/settings?xero=connection_failed");
  if(!state||typeof req.query?.code!=="string"||!req.query.code) return failure();
  try {
    if(!await verifyOwner(state)) return failure();
    const existing=await getXeroConnection(state.subscriberId);
    if((existing?.connection_revision??null)!==state.revision) return failure();
    if(existing?.refresh_lease_until && Date.parse(existing.refresh_lease_until)>Date.now()) return failure();
    const tok=await exchangeCodeForToken({code:req.query.code,codeVerifier:cookies.sl_xero_verifier});
    const tenants=await fetchConnections(tok.access_token);
    const tenantId=chooseOrganisation(tenants,existing?.tenant_id);
    if(!await verifyOwner(state)) return failure();
    await saveXeroConnection({subscriberId:state.subscriberId,tenantId,tenants,accessToken:tok.access_token,
      refreshToken:tok.refresh_token,expiresAtIso:new Date(Date.now()+Number(tok.expires_in)*1000).toISOString(),
      expectedRevision:state.revision});
    return res.redirect(303,tenantId?"/app/settings?xero=connected":"/app/settings?xero=choose_org");
  } catch {
    return failure();
  }
}
