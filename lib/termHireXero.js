import {getValidXeroClient} from "./xeroOAuth";
import {reconcileRecoveryAccounting,eligibleAccounting} from "./termHireAccounting.mjs";

const asText=v=>String(v??"").trim();
const escapeWhere=v=>v.replace(/\\/g,"\\\\").replace(/"/g,'\\"');
const lower=v=>asText(v).toLowerCase();
export async function reconcileRecoveryXero(db,tenant,extensionId){
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true"||process.env.TERM_HIRE_XERO_ENABLED!=="true")throw Error("Xero term hire reconciliation is disabled");
 const scope=()=>db.from("term_hire_extensions");
 async function load(){
  const {data,error}=await scope().select("*").eq("id",extensionId).eq("subscriber_id",tenant).maybeSingle();
  if(error||!data)throw Error("Extension not found");
  return data;
 }
 const ext=await load();
 if(!eligibleAccounting(ext))throw Error("Only verified, applied live extension payments may be reconciled");
 if(ext.recovery_xero_state==="complete"&&ext.xero_invoice_id&&ext.recovery_xero_payment_id)return {invoiceId:ext.xero_invoice_id,invoiceNumber:ext.xero_invoice_number,paymentId:ext.recovery_xero_payment_id};
 const update=patch=>scope().update(patch).eq("id",ext.id).eq("subscriber_id",tenant).eq("status","paid").eq("recovery_live",true).eq("recovery_review",false);
 async function claim(field){
  const {data,error}=await update({[field]:new Date().toISOString()}).is(field,null).select("id").maybeSingle();
  if(error)throw Error("Could not claim accounting operation");
  return !!data;
 }
 try{
  const [{data:job,error:jobError},{data:customer,error:customerError},{data:codes,error:codeError},{data:settings,error:settingsError}]=await Promise.all([
   db.from("jobs").select("id,job_number,customer_id").eq("id",ext.job_id).eq("subscriber_id",tenant).maybeSingle(),
   db.from("customers").select("id,first_name,last_name,company_name,account_code,email").eq("id",ext.customer_id).eq("subscriber_id",tenant).maybeSingle(),
   db.from("invoice_settings").select("term_hire_extension_sales_account_code,card_clearing_account_code").eq("subscriber_id",tenant).maybeSingle(),
   db.from("email_settings").select("term_hire_xero_tax_rate_name").eq("subscriber_id",tenant).maybeSingle()
  ]);
  if(jobError||customerError||codeError||settingsError||!job||!customer||job.customer_id!==ext.customer_id)throw Error("Job, customer or accounting configuration requires review");
  const salesAccountCode=asText(codes?.term_hire_extension_sales_account_code),paymentAccountKey=asText(codes?.card_clearing_account_code),taxName=asText(settings?.term_hire_xero_tax_rate_name);
  if(!salesAccountCode||!paymentAccountKey||!taxName)throw Error("Set the operator's extension sales account, clearing account and exact Xero tax rate before reconciliation");
  const client=await getValidXeroClient(tenant),tenantId=client?.tenantId;
  if(!tenantId||!client?.accessToken||(ext.recovery_xero_tenant_id&&ext.recovery_xero_tenant_id!==tenantId))throw Error("Xero organisation missing or changed");
  async function request(path,method="GET",body,key){
   const headers={Authorization:"Bearer "+client.accessToken,"Xero-tenant-id":tenantId,Accept:"application/json"};
   if(body){headers["Content-Type"]="application/json";if(key)headers["Idempotency-Key"]=key}
   const res=await fetch("https://api.xero.com/api.xro/2.0"+path,{method,headers,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});
   const data=await res.json().catch(()=>null);
   if(!res.ok||!data||data.Status==="ERROR")throw Error("Xero request not confirmed ("+res.status+"); reconcile before retrying");
   return data;
  }
  const rates=(await request("/TaxRates")).TaxRates||[], rate=rates.filter(r=>r.Name===taxName&&r.Status==="ACTIVE");
  if(rate.length!==1||!rate[0].TaxType)throw Error("Configured Xero tax rate not found or ambiguous");
  const taxType=rate[0].TaxType;
  let contactId=ext.recovery_xero_contact_id;
  if(!contactId){
   const code=asText(customer.account_code),person=asText([customer.first_name,customer.last_name].filter(Boolean).join(" ")),company=asText(customer.company_name);
   const name=company&&person?company+" – "+person:company||person;
   const where=code?'ContactNumber=="'+escapeWhere(code)+'"':'Name=="'+escapeWhere(name)+'"';
   if(!code&&(!name||!asText(customer.email)))throw Error("No reliable existing Xero contact identity");
   const matches=((await request("/Contacts?where="+encodeURIComponent(where))).Contacts||[]).filter(x=>x.ContactStatus==="ACTIVE"&&x.ContactID&&(code?asText(x.ContactNumber)===code:asText(x.Name)===name&&lower(x.EmailAddress)===lower(customer.email)));
   if(matches.length!==1)throw Error("Existing Xero contact missing or ambiguous; verify customer in Xero");
   contactId=matches[0].ContactID;
  }
  const store={
   async bind(e,ctx){
    const {error}=await update({recovery_xero_tenant_id:ctx.tenantId,recovery_xero_contact_id:ctx.contactId,recovery_xero_sales_code:ctx.salesAccountCode,recovery_xero_tax_type:ctx.taxType,recovery_xero_account_key:ctx.paymentAccountKey}).is("recovery_xero_tenant_id",null);
    if(error)throw Error("Could not bind accounting configuration");
    return {...await load(),job_number:job.job_number||job.id};
   },
   claimInvoice:()=>claim("recovery_xero_invoice_claimed_at"),
   claimPayment:()=>claim("recovery_xero_payment_claimed_at"),
   async linkInvoice(e,inv){
    const {error}=await update({xero_invoice_id:inv.InvoiceID,xero_invoice_number:inv.InvoiceNumber||null,xero_invoice_status:inv.Status,xero_invoice_created_at:new Date().toISOString()}).is("xero_invoice_id",null);
    if(error||String((await load()).xero_invoice_id)!==String(inv.InvoiceID))throw Error("Invoice link conflict; manual reconciliation required");
   },
   async complete(e,inv,payment){
    const {data,error}=await update({recovery_xero_state:"complete",recovery_xero_error:null,recovery_xero_payment_id:payment.PaymentID,xero_invoice_status:inv.Status,xero_invoice_number:inv.InvoiceNumber||null}).eq("xero_invoice_id",inv.InvoiceID).select("id").maybeSingle();
    if(error||!data)throw Error("Could not store verified Xero settlement");
   }
  };
  const context={tenantId,contactId,salesAccountCode,taxType,paymentAccountKey};
  const xero={
   async findInvoices(ref){const r=await request("/Invoices?where="+encodeURIComponent('Reference=="'+escapeWhere(ref)+'"'));if(!Array.isArray(r.Invoices))throw Error("Xero invoice search incomplete");return r.Invoices;},
   async getInvoice(id){return (await request("/Invoices/"+encodeURIComponent(id))).Invoices?.[0];},
   async createInvoice(payload,key){return (await request("/Invoices","POST",{Invoices:[payload]},key)).Invoices?.[0];},
   async createPayment(payload,key){return (await request("/Payments","PUT",{Payments:[payload]},key)).Payments?.[0];},
   async getPayment(id){return (await request("/Payments/"+encodeURIComponent(id))).Payments?.[0];}
  };
  return await reconcileRecoveryAccounting({extension:ext,context,store,xero});
 }catch(e){
  // No external POST is repeated after its durable claim, even if the response was lost.
  const message=String(e?.message||"Accounting reconciliation failed").slice(0,240);
  const {error}=await update({recovery_xero_state:"review",recovery_xero_error:message}).neq("recovery_xero_state","complete");
  if(error)console.error("Could not store term hire accounting review");
  throw Error(message);
 }
}
