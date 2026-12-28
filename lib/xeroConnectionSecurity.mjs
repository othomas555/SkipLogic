import {createHmac, createHash, randomBytes, timingSafeEqual} from "node:crypto";

export const canManageXero = auth => auth?.ok === true && ["owner","platform_admin"].includes(auth?.profile?.role);
export const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const makeVerifier = () => randomBytes(64).toString("base64url");
export const makeChallenge = verifier => createHash("sha256").update(verifier).digest("base64url");
const lifetime = 600_000;
function signature(payload, secret) {
  if (!secret) throw Error("Xero OAuth is not configured");
  return createHmac("sha256",secret).update("skiplogic-xero-state-v1:"+payload).digest();
}
export function issueState({subscriberId,userId,revision,verifier},secret,now=Date.now()) {
  if (!uuid(subscriberId)||!uuid(userId)||(revision!==null&&!uuid(revision))) throw Error("Invalid Xero authority");
  const data={subscriberId,userId,revision,challenge:makeChallenge(verifier),nonce:randomBytes(32).toString("base64url"),expires:now+lifetime};
  const payload=Buffer.from(JSON.stringify(data)).toString("base64url");
  return payload+"."+signature(payload,secret).toString("base64url");
}
export function verifyState(state,cookie,verifier,secret,now=Date.now()) {
  if (typeof state!=="string"||state.length>2048||state!==cookie||typeof verifier!=="string"||!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) return null;
  try {
    const parts=state.split(".");
    if(parts.length!==2) return null;
    const expected=signature(parts[0],secret), supplied=Buffer.from(parts[1],"base64url");
    if (expected.length!==supplied.length||!timingSafeEqual(expected,supplied)) return null;
    const d=JSON.parse(Buffer.from(parts[0],"base64url").toString());
    if (!uuid(d.subscriberId)||!uuid(d.userId)||(d.revision!==null&&!uuid(d.revision))||!Number.isFinite(d.expires)||d.expires<=now||d.expires>now+lifetime||d.challenge!==makeChallenge(verifier)) return null;
    return d;
  } catch {return null;}
}
export function oauthCookie(name,value,maxAge=600) {
  return name+"="+encodeURIComponent(value)+"; Path=/api/xero/callback; HttpOnly; Secure; SameSite=Lax; Max-Age="+maxAge;
}
export function readCookies(raw) {
  const out=Object.create(null);
  for (const part of String(raw||"").split(";")) {
    const i=part.indexOf("=");
    if(i<0) continue;
    const k=part.slice(0,i).trim();
    if(Object.hasOwn(out,k)) {out[k]=null;continue;}
    try {out[k]=decodeURIComponent(part.slice(i+1).trim());} catch {out[k]=null;}
  }
  return out;
}
// Token comes directly from Xero's TLS token endpoint; this claim is only used
// as a filter on Xero's own authenticated connections endpoint, not as app auth.
export function authenticationEventId(accessToken) {
  try {
    const d=JSON.parse(Buffer.from(accessToken.split(".")[1],"base64url").toString());
    if(uuid(d.authentication_event_id)) return d.authentication_event_id;
  }catch{}
  throw Error("Xero did not identify the newly authorised organisations");
}
export function organisationChoices(rows) {
  if(!Array.isArray(rows)) return [];
  return Array.from(new Map(rows.filter(t=>uuid(t?.tenantId)&&t.tenantType==="ORGANISATION").map(t=>[t.tenantId,{tenantId:t.tenantId,tenantName:String(t.tenantName||t.tenantId).slice(0,250)}])).values());
}
export function chooseOrganisation(choices, previousId) {
  if(!choices.length) throw Error("No Xero organisation was authorised");
  if(previousId) {
    if(!choices.some(t=>t.tenantId===previousId)) throw Error("Reconnect the previously selected Xero organisation");
    return previousId;
  }
  return choices.length===1?choices[0].tenantId:null;
}
