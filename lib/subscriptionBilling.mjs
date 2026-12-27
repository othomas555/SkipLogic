// Stripe platform subscriptions only. Never trust a client-supplied customer or tenant.
export const BILLING_COLUMNS = "id,stripe_customer_id,stripe_subscription_id,stripe_price_id,plan_variant_id,subscription_status,trial_ends_at,grace_ends_at,locked_at";
const TERMINAL = new Set(["canceled","incomplete_expired"]);
const KNOWN = new Set(["active","trialing","past_due","unpaid","canceled","incomplete","incomplete_expired","paused"]);
const LOCKED = new Set(["canceled","unpaid","incomplete_expired","paused"]);
const GRACE = 7 * 86400000;
export class BillingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function billingRole(auth) { return auth?.ok === true && ["owner","platform_admin"].includes(auth.profile?.role); }
export function stripeId(value) { return typeof value === "string" ? value : value?.id || null; }
export function billingOrigin(env = process.env) {
  const raw = env.SKIPLOGIC_BILLING_ORIGIN || "https://skip-logic.app";
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new BillingError(503,"Billing is temporarily unavailable");
  return url.origin;
}
export async function getSubscriber(supabase, id) {
  const { data,error } = await supabase.from("subscribers").select(BILLING_COLUMNS).eq("id",id).single();
  if (error || !data) throw new BillingError(503,"Could not load billing account");
  return data;
}
export async function subscriberForCustomer(supabase, customer) {
  const {data,error} = await supabase.from("subscribers").select(BILLING_COLUMNS).eq("stripe_customer_id",customer).maybeSingle();
  if (error) throw new BillingError(503,"Could not verify Stripe customer association");
  return data;
}
export async function verifyCustomer(supabase,stripe,row) {
  const customer = row.stripe_customer_id;
  if (!customer) throw new BillingError(404,"No Stripe customer linked");
  const linked = await subscriberForCustomer(supabase,customer);
  if (linked?.id !== row.id) throw new BillingError(409,"Stripe customer association requires review");
  const remote = await stripe.customers.retrieve(customer);
  if (remote.deleted || remote.id !== customer || (remote.metadata?.subscriber_id && remote.metadata.subscriber_id !== row.id))
    throw new BillingError(409,"Stripe customer association requires review");
  return remote;
}
async function listSubscriptions(stripe, customer) {
  const result = await stripe.subscriptions.list({customer,status:"all",limit:100});
  if (result.has_more || !Array.isArray(result.data)) throw new BillingError(409,"Subscription history requires review");
  if (result.data.some(s=>stripeId(s.customer)!==customer || !KNOWN.has(s.status)))
    throw new BillingError(409,"Subscription history requires review");
  return result.data;
}
export function chooseSubscription(subscriptions, row, plans) {
  const mapped = subscriptions.map(s=>{
    if (s.metadata?.subscriber_id && s.metadata.subscriber_id !== row.id)
      throw new BillingError(409,"Subscription association requires review");
    const items = s.items?.data || [];
    const matches = items.map(i=>plans.find(p=>p.stripe_price_id===stripeId(i.price))).filter(Boolean);
    if (matches.length!==1 || s.items?.has_more) {
      if (!TERMINAL.has(s.status) || s.id===row.stripe_subscription_id)
        throw new BillingError(409,"Subscription price requires review");
      return null;
    }
    return {subscription:s,plan:matches[0]};
  }).filter(Boolean);
  const live = mapped.filter(x=>!TERMINAL.has(x.subscription.status));
  if (live.length>1) throw new BillingError(409,"Multiple subscriptions require billing support");
  if (live.length===1) return live[0];
  return mapped.sort((a,b)=>b.subscription.created-a.subscription.created)[0] || null;
}
export function subscriptionPatch(row, selection, now = Date.now()) {
  const {subscription:s,plan}=selection, status=s.status;
  const same = !row.stripe_subscription_id || row.stripe_subscription_id===s.id;
  const samePastDue = same && row.subscription_status==="past_due" && row.grace_ends_at;
  const iso = new Date(now).toISOString();
  return {
    stripe_subscription_id:s.id,stripe_price_id:plan.stripe_price_id,plan_variant_id:plan.id,
    subscription_status:status,
    trial_ends_at:s.trial_end ? new Date(s.trial_end*1000).toISOString() : null,
    grace_ends_at:status==="past_due" ? (samePastDue ? row.grace_ends_at : new Date(now+GRACE).toISOString()) : null,
    locked_at:LOCKED.has(status) ? (same && row.locked_at ? row.locked_at : iso)
      : (row.locked_at && !LOCKED.has(row.subscription_status) ? row.locked_at : null)
  };
}
// Compare the billing snapshot, not the webhook payload. Retry if another delivery changed it.
export async function reconcileSubscription(supabase,stripe,subscriberId,expectedCustomer=null) {
  for (let attempt=0;attempt<3;attempt++) {
    const row=await getSubscriber(supabase,subscriberId);
    if (expectedCustomer && row.stripe_customer_id!==expectedCustomer) throw new BillingError(409,"Stripe association changed");
    await verifyCustomer(supabase,stripe,row);
    const subscriptions=await listSubscriptions(stripe,row.stripe_customer_id);
    const {data:plans,error}=await supabase.from("plan_variants").select("id,stripe_price_id");
    if(error) throw new BillingError(503,"Could not load billing plans");
    const selected=chooseSubscription(subscriptions,row,plans || []);
    if(!selected) return null;
    const patch=subscriptionPatch(row,selected);
    let q=supabase.from("subscribers").update(patch).eq("id",row.id).eq("stripe_customer_id",row.stripe_customer_id);
    for(const k of ["stripe_subscription_id","stripe_price_id","plan_variant_id","subscription_status","trial_ends_at","grace_ends_at","locked_at"])
      q=row[k]==null ? q.is(k,null) : q.eq(k,row[k]);
    const {data,error:updateError}=await q.select("id").maybeSingle();
    if(updateError) throw new BillingError(503,"Could not record subscription");
    if(data) return {status:patch.subscription_status,subscription_id:patch.stripe_subscription_id};
  }
  throw new BillingError(503,"Subscription changed during synchronization; retry");
}
export function subscriptionEventCustomer(event) {
  if(event.account) return null; // Connect events are not SaaS subscription events.
  const o=event.data?.object;
  if (!o) return null;
  if(event.type==="checkout.session.completed" || event.type==="checkout.session.async_payment_succeeded")
    return o.mode==="subscription" && stripeId(o.subscription) ? stripeId(o.customer) : null;
  if(["customer.subscription.created","customer.subscription.updated","customer.subscription.deleted","customer.subscription.paused","customer.subscription.resumed"].includes(event.type))
    return stripeId(o.customer);
  if(["invoice.payment_failed","invoice.payment_succeeded","invoice.paid"].includes(event.type))
    return stripeId(o.subscription || o.parent?.subscription_details?.subscription) ? stripeId(o.customer) : null;
  return null;
}
export async function reconcileEvent(supabase,stripe,event) {
  const customer=subscriptionEventCustomer(event);
  if(!customer) return {ignored:true};
  const row=await subscriberForCustomer(supabase,customer);
  if(!row) return {ignored:true};
  const result=await reconcileSubscription(supabase,stripe,row.id,customer);
  return result || {ignored:true};
}
export async function beginCheckout(supabase,stripe,auth,planId,origin) {
  if(!billingRole(auth)) throw new BillingError(403,"Company owner access required");
  if(typeof planId!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(planId))
    throw new BillingError(400,"Choose a valid plan");
  let row=await getSubscriber(supabase,auth.subscriber_id);
  const {data:plan,error}=await supabase.from("plan_variants").select("id,stripe_price_id,is_active").eq("id",planId).maybeSingle();
  if(error) throw new BillingError(503,"Could not load plan");
  if(!plan?.is_active || !plan.stripe_price_id) throw new BillingError(400,"Plan is unavailable");
  if(!row.stripe_customer_id) {
    // Stable request body and key across owner double-clicks; never overwrite an existing association.
    const created=await stripe.customers.create({metadata:{subscriber_id:row.id}}, {idempotencyKey:"skiplogic-customer-v1:"+row.id});
    const {error:writeError}=await supabase.from("subscribers").update({stripe_customer_id:created.id}).eq("id",row.id).is("stripe_customer_id",null);
    if(writeError) throw new BillingError(503,"Could not link customer; retry");
    row=await getSubscriber(supabase,row.id);
    if(row.stripe_customer_id!==created.id) throw new BillingError(409,"Stripe customer association requires review");
  }
  await verifyCustomer(supabase,stripe,row);
  const customer=row.stripe_customer_id;
  // The latest session gives a stable attempt key for concurrent requests; open sessions are reused.
  const sessions=await stripe.checkout.sessions.list({customer,limit:100});
  if(sessions.has_more || !Array.isArray(sessions.data)) throw new BillingError(409,"Checkout history requires billing support");
  const history=sessions.data.filter(s=>s.mode==="subscription");
  const open=history.filter(s=>s.status==="open");
  const subscriptions=await listSubscriptions(stripe,customer);
  if(subscriptions.some(s=>!TERMINAL.has(s.status)))
    throw new BillingError(409,"You already have a subscription. Manage billing instead.");
  if(open.length>1) throw new BillingError(409,"Multiple checkout sessions require billing support");
  if(open.length===1) {
    const s=open[0];
    if(s.metadata?.subscriber_id!==row.id || s.metadata?.plan_variant_id!==plan.id || !s.url)
      throw new BillingError(409,"A checkout is already open. Complete it or wait for it to expire.");
    return s.url;
  }
  // First subscription only. Returning/cancelled subscribers do not receive repeated trials.
  const trial=!subscriptions.length && !row.stripe_subscription_id && !row.trial_ends_at
    && !["active","trialing","canceled","past_due","unpaid","paused"].includes(row.subscription_status);
  const metadata={subscriber_id:row.id,plan_variant_id:plan.id};
  const session=await stripe.checkout.sessions.create({
    mode:"subscription",customer,line_items:[{price:plan.stripe_price_id,quantity:1}],
    metadata,client_reference_id:row.id,
    subscription_data:{metadata,...(trial?{trial_period_days:30}:{})},
    payment_method_collection:"always",allow_promotion_codes:true,
    success_url:origin+"/app/settings/subscription?checkout=success",
    cancel_url:origin+"/app/settings/subscription?checkout=cancel"
  },{idempotencyKey:"skiplogic-checkout-v1:"+row.id+":"+(history[0]?.id || "first")});
  if(!session.url) throw new BillingError(503,"Checkout is temporarily unavailable");
  return session.url;
}
