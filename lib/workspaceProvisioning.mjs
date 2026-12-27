// User identity and ownership are derived exclusively from the verified session.
function trimmed(value, max) {
  if (typeof value !== "string") return "";
  const result = value.trim();
  return result.length <= max ? result : "";
}

export async function provisionWorkspace(req, supabase) {
  if (req?.method !== "POST") return { status: 405, body: { ok: false, error: "Method not allowed" } };
  const bearer = typeof req.headers?.authorization === "string"
    ? req.headers.authorization.match(/^Bearer\s+(\S+)$/i)?.[1] : null;
  if (!bearer) return { status: 401, body: { ok: false, error: "Missing bearer token" } };

  try {
    const { data, error } = await supabase.auth.getUser(bearer);
    const user = data?.user;
    if (error || !user?.id) return { status: 401, body: { ok: false, error: "Invalid session" } };
    const email = trimmed(user.email, 254);
    if (!email || !user.email_confirmed_at) {
      return { status: 403, body: { ok: false, error: "Confirm your email before setting up your company." } };
    }

    const company = trimmed(req.body?.company_name, 200);
    const name = trimmed(req.body?.full_name, 200);
    if (!company || !name) return { status: 400, body: { ok: false, error: "Enter your company name and full name (up to 200 characters each)." } };

    const { data: result, error: provisionError } = await supabase.rpc("provision_subscriber_workspace", {
      p_user_id: user.id,
      p_email: email,
      p_company_name: company,
      p_full_name: name,
    });
    if (provisionError) {
      if (provisionError.code === "42501") return { status: 403, body: { ok: false, error: "Workspace access denied" } };
      return { status: 503, body: { ok: false, error: "Company setup is temporarily unavailable. Please sign in again to retry." } };
    }
    if (!result?.subscriber_id) {
      return { status: 503, body: { ok: false, error: "Company setup did not complete. Please sign in again to retry." } };
    }
    return { status: 200, body: { ok: true, subscriber_id: result.subscriber_id, already: result.already === true } };
  } catch {
    return { status: 503, body: { ok: false, error: "Company setup is temporarily unavailable. Please sign in again to retry." } };
  }
}
