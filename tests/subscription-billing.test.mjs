import test from "node:test";
import assert from "node:assert/strict";
import {billingRole,billingOrigin,chooseSubscription,subscriptionPatch,subscriptionEventCustomer,beginCheckout,reconcileSubscription,reconcileEvent} from "../lib/subscriptionBilling.mjs";
const id="10000000-0000-0000-0000-000000000001";
const pid="20000000-0000-0000-0000-000000000001";
const plan={id:pid,stripe_price_id:"price_skip",is_active:true};
const base={id,stripe_customer_id:"cus_skip",stripe_subscription_id:null,stripe_price_id:null,plan_variant_id:null,subscription_status:"incomplete",trial_ends_at:null,grace_ends_at:null,locked_at:null};
const owner={ok:true,profile:{role:"owner"},subscriber_id:id};
const sub=(status="active",over={})=>({id:"sub_skip",customer:"cus_skip",status,created:1,trial_end:null,metadata:{subscriber_id:id},items:{data:[{price:{id:"price_skip"}}]},...over});
function fixture({row={},subscriptions=[],sessions=[],remote={},race=false}={}) {
  const db={...base,...row}, calls=[];
  let supabase={from(table){
    let filters=[],patch=null,selected=false;
    const query={
      select(){selected=true;return query},eq(k,v){filters.push([k,v]);return query},is(k,v){filters.push([k,v]);return query},
      update(v){patch=v;calls.push(["patch",v]);return query},
      async execute(multi){
        let data=(table==="subscribers"?[db]:[plan]).filter(o=>filters.every(([k,v])=>o[k]===v));
        if(patch && race){race=false;db.subscription_status="trialing";return {data:null,error:null}}
        if(patch) data.forEach(o=>Object.assign(o,patch));
        return {data:multi?data:data[0]||null,error:null};
      },single(){return query.execute(false)},maybeSingle(){return query.execute(false)},then(resolve,reject){return query.execute(true).then(resolve,reject)}
    }; return query;
  }};
  const stripe={
    customers:{retrieve:async()=>({id:"cus_skip",metadata:{subscriber_id:id},...remote}),create:async(...a)=>{calls.push(["customer",...a]);return {id:"cus_skip"}}},
    subscriptions:{list:async()=>({data:subscriptions,has_more:false})},
    checkout:{sessions:{list:async()=>({data:sessions,has_more:false}),create:async(...a)=>{calls.push(["checkout",...a]);return {url:"https://checkout.stripe.test/session"}}}}
  };
  return {db,calls,stripe,supabase};
}
test("billing role excludes ordinary office, driver, inactive or unverified account",()=>{
 for(const role of ["office","driver","admin"]) assert.equal(billingRole({ok:true,profile:{role}}),false);
 assert.equal(billingRole(owner),true);assert.equal(billingRole({ok:false,profile:{role:"owner"}}),false);
});
test("redirect origin is configured not request Host",()=>{
 assert.equal(billingOrigin({}),"https://skip-logic.app");
 assert.throws(()=>billingOrigin({SKIPLOGIC_BILLING_ORIGIN:"http://evil.test"}));
 assert.throws(()=>billingOrigin({SKIPLOGIC_BILLING_ORIGIN:"https://good.test/unsafe"}));
});
test("ignores connected account, one-off invoice, and one-off checkout",()=>{
 for(const e of [{account:"acct_connected",type:"customer.subscription.updated",data:{object:sub()}},{type:"invoice.payment_succeeded",data:{object:{customer:"cus_skip"}}},{type:"checkout.session.completed",data:{object:{mode:"payment",customer:"cus_skip",subscription:"sub_skip"}}}]) assert.equal(subscriptionEventCustomer(e),null);
 assert.equal(subscriptionEventCustomer({type:"invoice.payment_succeeded",data:{object:{customer:"cus_skip",subscription:"sub_skip"}}}),"cus_skip");
});
test("chooses current recognized subscription rather than canceled previous one",()=>{
 assert.equal(chooseSubscription([sub("canceled",{id:"old",created:99}),sub("trialing")],base,[plan]).subscription.status,"trialing");
 assert.throws(()=>chooseSubscription([sub(),sub("trialing",{id:"dup"})],base,[plan]),/Multiple/);
 assert.throws(()=>chooseSubscription([sub("active",{metadata:{subscriber_id:"wrong"}})],base,[plan]),/association/);
 assert.throws(()=>chooseSubscription([sub("active",{items:{data:[{price:{id:"unknown"}}]}})],base,[plan]),/price/);
});
test("trial stays trialing, failure grace is not extended by retries; recovery clears grace and cancellation locks",()=>{
 const now=Date.UTC(2026,11,27),select=s=>({subscription:sub(s),plan});
 const trial=subscriptionPatch(base,select("trialing"),now);assert.equal(trial.subscription_status,"trialing");
 const due=subscriptionPatch(base,select("past_due"),now);assert.equal(due.grace_ends_at,new Date(now+7*86400000).toISOString());
 const retry=subscriptionPatch({...base,...due},select("past_due"),now+86400000);assert.equal(retry.grace_ends_at,due.grace_ends_at);
 const active=subscriptionPatch({...base,...due},select("active"),now);assert.equal(active.grace_ends_at,null);
 const canceled=subscriptionPatch({...base,...due},select("canceled"),now);assert.ok(canceled.locked_at);assert.equal(canceled.grace_ends_at,null);
 assert.equal(subscriptionPatch({...base,...canceled},select("active"),now).locked_at,null);
 assert.equal(subscriptionPatch({...base,subscription_status:"active",locked_at:"manual"},select("active"),now).locked_at,"manual");
});
test("new owner creates card-required trial; same attempt stable idempotency key",async()=>{
 const f=fixture({row:{stripe_customer_id:null}});
 await beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app");
 const c=f.calls.find(x=>x[0]==="checkout");
 assert.equal(c[1].subscription_data.trial_period_days,30);assert.equal(c[1].payment_method_collection,"always");
 assert.equal(c[2].idempotencyKey,"skiplogic-checkout-v1:"+id+":first");
 assert.equal(f.calls.find(x=>x[0]==="customer")[2].idempotencyKey,"skiplogic-customer-v1:"+id);
});
test("former subscriber cannot obtain another trial",async()=>{
 const f=fixture({subscriptions:[sub("canceled")]});
 await beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app");
 assert.equal(f.calls.find(x=>x[0]==="checkout")[1].subscription_data.trial_period_days,undefined);
});
test("existing subscription blocks checkout regardless of stale database status",async()=>{
 const f=fixture({subscriptions:[sub("active")]});
 await assert.rejects(beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app"),/already have/);
 assert.equal(f.calls.length,0);
});
test("open session is reused, other plan or tenant is refused",async()=>{
 const session={mode:"subscription",status:"open",id:"cs_1",url:"https://checkout.stripe.test/open",metadata:{subscriber_id:id,plan_variant_id:pid}};
 let f=fixture({sessions:[session]});
 assert.equal(await beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app"),session.url);assert.equal(f.calls.length,0);
 f=fixture({sessions:[{...session,metadata:{subscriber_id:"other",plan_variant_id:pid}}]});
 await assert.rejects(beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app"),/already open/);
});
test("cross-tenant customer metadata stops checkout before mutation",async()=>{
 const f=fixture({remote:{metadata:{subscriber_id:"other"}}});
 await assert.rejects(beginCheckout(f.supabase,f.stripe,owner,pid,"https://skip-logic.app"),/association/);assert.equal(f.calls.length,0);
});
test("historical payment success does not activate canceled subscription; retries changed snapshot",async()=>{
 const f=fixture({subscriptions:[sub("canceled")],race:true});
 const event={type:"invoice.payment_succeeded",data:{object:{customer:"cus_skip",subscription:"sub_skip"}}};
 assert.equal((await reconcileEvent(f.supabase,f.stripe,event)).status,"canceled");
 assert.equal(f.db.subscription_status,"canceled");assert.ok(f.db.locked_at);
 assert.equal(f.calls.filter(x=>x[0]==="patch").length,2);
});
test("unrelated invoice performs no Stripe subscription or database update",async()=>{
 const f=fixture();
 assert.deepEqual(await reconcileEvent(f.supabase,f.stripe,{type:"invoice.payment_succeeded",data:{object:{customer:"cus_skip"}}}),{ignored:true});
 assert.equal(f.calls.length,0);
});
test("unknown plan or duplicate live subscriptions fail without overwriting current billing",async()=>{
 for(const subscriptions of [[sub("active",{items:{data:[{price:{id:"unknown"}}]}})],[sub(),sub("trialing",{id:"dup"})]]){
   const f=fixture({subscriptions});await assert.rejects(reconcileSubscription(f.supabase,f.stripe,id));assert.equal(f.calls.length,0);
 }
});
