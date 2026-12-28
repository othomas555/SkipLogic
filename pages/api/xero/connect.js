import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getXeroConnection,buildAuthorizeUrl } from "../../../lib/xeroOAuth";
import { canManageXero,makeVerifier,makeChallenge,issueState,oauthCookie } from "../../../lib/xeroConnectionSecurity.mjs";

export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({ok:false,error:"Method not allowed"});
  res.setHeader("Cache-Control","no-store");
  const auth=await requireOfficeUser(req);
  if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
  if(!canManageXero(auth)) return res.status(403).json({ok:false,error:"Company owner required"});
  try {
    const existing=await getXeroConnection(auth.subscriber_id);
    const verifier=makeVerifier();
    const state=issueState({subscriberId:auth.subscriber_id,userId:auth.user.id,revision:existing?.connection_revision??null,verifier},process.env.XERO_CLIENT_SECRET);
    const url=buildAuthorizeUrl({state,codeChallenge:makeChallenge(verifier)});
    res.setHeader("Set-Cookie",[oauthCookie("sl_xero_state",state),oauthCookie("sl_xero_verifier",verifier)]);
    return res.json({ok:true,url});
  } catch {
    return res.status(500).json({ok:false,error:"Could not start Xero connection"});
  }
}
