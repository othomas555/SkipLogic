export const FINAL="term_hire_final_notice";
export const REMINDERS=["term_hire_reminder_1","term_hire_reminder_2",FINAL];
export const MANAGERS=["owner","platform_admin"];
export const GRACE_DEFAULT=48;
export function graceHours(value){const n=Number(value??GRACE_DEFAULT);return Number.isInteger(n)&&n>=1&&n<=168?n:GRACE_DEFAULT}
export function day(now=Date.now()){const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(now));const pick=t=>parts.find(p=>p.type===t).value;return `${pick("year")}-${pick("month")}-${pick("day")}`}
export function liveHire(j){return j?.job_status==="delivered"&&!!j.delivery_actual_date&&!j.collection_actual_date&&!j.cancelled_at}
export function eligible(j){return liveHire(j)&&!j.collection_date&&!j.term_hire_exempt&&!j.term_hire_suppressed&&j.term_hire_status!=="collection_requested"&&!!j.hire_end}
export function dueTemplate(j,s,today=day()){
 if(!eligible(j)||!s?.term_hire_enabled||!s.is_enabled||!s.term_hire_email_enabled||!j.email)return null;
 const remaining=Math.round((Date.parse(j.hire_end)-Date.parse(today))/86400000);
 if(remaining<=0)return s.term_hire_final_notice_enabled?FINAL:null;
 if(remaining===Number(s.term_hire_reminder_2_days_before??2))return REMINDERS[1];
 if(remaining===Number(s.term_hire_reminder_1_days_before??4))return REMINDERS[0];
 return null;
}
export function canSend(row,j,s,today=day(),now=Date.now()){
 // Old queue entries and incomplete snapshots are NEVER sent. Explicit owner test previews are non-actionable.
 if(!row?.recovery_cycle||!row.recovery_body||!row.recovery_kind||row.status!=="pending")return false;
 if(!s?.is_enabled||!s.from_email)return false;
 if(!Number.isFinite(Date.parse(row.created_at))||now-Date.parse(row.created_at)>86400000||Date.parse(row.created_at)>now)return false;
 if(row.recovery_kind==="test")return !!row.to_email;
 if(row.recovery_kind==="receipt")return !!row.recovery_extension_id&&j?.receipt_verified===true;
 return row.recovery_kind==="reminder"&&eligible(j)&&!j.notice_deadline&&!j.term_hire_auto_collection_due&&j.subscriber_id===row.subscriber_id&&j.id===row.job_id&&j.customer_id===row.customer_id&&j.hire_end===row.recovery_cycle&&j.email?.trim().toLowerCase()===row.to_email?.trim().toLowerCase()&&dueTemplate(j,s,today)===row.template_key;
}
export function recoveryState(j,s,now=Date.now()){
 if(!liveHire(j))return "closed";
 if(j.collection_date)return j.collection_date<day(now)?"collection_missed":"collection_booked";
 if(j.term_hire_status==="collection_requested")return "awaiting_collection";
 if(j.term_hire_exempt)return "exempt";
 if(!j.hire_end)return "data_issue";
 if(j.term_hire_suppressed)return "management_review";
 if(j.hire_end>day(now))return "on_hire";
 if(!s?.term_hire_enabled)return "automation_disabled";
 if(j.term_hire_auto_collection_due&&j.notice_deadline&&Date.parse(j.notice_deadline)<=now)return "awaiting_collection";
 if(j.notice_deadline&&Date.parse(j.notice_deadline)<=now)return s.term_hire_auto_book_collection?"awaiting_collection":"collection_review";
 if(j.notice_deadline)return "awaiting_payment";
 if(!j.email||j.notice_failed_at)return "call_required";
 if(j.notice_accepted_at)return "delivery_unconfirmed";
 if(j.notice_queued_at&&now-Date.parse(j.notice_queued_at)>86400000)return "call_required";
 if(j.notice_queued_at)return "notice_queued";
 return "notice_required";
}
export function paymentTotal(rows){return (rows||[]).filter(r=>r.status==="paid"&&r.paid_at&&String(r.stripe_session_id||"").startsWith("cs_live_")).reduce((n,r)=>n+Number(r.amount||0),0)}
