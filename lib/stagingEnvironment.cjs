// Server/build-only validation for the isolated staging deployment.
// Never log credentials. Production/default mode is unchanged.
const FIXTURE_STRIPE = "sk_test_fixture_only";
const FIXTURE_PUBLISHABLE = "pk_test_fixture_only";
const FIXTURE_RESEND = "re_fixture_only";
const INTERNAL_BRANCH = "internal-launch-readiness";
const LIVE_SITE_HOSTS = new Set(["skip-logic.app", "www.skip-logic.app", "skip-logic.vercel.app"]);

function fail(message) { throw new Error("Unsafe staging configuration: " + message); }
function origin(value, key) {
  let u;
  try { u = new URL(value); } catch { fail(key + " must be an explicit absolute HTTPS origin"); }
  if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash || u.port) {
    fail(key + " must be an HTTPS origin without a path, credentials, or query");
  }
  return u.origin;
}
function requireLegacyKey(value, role, ref, name) {
  let payload;
  try {
    const parts = String(value || "").split(".");
    if (parts.length !== 3 || parts.some(x => !x)) throw Error();
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch { fail(name + " must be a staging legacy JWT API key"); }
  // This is a configuration consistency check, not authentication or signature validation.
  if (payload.role !== role || payload.ref !== ref) fail(name + " is for the wrong project or role");
}
function mustBeUnset(env, keys) {
  for (const name of keys) if (String(env[name] || "").trim()) fail(name + " must be unset for this staging mode");
}

function assertStagingEnvironment(env = process.env) {
  const required = env.SKIPLOGIC_REQUIRE_STAGING === "1" ||
    (env.VERCEL === "1" && env.VERCEL_GIT_COMMIT_REF === INTERNAL_BRANCH);
  if (env.SKIPLOGIC_DEPLOYMENT_MODE !== "staging") {
    if (required) fail("the development branch requires SKIPLOGIC_DEPLOYMENT_MODE=staging");
    return false;
  }
  const ref = env.SKIPLOGIC_STAGING_PROJECT_REF;
  const liveRef = env.SKIPLOGIC_PRODUCTION_PROJECT_REF;
  if (!/^[a-z0-9]{20}$/.test(ref || "") || !/^[a-z0-9]{20}$/.test(liveRef || "") || ref === liveRef) {
    fail("explicit, distinct staging and production Supabase project refs are required");
  }
  const dbOrigin = "https://" + ref + ".supabase.co";
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"]) {
    if (origin(env[name], name) !== dbOrigin) fail(name + " does not match the staging project");
  }
  if (env.NEXT_PUBLIC_SUPABASE_PROJECT_URL && origin(env.NEXT_PUBLIC_SUPABASE_PROJECT_URL,"NEXT_PUBLIC_SUPABASE_PROJECT_URL") !== dbOrigin) {
    fail("alternate Supabase URL does not match staging");
  }
  requireLegacyKey(env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "anon", ref, "NEXT_PUBLIC_SUPABASE_ANON_KEY");
  requireLegacyKey(env.SUPABASE_SERVICE_ROLE_KEY, "service_role", ref, "SUPABASE_SERVICE_ROLE_KEY");
  const appOrigin = origin(env.NEXT_PUBLIC_SITE_URL, "NEXT_PUBLIC_SITE_URL");
  if (LIVE_SITE_HOSTS.has(new URL(appOrigin).hostname) || appOrigin !== origin(env.SKIPLOGIC_STAGING_SITE_ORIGIN,"SKIPLOGIC_STAGING_SITE_ORIGIN")) {
    fail("site origin must be the explicit separate staging site, not a live SkipLogic domain");
  }
  for (const name of ["NEXT_PUBLIC_APP_URL","NEXT_PUBLIC_BASE_URL"]) {
    if (env[name] && origin(env[name], name) !== appOrigin) fail(name + " does not match staging");
  }
  const mode = env.SKIPLOGIC_STAGING_PROVIDER_MODE || "disabled";
  if (!["disabled","stripe-test"].includes(mode)) fail("unknown provider mode");
  // Resend has no test-mode API key; real sends and Xero access are blocked until a
  // separately reviewed provider-specific sandbox gate is implemented.
  if (env.RESEND_API_KEY && env.RESEND_API_KEY !== FIXTURE_RESEND) fail("live Resend keys are not permitted");
  mustBeUnset(env,["RESEND_WEBHOOK_SECRET","XERO_CLIENT_ID","XERO_CLIENT_SECRET","XERO_REDIRECT_URI","GOOGLE_MAPS_API_KEY"]);
  for (const flag of ["TERM_HIRE_SEND_ENABLED","TERM_HIRE_XERO_ENABLED"]) {
    if (env[flag] === "true") fail(flag + " must remain off");
  }
  if (mode === "disabled") {
    if (env.STRIPE_SECRET_KEY !== FIXTURE_STRIPE) fail("use the non-working Stripe fixture key in disabled mode");
    if (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY && env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY !== FIXTURE_PUBLISHABLE) fail("use the non-working publishable Stripe fixture key");
    if (env.TERM_HIRE_EXTENSION_CHECKOUT_ENABLED === "true") fail("checkout must remain off in disabled mode");
    mustBeUnset(env,["STRIPE_WEBHOOK_SECRET","STRIPE_CONNECT_WEBHOOK_SECRET","STRIPE_CONNECT_CLIENT_ID","STRIPE_CONNECT_OAUTH_STATE_SECRET"]);
  } else {
    if (!/^(?:sk|rk)_test_/.test(env.STRIPE_SECRET_KEY || "") || env.STRIPE_SECRET_KEY === FIXTURE_STRIPE) fail("a dedicated Stripe test-mode secret key is required");
    if (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY && !/^pk_test_/.test(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)) fail("Stripe publishable key must be test-mode");
  }
  return true;
}
module.exports = { assertStagingEnvironment };
