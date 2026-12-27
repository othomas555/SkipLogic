import Stripe from "stripe";
import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { beginCheckout, billingOrigin, BillingError } from "../../../lib/subscriptionBilling.mjs";
export default async function handler(req,res) {
  if(req.method!=="POST") return res.status(405).json({error:"Method not allowed"});
  try {
    const auth=await requireOfficeUser(req, { billingRecovery: true });
    if(!auth.ok) return res.status(401).json({error:"Not authenticated"});
    const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:"2024-06-20"});
    const url=await beginCheckout(getSupabaseAdmin(),stripe,auth,req.body?.plan_variant_id,billingOrigin());
    return res.status(200).json({ok:true,url});
  } catch(err) {
    if(err instanceof BillingError) return res.status(err.status).json({error:err.message});
    if(err?.type==="StripeIdempotencyError") return res.status(409).json({error:"A checkout is already being prepared. Please retry."});
    console.error("Subscription checkout failed",err?.type || err?.name);
    return res.status(503).json({error:"Checkout temporarily unavailable"});
  }
}
