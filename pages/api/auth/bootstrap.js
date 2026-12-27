import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { provisionWorkspace } from "../../../lib/workspaceProvisioning.mjs";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  try {
    const result = await provisionWorkspace(req, getSupabaseAdmin());
    return res.status(result.status).json(result.body);
  } catch {
    return res.status(503).json({
      ok: false,
      error: "Company setup is temporarily unavailable. Please sign in again to retry.",
    });
  }
}
