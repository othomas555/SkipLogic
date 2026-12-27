import test from "node:test";
import assert from "node:assert/strict";
import {subscriptionAllowsOperations,checkSubscriberEntitlement,authorizeOperationalOffice} from "../lib/subscriptionEntitlement.mjs";
const now=Date.UTC(2026,11,27), future=new Date(now+1000).toISOString(),past=new Date(now-1000).toISOString();
test("active status allowed even if historic trial ended, explicit locks always deny",()=>{
 assert.equal(subscriptionAllowsOperations({subscription_status:"active",trial_ends_at:past},now),true);
 for(const subscription_status of ["active","trialing","past_due"]) assert.equal(subscriptionAllowsOperations({subscription_status,locked_at:past,trial_ends_at:future,grace_ends_at:future},now),false);
});
test("only a valid unexpired trial or grace period allows non-active operation",()=>{
 for(const [status,field] of [["trialing","trial_ends_at"],["past_due","grace_ends_at"]]){
   assert.equal(subscriptionAllowsOperations({subscription_status:status,[field]:future},now),true);
   for(const date of [null,past,"garbage",new Date(now).toISOString()]) assert.equal(subscriptionAllowsOperations({subscription_status:status,[field]:date},now),false);
 }
});
test("legacy null, cancelled and other states cannot operate, even with a stale grace period",()=>{
 for(const subscription_status of [null,undefined,"canceled","cancelled","incomplete","unpaid","paused","incomplete_expired","unknown"]) assert.equal(subscriptionAllowsOperations({subscription_status,grace_ends_at:future},now),false);
 assert.equal(subscriptionAllowsOperations(null,now),false);
});
function db(result){return {from(table){assert.equal(table,"subscribers");return {select(){return this},eq(key,value){assert.equal(key,"id");assert.equal(value,"company-a");return this},async maybeSingle(){return result}}}}}
test("server fails closed on missing rows/errors and mismatched tenant IDs",async()=>{
 for(const result of [{error:{message:"database failure"}},{data:null},{data:{id:"company-b",subscription_status:"active"}}]) assert.equal((await checkSubscriberEntitlement(db(result),"company-a")).status,503);
 assert.equal((await checkSubscriberEntitlement(db({data:{id:"company-a",subscription_status:null}}),"company-a")).status,402);
 assert.deepEqual(await checkSubscriberEntitlement(db({data:{id:"company-a",subscription_status:"active"}}),"company-a"),{ok:true});
});
const auth={ok:true,subscriber_id:"company-a",profile:{role:"owner"}};
test("billing recovery permits authorized account only, not unverified identity",async()=>{
 const deny=async()=>({ok:false,error:"Invalid session"});
 assert.equal((await authorizeOperationalOffice({},null,deny,{billingRecovery:true})).ok,false);
 const allow=async()=>auth;
 assert.equal(await authorizeOperationalOffice({},null,allow,{billingRecovery:true}),auth);
 assert.equal((await authorizeOperationalOffice({body:{billingRecovery:true}},db({data:{id:"company-a",subscription_status:"canceled"}}),allow)).status,402);
});
