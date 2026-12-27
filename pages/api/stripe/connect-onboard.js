import Stripe from "stripe";
import { canManageConnect, isStripeManaged } from "../../../lib/stripeConnectAccess.mjs";
import { requireOfficeUser } from "../../../lib/requireOfficeUser";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";

export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).json({ok:false,error:"Method not allowed"});
 try{
  const auth=await requireOfficeUser(req);
  if(!auth.ok)return res.status(auth.status||401).json({ok:false,error:auth.error});
  if(!canManageConnect(auth))return res.status(403).json({ok:false,error:"Company owner access required"});
  if(!process.env.STRIPE_SECRET_KEY)throw Error("Stripe is not configured");
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);
  const db=getSupabaseAdmin();
  const {data:sub,error}=await db.from("subscribers").select("id,company_name,stripe_connect_account_id").eq("id",auth.subscriber_id).single();
  if(error)throw error;
  let accountId=sub.stripe_connect_account_id;
  if(!accountId){
   // Keep the request body stable for repeated and concurrent onboarding calls.
   const account=await stripe.accounts.create({type:"standard",country:"GB",metadata:{subscriber_id:sub.id}}, {idempotencyKey:"skiplogic-connect-standard-v1:"+sub.id});
   if(!isStripeManaged(account,account.id))return res.status(409).json({ok:false,error:"Unsupported payment account. Contact support."});
   accountId=account.id;
   const {data:saved,error:saveError}=await db.from("subscribers").update({stripe_connect_account_id:accountId}).eq("id",sub.id).is("stripe_connect_account_id",null).select("stripe_connect_account_id").maybeSingle();
   if(saveError)throw saveError;
   if(!saved){
    const {data:current,error:readError}=await db.from("subscribers").select("stripe_connect_account_id").eq("id",sub.id).single();
    if(readError)throw readError;
    if(current?.stripe_connect_account_id!==accountId)return res.status(409).json({ok:false,error:"Another account was linked. Refresh payment settings."});
   }
  }
  // Standard accounts are Stripe-managed: confirm we have not linked a platform-liable account.
  const linkedAccount=await stripe.accounts.retrieve(accountId);
  if(!isStripeManaged(linkedAccount,accountId)){
    return res.status(409).json({ok:false,error:"This account assigns payment losses to SkipLogic. Please contact support before proceeding."});
  }
  const origin=new URL(process.env.NEXT_PUBLIC_SITE_URL||"https://skip-logic.app").origin;
  const link=await stripe.accountLinks.create({account:accountId,refresh_url:origin+"/app/settings/online-booking?stripe=refresh",return_url:origin+"/app/settings/online-booking?stripe=return",type:"account_onboarding"});
  return res.json({ok:true,url:link.url});
 }catch(e){return res.status(500).json({ok:false,error:"Unable to start Stripe onboarding"})}
}
