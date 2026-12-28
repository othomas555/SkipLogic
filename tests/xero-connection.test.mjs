import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import * as crypto from "node:crypto";
import * as security from "../lib/xeroConnectionSecurity.mjs";

const A="10000000-0000-4000-8000-000000000001",B="10000000-0000-4000-8000-000000000002";
const U="20000000-0000-4000-8000-000000000001",ORG="30000000-0000-4000-8000-000000000001",ORG2="30000000-0000-4000-8000-000000000002";
const REV="40000000-0000-4000-8000-000000000001",ID="50000000-0000-4000-8000-000000000001";
const env={XERO_CLIENT_ID:"fixture",XERO_CLIENT_SECRET:"fixture-secret-only",XERO_REDIRECT_URI:"https://fixture.invalid/api/xero/callback"};
const owner={ok:true,subscriber_id:A,user:{id:U},profile:{id:U,role:"owner",subscriber_id:A,is_active:true}};
const choices=[{tenantId:ORG,tenantName:"Fixture One"},{tenantId:ORG2,tenantName:"Fixture Two"}];
const fakeJWT="fixture."+Buffer.from(JSON.stringify({authentication_event_id:ORG})).toString("base64url")+".fixture";
const resp=()=>({code:200,body:null,headers:{},status(n){this.code=n;return this},json(x){this.body=x;return this},send(x){this.body=x;return this},setHeader(k,v){this.headers[k]=v},redirect(n,x){this.code=n;this.body=x;return this}});
const root=new URL("../",import.meta.url);
async function load(path,{db,auth=owner,entitled=true,fetch=async()=>{throw Error("unexpected provider request")},overrides={}}={}) {
  const ctx=vm.createContext({console,process:{env},Date,Buffer,URL,URLSearchParams,AbortSignal,fetch});
  const cache=new Map();
  const mocks={"node:crypto":crypto,"lib/xeroConnectionSecurity.mjs":security,"lib/supabaseAdmin":{getSupabaseAdmin:()=>db},
    "lib/requireOfficeUser":{requireOfficeUser:async()=>auth},"lib/subscriptionEntitlement.mjs":{checkSubscriberEntitlement:async()=>({ok:entitled})},...overrides};
  async function get(url) {
    if(cache.has(url.href))return cache.get(url.href);
    const m=new vm.SourceTextModule(await readFile(url,"utf8"),{context:ctx,identifier:url.href});
    cache.set(url.href,m);return m;
  }
  const mod=await get(new URL(path,root));
  await mod.link(async (spec,from)=>{
    const entries=Object.entries(mocks).find(([k])=>spec===k||spec.endsWith(k)||("lib/"+spec.slice(2))===k)?.[1];
    if(entries)return new vm.SyntheticModule(Object.keys(entries),function(){for(const [k,v] of Object.entries(entries))this.setExport(k,v)},{context:ctx});
    const url=new URL(spec.endsWith(".mjs")||spec.endsWith(".js")?spec:spec+".js",from.identifier);
    return get(url);
  });
  await mod.evaluate();return mod.namespace;
}
const row=(extra={})=>({id:ID,subscriber_id:A,tenant_id:ORG,tenants:choices,access_token:"fixture-old",refresh_token:"fixture-old-refresh",expires_at:new Date(Date.now()-1000).toISOString(),connection_revision:REV,refresh_lease_id:null,refresh_lease_until:null,...extra});
function dbFixture(initial=null) {
  const state={row:initial,profile:{...owner.profile},writes:0,reads:0};
  const db={from(table){
    let operation="select",value,filters=[],selects=false;
    function run() {
      state.reads++;
      if(table==="profiles")return {data:state.profile,error:null};
      assert.equal(table,"xero_connections");
      if(operation==="insert"){
        if(state.row)return {data:null,error:{code:"23505"}};
        state.row={id:ID,...value};state.writes++;return {data:{...state.row},error:null};
      }
      if(!state.row||!filters.every(f=>f(state.row)))return {data:null,error:null};
      if(operation==="update"){state.row={...state.row,...value};state.writes++;}
      if(operation==="delete"){state.row=null;state.writes++;return {data:null,error:null};}
      return {data:{...state.row},error:null};
    }
    const q={select(){selects=true;return this},eq(k,v){filters.push(r=>r[k]===v);return this},is(k,v){return this.eq(k,v)},
      or(s){assert.match(s,/^refresh_lease_until.is.null,refresh_lease_until.lt\./);const now=Date.parse(s.split(".lt.")[1]);filters.push(r=>!r.refresh_lease_until||Date.parse(r.refresh_lease_until)<now);return this},
      update(v){operation="update";value=v;return this},insert(v){operation="insert";value=v;return this},delete(){operation="delete";return this},
      async maybeSingle(){return run()},then(resolve,reject){return Promise.resolve().then(run).then(resolve,reject)}};
    return q;
  }};return {db,state};
}
function startState(revision=null){
  const verifier=security.makeVerifier(), state=security.issueState({subscriberId:A,userId:U,revision,verifier},env.XERO_CLIENT_SECRET);
  return {state,verifier,request:{method:"GET",query:{code:"fixture",state},headers:{cookie:"sl_xero_state="+state+"; sl_xero_verifier="+verifier}}};
}
function provider({afterExchange,orgs=choices,refresh=false}={}) {
  let calls=0,connections=0;
  const fetch=async(url,options)=>{
    calls++;
    assert.ok(String(url).startsWith("https://"));
    if(String(url).includes("connect/token")){
      if(afterExchange)await afterExchange();
      return {ok:true,json:async()=>({access_token:fakeJWT,refresh_token:"fixture-new-refresh",expires_in:1800})};
    }
    connections++;
    assert.equal(new URL(url).searchParams.get("authEventId"),ORG);
    return {ok:true,json:async()=>orgs.map(t=>({...t,tenantType:"ORGANISATION"}))};
  };return {fetch,count:()=>calls,connections:()=>connections};
}
test("state is random, signed, expiring, bound to browser verifier and initiating identity",()=>{
  const t=Date.now(), verifier=security.makeVerifier(), args={subscriberId:A,userId:U,revision:null,verifier};
  const a=security.issueState(args,env.XERO_CLIENT_SECRET,t),b=security.issueState(args,env.XERO_CLIENT_SECRET,t);
  assert.notEqual(a,b);assert.equal(security.verifyState(a,a,verifier,env.XERO_CLIENT_SECRET,t).subscriberId,A);
  for(const [state,cookie,v,key,now] of [[a,b,verifier,env.XERO_CLIENT_SECRET,t],[a,a,security.makeVerifier(),env.XERO_CLIENT_SECRET,t],[a,a,verifier,"wrong",t],[a,a,verifier,env.XERO_CLIENT_SECRET,t+600001],[a+"x",a+"x",verifier,env.XERO_CLIENT_SECRET,t]]) assert.equal(security.verifyState(state,cookie,v,key,now),null);
  assert.equal(security.readCookies("sl_xero_state=a; sl_xero_state=b").sl_xero_state,null);
});
test("only organisation choices from the current consent are retained; reconnect cannot silently switch",()=>{
  assert.deepEqual(security.organisationChoices([{...choices[0],tenantType:"ORGANISATION",access_token:"secret"}, {...choices[1],tenantType:"OTHER"}]),[choices[0]]);
  assert.equal(security.chooseOrganisation(choices,null),null);assert.equal(security.chooseOrganisation([choices[0]],null),ORG);
  assert.equal(security.chooseOrganisation(choices,ORG2),ORG2);
  assert.throws(()=>security.chooseOrganisation([choices[1]],ORG));
});
test("staff cannot start, select or disconnect Xero",async()=>{
  for(const path of ["connect","select-tenant","disconnect"]){
    const {default:h}=await load("pages/api/xero/"+path+".js",{auth:{...owner,profile:{role:"office"}}});
    const res=resp();await h({method:"POST"},res);assert.equal(res.code,403);
  }
});
test("connect issues scoped secure cookies and a signed random state",async()=>{
  const {db}=dbFixture();const {default:h}=await load("pages/api/xero/connect.js",{db});
  const res=resp();await h({method:"POST"},res);assert.equal(res.code,200);
  const u=new URL(res.body.url);assert.equal(u.searchParams.get("code_challenge_method"),"S256");
  assert.ok(res.headers["Set-Cookie"].every(c=>c.includes("HttpOnly; Secure; SameSite=Lax")&&c.includes("Path=/api/xero/callback")));
});
test("callback rejects tampering, cross-tenant owners, inactive owners and lost entitlement before token exchange",async()=>{
  for(const scenario of ["tampered","tenant","inactive","entitlement","stale"]){
    const {db,state}=dbFixture(scenario==="stale"?row():null),p=provider();
    const {default:h}=await load("pages/api/xero/callback.js",{db,entitled:scenario!=="entitlement",fetch:p.fetch});
    const {request}=startState();
    if(scenario==="tampered") request.query.state+="x";
    if(scenario==="tenant") state.profile.subscriber_id=B;
    if(scenario==="inactive") state.profile.is_active=false;
    const res=resp();await h(request,res);assert.equal(res.body,"/app/settings?xero=connection_failed");
    assert.equal(p.count(),0);assert.equal(state.writes,0);
  }
});
test("multiple authorised organisations persist without selecting and only sanitized choices are stored",async()=>{
  const {db,state}=dbFixture(),p=provider();
  const {default:h}=await load("pages/api/xero/callback.js",{db,fetch:p.fetch});
  const res=resp();await h(startState().request,res);
  assert.equal(res.body,"/app/settings?xero=choose_org");assert.equal(state.row.tenant_id,null);
  assert.equal(p.connections(),1);assert.equal(state.row.subscriber_id,A);assert.equal(state.row.tenants.length,2);
});
test("callback rechecks owner after external token exchange and does not write if permission revoked",async()=>{
  const {db,state}=dbFixture(),p=provider({afterExchange:async()=>{state.profile.is_active=false;}});
  const {default:h}=await load("pages/api/xero/callback.js",{db,fetch:p.fetch});
  const res=resp();await h(startState().request,res);assert.equal(res.body,"/app/settings?xero=connection_failed");assert.equal(state.writes,0);
});
test("selected organisation cannot be switched by the selection API; unselected row is updated once",async()=>{
  const {db,state}=dbFixture(row({tenant_id:null}));const {default:h}=await load("pages/api/xero/select-tenant.js",{db});
  let res=resp();await h({method:"POST",body:{tenant_id:ORG}},res);assert.equal(res.code,200);
  assert.equal(state.row.tenant_id,ORG);assert.notEqual(state.row.connection_revision,REV);
  res=resp();await h({method:"POST",body:{tenant_id:ORG2}},res);assert.equal(res.code,409);assert.equal(state.row.tenant_id,ORG);
});
test("status is read-only, not a token refresh, and no credentials or unrelated organisation options leak",async()=>{
  const {db,state}=dbFixture(row());
  const {default:h}=await load("pages/api/xero/status.js",{db,auth:{...owner,profile:{role:"office"}}});
  const res=resp();await h({method:"GET"},res);
  assert.equal(res.body.connected,true);assert.equal(res.body.can_manage,false);assert.equal(res.body.tenants.length,1);assert.equal(state.writes,0);
  assert.ok(!JSON.stringify(res.body).includes("fixture-old"));
});
test("parallel refresh permits exactly one provider request; compare-and-swap rotates credentials",async()=>{
  const {db,state}=dbFixture(row());let release,started;
  const startedPromise=new Promise(r=>{started=r}), gate=new Promise(r=>{release=r});
  const p=provider({afterExchange:async()=>{started();await gate;}});
  const {getValidXeroClient}=await load("lib/xeroOAuth.js",{db,fetch:p.fetch});
  const first=getValidXeroClient(A);await startedPromise;
  await assert.rejects(getValidXeroClient(A),/refreshing/);
  release();const result=await first;assert.equal(result.accessToken,fakeJWT);
  assert.equal(p.count(),1);assert.equal(state.row.refresh_lease_id,null);assert.notEqual(state.row.connection_revision,REV);
});
test("disconnect during refresh cannot resurrect the deleted connection",async()=>{
  const {db,state}=dbFixture(row()),p=provider({afterExchange:async()=>{state.row=null;}});
  const {getValidXeroClient}=await load("lib/xeroOAuth.js",{db,fetch:p.fetch});
  await assert.rejects(getValidXeroClient(A),/changed during refresh/);assert.equal(state.row,null);
});
test("provider error releases its lease without modifying credentials",async()=>{
  const {db,state}=dbFixture(row());
  const {getValidXeroClient}=await load("lib/xeroOAuth.js",{db,fetch:async()=>({ok:false,json:async()=>({error_description:"secret detail"})})});
  await assert.rejects(getValidXeroClient(A),e=>e.message.includes("refresh failed")&&!e.message.includes("secret detail"));
  assert.equal(state.row.refresh_lease_id,null);assert.equal(state.row.refresh_token,"fixture-old-refresh");
});
