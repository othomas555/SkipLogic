import { getSupabaseAdmin } from "./supabaseAdmin";
import { authorizeOfficeRequest } from "./officeAccess.mjs";

/** Resolve verified, active office membership from the server-side profile. */
export async function requireOfficeUser(req) {
  try {
    return await authorizeOfficeRequest(req, getSupabaseAdmin());
  } catch {
    return { ok: false, error: "Auth error" };
  }
}
