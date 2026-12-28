import test from "node:test";
import assert from "node:assert/strict";
import guard from "../lib/stagingEnvironment.cjs";
const { assertStagingEnvironment } = guard;
const ref="abcdefghijklmnopqrst", live="uvwxyzabcdefghijklmn";
function jwt(role, project) { return "fixture."+Buffer.from(JSON.stringify({role,ref:project})).toString("base64url")+".fixture"; }
const base={
 SKIPLOGIC_DEPLOYMENT_MODE:"staging", SKIPLOGIC_STAGING_PROJECT_REF:ref, SKIPLOGIC_PRODUCTION_PROJECT_REF:live,
 NEXT_PUBLIC_SUPABASE_URL:"https://"+ref+".supabase.co", SUPABASE_URL:"https://"+ref+".supabase.co",
 NEXT_PUBLIC_SUPABASE_ANON_KEY:jwt("anon",ref),SUPABASE_SERVICE_ROLE_KEY:jwt("service_role",ref),
 NEXT_PUBLIC_SITE_URL:"https://skiplogic-staging.example.test",SKIPLOGIC_STAGING_SITE_ORIGIN:"https://skiplogic-staging.example.test",
 STRIPE_SECRET_KEY:"sk_test_fixture_only",NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:"pk_test_fixture_only",
};
const check=(patch={})=>assertStagingEnvironment({...base,...patch});
test("normal production and existing CI builds are unaffected",()=>assert.equal(assertStagingEnvironment({}),false));
test("stage config requires explicit staging mode",()=>assert.throws(()=>assertStagingEnvironment({SKIPLOGIC_REQUIRE_STAGING:"1"}),/requires/));
test("automatic Vercel build of readiness branch cannot use production settings",()=>assert.throws(()=>assertStagingEnvironment({VERCEL:"1",VERCEL_GIT_COMMIT_REF:"internal-launch-readiness"}),/requires/));
test("isolated configuration starts with providers disabled",()=>assert.equal(check(),true));
test("both Supabase URLs and distinct project refs are required",()=>{
 for(const patch of [{SUPABASE_URL:"https://"+live+".supabase.co"},{NEXT_PUBLIC_SUPABASE_URL:"https://"+live+".supabase.co"},{SKIPLOGIC_STAGING_PROJECT_REF:live},{SUPABASE_URL:undefined},{NEXT_PUBLIC_SUPABASE_PROJECT_URL:"https://"+live+".supabase.co"}])assert.throws(()=>check(patch),/Unsafe staging/);
});
test("credentials are bound to the legacy project and key role",()=>{
 for(const patch of [{SUPABASE_SERVICE_ROLE_KEY:jwt("service_role",live)},{NEXT_PUBLIC_SUPABASE_ANON_KEY:jwt("service_role",ref)},{NEXT_PUBLIC_SUPABASE_ANON_KEY:"invalid"},{SUPABASE_SERVICE_ROLE_KEY:jwt("anon",ref)}])assert.throws(()=>check(patch),/Unsafe staging/);
});
test("live redirects and alternate origins are rejected",()=>{
 for(const patch of [{NEXT_PUBLIC_SITE_URL:"https://skip-logic.app",SKIPLOGIC_STAGING_SITE_ORIGIN:"https://skip-logic.app"},{NEXT_PUBLIC_BASE_URL:"https://skip-logic.app"},{NEXT_PUBLIC_SITE_URL:"https://user:pass@skiplogic-staging.example.test"},{NEXT_PUBLIC_SITE_URL:"https://skiplogic-staging.example.test/path"}])assert.throws(()=>check(patch),/Unsafe staging/);
});
test("actual mail, Xero and mapping credentials are rejected",()=>{
 for(const patch of [{RESEND_API_KEY:"re_real"},{XERO_CLIENT_SECRET:"fixture"},{XERO_CLIENT_ID:"fixture"},{GOOGLE_MAPS_API_KEY:"fixture"},{TERM_HIRE_SEND_ENABLED:"true"},{TERM_HIRE_XERO_ENABLED:"true"},{RESEND_WEBHOOK_SECRET:"whsec_fixture"}])assert.throws(()=>check(patch),/Unsafe staging/);
});
test("disabled mode rejects real payment keys and checkout",()=>{
 for(const patch of [{STRIPE_SECRET_KEY:"sk_live_example"},{STRIPE_SECRET_KEY:"sk_test_example"},{NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:"pk_live_example"},{TERM_HIRE_EXTENSION_CHECKOUT_ENABLED:"true"},{STRIPE_WEBHOOK_SECRET:"whsec_fixture"}])assert.throws(()=>check(patch),/Unsafe staging/);
});
test("separate stripe-test mode allows test-only payment configuration",()=>{
 assert.equal(check({SKIPLOGIC_STAGING_PROVIDER_MODE:"stripe-test",STRIPE_SECRET_KEY:"sk_test_example",NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:"pk_test_example",TERM_HIRE_EXTENSION_CHECKOUT_ENABLED:"true"}),true);
 for(const patch of [{STRIPE_SECRET_KEY:"sk_live_example"},{STRIPE_SECRET_KEY:"rk_live_example"},{NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:"pk_live_example"},{RESEND_API_KEY:"re_real"},{XERO_CLIENT_ID:"fixture"}])assert.throws(()=>check({SKIPLOGIC_STAGING_PROVIDER_MODE:"stripe-test",STRIPE_SECRET_KEY:"sk_test_example",...patch}),/Unsafe staging/);
});
test("failure never includes credential contents",()=>{
 const secret="sk_live_super_sensitive_example";
 assert.throws(()=>check({STRIPE_SECRET_KEY:secret}),e=>!e.message.includes(secret));
});
