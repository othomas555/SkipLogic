// Common operational entitlement; billing recovery and paid customer fulfilment are separate.
export const BILLING_ENTITLEMENT_COLUMNS = "id,subscription_status,trial_ends_at,grace_ends_at,locked_at";
function future(value, now) {
  if (!value || typeof value !== "string") return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > now;
}
export function subscriptionAllowsOperations(row, now = Date.now()) {
  if (!row || row.locked_at || !Number.isFinite(now)) return false;
  switch (row.subscription_status) {
    case "active": return true;
    case "trialing": return future(row.trial_ends_at, now);
    case "past_due": return future(row.grace_ends_at, now);
    default: return false;
  }
}
export async function checkSubscriberEntitlement(supabase, subscriberId) {
  if (!subscriberId) return {ok:false,status:403,error:"No company workspace"};
  try {
    const {data,error}=await supabase.from("subscribers").select(BILLING_ENTITLEMENT_COLUMNS).eq("id",subscriberId).maybeSingle();
    if(error || !data || data.id!==subscriberId) return {ok:false,status:503,error:"Could not verify subscription"};
    if(!subscriptionAllowsOperations(data)) return {ok:false,status:402,error:"An active subscription is required. Please manage your billing."};
    return {ok:true};
  } catch {
    return {ok:false,status:503,error:"Could not verify subscription"};
  }
}
export async function authorizeOperationalOffice(req,supabase,authorizeOffice,{billingRecovery=false}={}) {
  const auth=await authorizeOffice(req,supabase);
  if(!auth.ok || billingRecovery) return auth;
  const entitlement=await checkSubscriberEntitlement(supabase,auth.subscriber_id);
  return entitlement.ok ? auth : entitlement;
}
