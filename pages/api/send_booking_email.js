import {getSupabaseAdmin} from "../../lib/supabaseAdmin";
import {requireOfficeUser} from "../../lib/requireOfficeUser";
import {dispatchBookingEmail} from "../../lib/bookingEmailDispatch";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({ok:false,error:"Method not allowed"});
  const auth=await requireOfficeUser(req);
  if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
  try {
    const body=req.body && typeof req.body==="object" ? req.body : {};
    const result=await dispatchBookingEmail({supabase:getSupabaseAdmin(),subscriberId:auth.subscriber_id,body});
    return res.status(result.notFound?404:200).json(result);
  } catch(err) {
    console.error("Booking email dispatch failed",err?.name);
    return res.status(503).json({ok:false,error:"Failed to send booking email"});
  }
}
