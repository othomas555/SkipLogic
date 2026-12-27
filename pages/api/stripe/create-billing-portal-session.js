import Stripe from "stripe";
import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { billingRole,billingOrigin,getSubscriber,verifyCustomer,BillingError } from "../../../lib/subscriptionBilling.mjs";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({error:"Method not allowed"});
  try {
    const auth=await requireOfficeUser(req, { billingRecovery: true });
    if(!auth.ok) return res.status(401).json({error:"Not authenticated"});
    if(!billingRole(auth)) return res.status(403).json({error:"Company owner access required"});
    const supabase=getSupabaseAdmin(),stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:"2024-06-20"});
    const row=await getSubscriber(supabase,auth.subscriber_id);
    await verifyCustomer(supabase,stripe,row);
    const session=await stripe.billingPortal.sessions.create({customer:row.stripe_customer_id,return_url:billingOrigin()+"/app/settings/subscription"});
    return res.status(200).json({ok:true,url:session.url});
  }catch(err){
    if(err instanceof BillingError) return res.status(err.status).json({error:err.message});
    console.error("Billing portal failed",err?.type || err?.name);
    return res.status(503).json({error:"Billing portal temporarily unavailable"});
  }
}
