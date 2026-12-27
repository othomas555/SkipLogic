import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
import {verifyDelivery} from "../../../lib/resendDelivery.mjs";
export const config={api:{bodyParser:false}};
export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).end();
 const chunks=[];let length=0;for await(const chunk of req){length+=chunk.length;if(length>1000000)return res.status(413).end();chunks.push(Buffer.from(chunk))}
 const event=verifyDelivery(Buffer.concat(chunks),req.headers,process.env.RESEND_WEBHOOK_SECRET);
 if(!event)return res.status(400).end();
 if(!["email.delivered","email.bounced","email.failed","email.complained","email.suppressed"].includes(event.type))return res.json({ok:true});
 // Ignore other messages sharing the provider account (booking, WTN, password reset, etc.).
 const tags=event.data?.tags||{};
 if(tags.skiplogic_flow!=="term_hire_recovery")return res.json({ok:true,ignored:true});
 if(typeof event.data?.email_id!=="string"||typeof tags.outbox_id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tags.outbox_id))return res.status(400).end();
 const db=getSupabaseAdmin();
 const {data:row,error}=await db.from("email_outbox").select("id,to_email,provider_message_id,recovery_claimed_at,recovery_delivered_at,recovery_failed_at").eq("provider","resend").eq("id",tags.outbox_id).not("recovery_cycle","is",null).maybeSingle();
 if(error)return res.status(500).end();
 // The signed tag correlates an event even if it arrives before dispatch stores the response.
 if(!row)return res.status(503).end();
 if(!row.recovery_claimed_at||(row.provider_message_id&&row.provider_message_id!==event.data.email_id))return res.status(409).end();
 const recipients=Array.isArray(event.data.to)?event.data.to:[event.data.to];
 if(!recipients.some(v=>String(v||"").trim().toLowerCase()===String(row.to_email).trim().toLowerCase()))return res.json({ok:true});
 const delivered=event.type==="email.delivered";
 // Use receipt time, not an untrusted/backdated event time, for the minimum grace period.
 const field=delivered?"recovery_delivered_at":"recovery_failed_at";
 if(row[field])return res.json({ok:true,duplicate:true});
 let q=db.from("email_outbox").update({[field]:new Date().toISOString(),provider_message_id:event.data.email_id}).eq("id",row.id).is(field,null);
 q=row.provider_message_id?q.eq("provider_message_id",event.data.email_id):q.is("provider_message_id",null);
 const {data:updated,error:writeError}=await q.select("id").maybeSingle();
 if(writeError)return res.status(500).end();
 if(!updated)return res.status(503).end();
 return res.json({ok:true});
}
