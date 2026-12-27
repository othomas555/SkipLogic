import Stripe from "stripe";
import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { billingRole,reconcileSubscription,BillingError } from "../../../lib/subscriptionBilling.mjs";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({error:"Method not allowed"});
  try {
    const auth=await requireOfficeUser(req, { billingRecovery: true });
    if(!auth.ok) return res.status(401).json({error:"Not authenticated"});
    if(!billingRole(auth)) return res.status(403).json({error:"Company owner access required"});
    const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:"2024-06-20"});
    const result=await reconcileSubscription(getSupabaseAdmin(),stripe,auth.subscriber_id);
    if(!result) return res.status(404).json({error:"No matching subscription found"});
    return res.status(200).json({ok:true,...result});
  } catch(err) {
    if(err instanceof BillingError) return res.status(err.status).json({error:err.message});
    console.error("Subscription sync failed",err?.type || err?.name);
    return res.status(503).json({error:"Subscription sync temporarily unavailable"});
  }
}
