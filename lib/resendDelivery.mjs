import {createHmac,timingSafeEqual} from "node:crypto";
export function verifyDelivery(raw,headers,secret,now=Date.now()){
 const id=headers["svix-id"],ts=headers["svix-timestamp"],sig=headers["svix-signature"];
 if(typeof id!=="string"||typeof ts!=="string"||typeof sig!=="string"||!secret?.startsWith("whsec_")||!/^\d+$/.test(ts)||Math.abs(now/1000-Number(ts))>300)return null;
 const expected=createHmac("sha256",Buffer.from(secret.slice(6),"base64")).update(id+"."+ts+".").update(raw).digest();
 if(!sig.split(" ").some(part=>{const [v,s]=part.split(",");if(v!=="v1"||!s)return false;const bytes=Buffer.from(s,"base64");return bytes.length===expected.length&&timingSafeEqual(bytes,expected)}))return null;
 try{return JSON.parse(raw.toString("utf8"))}catch{return null}
}
