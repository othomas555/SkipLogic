import {getSupabaseAdmin} from "../../../lib/supabaseAdmin";
export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).json({ok:false});
 if(process.env.TERM_HIRE_RECOVERY_ENABLED!=="true")return res.status(503).json({ok:false,error:"Online collection requests paused; please contact the office."});
 const {job_id,token}=req.body||{};
 if(typeof job_id!=="string"||typeof token!=="string")return res.status(400).json({ok:false,error:"Invalid link"});
 try{const db=getSupabaseAdmin();const {data,error}=await db.rpc("term_hire_customer_collection",{p_job:job_id,p_token:token});if(error)throw error;if(!data)return res.status(409).json({ok:false,error:"Collection link expired or already used; contact office"});return res.json({ok:true,requested:true})}catch(e){return res.status(500).json({ok:false,error:"Could not request collection; contact office"})}
}
