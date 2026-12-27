import {getSupabaseAdmin} from "./supabaseAdmin";
export async function fulfilTermHirePayment(stripe,sessionId,accountId){
 const db=getSupabaseAdmin();
 const session=await stripe.checkout.sessions.retrieve(sessionId,{stripeAccount:accountId});
 if(session.id!==sessionId||typeof session.livemode!=="boolean"||!session.id.startsWith(session.livemode?"cs_live_":"cs_test_")||typeof session.payment_intent!=="string"||!session.payment_intent||session.mode!=="payment"||session.payment_status!=="paid"||session.currency!=="gbp"||session.metadata?.flow!=="term_hire_recovery")throw Error("Unverified payment");
 const {data:ext,error}=await db.from("term_hire_extensions").select("subscriber_id,job_id,recovery_account_id,recovery_expected_pence,xero_invoice_id").eq("stripe_session_id",session.id).maybeSingle();
 if(error||!ext||ext.recovery_account_id!==accountId||ext.recovery_expected_pence!==session.amount_total||ext.subscriber_id!==session.metadata.subscriber_id||ext.job_id!==session.metadata.job_id)throw Error("Payment intent mismatch");
 const {data:result,error:applyError}=await db.rpc("term_hire_recovery_payment",{p_session:session.id,p_account:accountId,p_amount:session.amount_total,p_intent:session.payment_intent,p_live:session.livemode===true});
 if(applyError||!["paid","review"].includes(result))throw Error("Payment application failed");
 // Receipt queue and the accounting review record are created by the database transaction.
 return result;
}
