import Stripe from "stripe";
import {canManageConnect,connectReady,isStripeManaged} from "../../../lib/stripeConnectAccess.mjs";
import {requireOfficeUser} from "../../../lib/requireOfficeUser";
import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
export default async function handler(req,res){
 if(req.method!=="GET")return res.status(405).json({ok:false,error:"Method not allowed"});
 try{
  const auth=await requireOfficeUser(req);
  if(!auth.ok)return res.status(auth.status||401).json({ok:false,error:auth.error});
  const db=getSupabaseAdmin();
  const {data,error}=await db.from("subscribers").select("stripe_connect_account_id").eq("id",auth.subscriber_id).single();
  if(error)throw error;
  if(!data.stripe_connect_account_id)return res.json({ok:true,connected:false,ready:false,can_manage:canManageConnect(auth)});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);
  const account=await stripe.accounts.retrieve(data.stripe_connect_account_id);
  return res.json({ok:true,connected:true,ready:connectReady(account,data.stripe_connect_account_id),supported:isStripeManaged(account,data.stripe_connect_account_id),can_manage:canManageConnect(auth),details_submitted:!!account.details_submitted});
 }catch(e){return res.status(500).json({ok:false,error:"Unable to check payment status"})}
}
