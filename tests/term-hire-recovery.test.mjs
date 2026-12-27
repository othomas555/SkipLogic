import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {canSend,dueTemplate,recoveryState,paymentTotal,graceHours} from "../lib/termHireRecovery.mjs";
import {verifyDelivery} from "../lib/resendDelivery.mjs";
const now=Date.parse("2027-01-16T12:00:00Z");
const settings={term_hire_enabled:true,is_enabled:true,term_hire_email_enabled:true,term_hire_final_notice_enabled:true,term_hire_auto_book_collection:true,from_email:"test@example.invalid",term_hire_reminder_1_days_before:4,term_hire_reminder_2_days_before:2};
const job={id:"j",subscriber_id:"t",customer_id:"c",delivery_actual_date:"2027-01-01",job_status:"delivered",hire_end:"2027-01-14",email:"customer@example.invalid"};
const fresh={id:"o",subscriber_id:"t",job_id:"j",customer_id:"c",status:"pending",template_key:"term_hire_final_notice",created_at:"2027-01-16T11:00:00Z",recovery_cycle:"2027-01-14",recovery_kind:"reminder",recovery_body:"fixture",to_email:job.email};
test("872 old messages cannot replay, even if customer still eligible",()=>{for(let i=0;i<872;i++)assert.equal(canSend({...fresh,recovery_cycle:null,recovery_kind:null,recovery_body:null},job,settings,"2027-01-16",now),false)});
test("fresh final catch-up allowed; changed cycle, recipient, tenant, exemption, collected, booked, old or suppressed denied",()=>{
 assert.equal(canSend(fresh,job,settings,"2027-01-16",now),true);
 for(const patch of [{hire_end:"2027-01-20"},{email:"different@example.invalid"},{subscriber_id:"other"},{term_hire_exempt:true},{job_status:"collected"},{collection_date:"2027-01-20"},{term_hire_suppressed:true},{delivery_actual_date:null},{customer_id:"other"}])assert.equal(canSend(fresh,{...job,...patch},settings,"2027-01-16",now),false);
 assert.equal(canSend({...fresh,created_at:"2027-01-14T10:00:00Z"},job,settings,"2027-01-16",now),false);
 assert.equal(canSend(fresh,job,{...settings,term_hire_final_notice_enabled:false},"2027-01-16",now),false);
});
test("reminder timing and overdue catch-up",()=>{
 assert.equal(dueTemplate(job,settings,"2027-01-10"),"term_hire_reminder_1");
 assert.equal(dueTemplate(job,settings,"2027-01-12"),"term_hire_reminder_2");
 assert.equal(dueTemplate(job,settings,"2027-01-14"),"term_hire_final_notice");
 assert.equal(dueTemplate(job,settings,"2027-01-20"),"term_hire_final_notice");
});
test("48h grace clock starts only at confirmed notice; failed/missing email creates call task",()=>{
 assert.equal(graceHours(undefined),48);
 assert.equal(graceHours(-1),48);
 assert.equal(graceHours(72),72);
 assert.equal(recoveryState({...job,notice_deadline:"2027-01-16T12:00:01Z"},settings,now),"awaiting_payment");
 assert.equal(recoveryState({...job,notice_deadline:"2027-01-16T12:00:00Z"},settings,now),"awaiting_collection");
 assert.equal(recoveryState({...job,notice_accepted_at:"2027-01-14T10:00:00Z"},settings,now),"delivery_unconfirmed");
 assert.equal(recoveryState({...job,email:null},settings,now),"call_required");
 assert.equal(recoveryState({...job,notice_failed_at:"2027-01-14"},settings,now),"call_required");
});
test("booked, missed and customer-requested collection stay visible; paid or free extension resets cycle",()=>{
 assert.equal(recoveryState({...job,collection_date:"2027-01-15"},settings,now),"collection_missed");
 assert.equal(recoveryState({...job,collection_date:"2027-01-20"},settings,now),"collection_booked");
 assert.equal(recoveryState({...job,term_hire_auto_collection_due:true,term_hire_status:"collection_requested"},settings,now),"awaiting_collection");
 assert.equal(recoveryState({...job,hire_end:"2027-01-23"},settings,now),"on_hire");
 assert.equal(recoveryState({...job,job_status:"collected"},settings,now),"closed");
});
test("revenue excludes test and pending payments",()=>assert.equal(paymentTotal([{status:"paid",paid_at:"x",stripe_session_id:"cs_test_1",amount:10},{status:"pending",paid_at:"x",stripe_session_id:"cs_live_1",amount:10},{status:"paid",paid_at:"x",stripe_session_id:"cs_live_2",amount:10}]),10));
test("delivery webhook validates raw signature and timestamp",()=>{
 const secret=Buffer.from("fixture-secret").toString("base64"),raw=Buffer.from(JSON.stringify({type:"email.delivered",data:{email_id:"example"}})),ts=String(now/1000),id="msg_1";
 const sig=createHmac("sha256",Buffer.from(secret,"base64")).update(id+"."+ts+".").update(raw).digest("base64");
 const headers={"svix-id":id,"svix-timestamp":ts,"svix-signature":"v1,"+sig};
 assert.equal(verifyDelivery(raw,headers,"whsec_"+secret,now)?.type,"email.delivered");
 assert.equal(verifyDelivery(raw,headers,"whsec_"+secret,now+301000),null);
 assert.equal(verifyDelivery(Buffer.from("{}"),headers,"whsec_"+secret,now),null);
});

test("UK summer date boundary is local, and confirmed phone notice prevents a queued email from being sent",()=>{
 assert.equal(recoveryState({...job,hire_end:"2027-06-01"},settings,Date.parse("2027-05-31T23:30:00Z")),"notice_required");
 assert.equal(canSend(fresh,{...job,notice_deadline:"2027-01-18T12:00:00Z"},settings,"2027-01-16",now),false);
 assert.equal(canSend(fresh,{...job,term_hire_status:"collection_requested"},settings,"2027-01-16",now),false);
});
