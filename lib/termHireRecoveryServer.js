import {day,graceHours,FINAL,eligible,dueTemplate,recoveryState} from "./termHireRecovery.mjs";
import {randomBytes} from "crypto";
export async function allRows(query){
 const rows=[];
 for(let start=0;;start+=500){const {data,error}=await query().range(start,start+499);if(error)throw error;rows.push(...(data||[]));if(!data||data.length<500)return rows;}
}
export function recoveryRows(db,tenant){return allRows(()=>db.rpc("term_hire_recovery_rows",{p_tenant:tenant}).order("id"))}
export async function recoveryJob(db,tenant,id){const {data,error}=await db.rpc("term_hire_recovery_rows",{p_tenant:tenant}).eq("id",id).maybeSingle();if(error)throw error;return data}
export async function recoverySettings(db,tenant){const {data,error}=await db.from("email_settings").select("*").eq("subscriber_id",tenant).maybeSingle();if(error)throw error;return data}
export async function recoveryAction(db,tenant,id,actor,action,cycle,reason=null,days=null){
 const {data,error}=await db.rpc("term_hire_recovery_action",{p_tenant:tenant,p_job:id,p_actor:actor,p_action:action,p_cycle:cycle,p_reason:reason,p_days:days});if(error)throw error;return data===true;
}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function merge(str,vars,html=false){return String(str||"").replace(/\{\{([a-z_]+)\}\}/g,(_,k)=>html?esc(vars[k]):String(vars[k]??""))}
export function publicOrigin(){const url=new URL(process.env.NEXT_PUBLIC_BASE_URL||process.env.NEXT_PUBLIC_SITE_URL||"https://skip-logic.app");if(url.protocol!=="https:"||url.username||url.password)throw Error("Invalid public site URL");return url.origin}
export async function queueRecoveryNotice(db,j,s,template,today=day()){
 const key=dueTemplate(j,s,today),pricePence=Math.round(Number(s.term_hire_extension_price_per_week||0)*100);if(!key||!template?.enabled||template.template_key!==key||!Number.isSafeInteger(pricePence)||pricePence<50)return false;
 const {data:existing,error:readError}=await db.from("email_outbox").select("id").eq("subscriber_id",j.subscriber_id).eq("job_id",j.id).eq("recovery_cycle",j.hire_end).eq("template_key",key).eq("recovery_kind","reminder").maybeSingle();
 if(readError)throw readError;if(existing)return false;
 const origin=publicOrigin(),hours=graceHours(s.term_hire_grace_hours);
 const actionRows=["extend","book_collection"].map(action_type=>({subscriber_id:j.subscriber_id,job_id:j.id,customer_id:j.customer_id,action_type,token:randomBytes(24).toString("hex"),status:"active",expires_at:new Date(Date.now()+Math.max(hours+48,168)*3600000).toISOString(),metadata:{recovery_cycle:j.hire_end,recovery_price_pence:pricePence}}));
 const {error:tokenError}=await db.from("term_hire_actions").insert(actionRows);if(tokenError)throw tokenError;
 const vars={customer_name:j.customer_name,job_number:j.job_number,skip_type:j.skip_name,site_address:j.site_address,scheduled_date:j.delivery_actual_date,collection_date:"",hire_end_date:j.hire_end,days_remaining:Math.max(0,Math.round((Date.parse(j.hire_end)-Date.parse(today))/86400000)),extension_price:(pricePence/100).toFixed(2),grace_hours:hours,extend_url:origin+"/extend/"+j.id+"?token="+actionRows[0].token,collection_url:origin+"/collection/"+j.id+"?token="+actionRows[1].token};
 let subject=merge(template.subject,vars),body=merge(template.body_html,vars,true);
 if(key===FINAL){
  // Required enforcement wording independent of old saved template text.
  subject="Final notice: pay to extend or arrange collection — "+j.job_number;
  body="<p>Your skip hire for job <strong>"+esc(j.job_number)+"</strong> at "+esc(j.site_address)+" has expired. Please pay to extend at £"+esc(vars.extension_price)+" per week or arrange collection within "+hours+" hours of delivery of this notice. If neither happens, your skip will be marked for collection.</p><p><a href='"+esc(vars.extend_url)+"'>Pay to extend</a> · <a href='"+esc(vars.collection_url)+"'>Request collection</a></p>";
 }
 const {data,error}=await db.from("email_outbox").insert({subscriber_id:j.subscriber_id,job_id:j.id,customer_id:j.customer_id,template_key:key,to_email:j.email.trim(),subject_snapshot:subject,status:"pending",provider:"resend",recovery_cycle:j.hire_end,recovery_kind:"reminder",recovery_body:body,recovery_grace_hours:hours}).select("id").single();
 if(error?.code==="23505")return false;if(error)throw error;
 const {error:eventError}=await db.from("term_hire_events").insert({subscriber_id:j.subscriber_id,job_id:j.id,customer_id:j.customer_id,channel:"email",event_type:"email_queued",template_key:key,recipient:j.email,metadata:{outbox_id:data.id,cycle:j.hire_end}});
 if(eventError)throw eventError;return true;
}
