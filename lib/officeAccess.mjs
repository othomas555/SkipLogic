// Server-side office access: never trust a tenant or role supplied by the client.
const OFFICE_ROLES = new Set(["owner", "office", "admin", "platform_admin"]);

export async function authorizeOfficeRequest(req, supabase) {
  try {
    const header = req?.headers?.authorization;
    const token = typeof header === "string" ? header.match(/^Bearer\s+(\S+)$/i)?.[1] : null;
    if (!token) return { ok: false, error: "Missing bearer token" };

    const { data: userData, error: userErr } = await supabase.auth.getUser(token);
    const user = userData?.user;
    if (userErr || !user?.id) return { ok: false, error: "Invalid session" };

    const { data: profile, error: profileErr } = await supabase
      .from("profiles")
      .select("id, subscriber_id, role, is_active")
      .eq("id", user.id)
      .single();

    if (profileErr || !profile || profile.id !== user.id) {
      return { ok: false, error: "Could not verify profile" };
    }
    if (!profile.subscriber_id) return { ok: false, error: "Profile missing subscriber_id" };
    if (profile.is_active !== true) return { ok: false, error: "Profile inactive" };
    if (!OFFICE_ROLES.has(profile.role)) return { ok: false, error: "Office access required" };

    return { ok: true, user, profile, subscriber_id: profile.subscriber_id };
  } catch {
    return { ok: false, error: "Auth error" };
  }
}
