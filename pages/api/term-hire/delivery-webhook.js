import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {verifyDelivery} from "../../../lib/resendDelivery.mjs";
export const config={api:{bodyParser:false}};
export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).end();
 const chunks=[];let length=0;for await(const chunk of req){length+=chunk.length;if(length>1000000)return res.status(413).end();chunks.push(Buffer.from(chunk))}
 const event=verifyDelivery(Buffer.concat(chunks),req.headers,process.env.RESEND_WEBHOOK_SECRET);
 if(!event)return res.status(400).end();
 if(!["email.delivered","email.bounced","email.failed","email.complained","email.suppressed"].includes(event.type))return res.json({ok:true});
 if(typeof event.data?.email_id!=="string")return res.status(400).end();
 const db=getSupabaseAdmin();
 const {data:row,error}=await db.from("email_outbox").select("id,to_email,recovery_delivered_at,recovery_failed_at").eq("provider","resend").eq("provider_message_id",event.data.email_id).not("recovery_cycle","is",null).maybeSingle();
 if(error)return res.status(500).end();
 // Provider webhook may beat persistence of the send response; retry unknown IDs.
 if(!row)return res.status(503).end();
 const recipients=Array.isArray(event.data.to)?event.data.to:[event.data.to];
 if(!recipients.some(v=>String(v||"").trim().toLowerCase()===String(row.to_email).trim().toLowerCase()))return res.json({ok:true});
 const delivered=event.type==="email.delivered";
 // Use receipt time, not an untrusted/backdated event time, for the minimum grace period.
 const field=delivered?"recovery_delivered_at":"recovery_failed_at";
 const {error:writeError}=await db.from("email_outbox").update({[field]:new Date().toISOString()}).eq("id",row.id).is(field,null);
 if(writeError)return res.status(500).end();
 return res.json({ok:true});
}
