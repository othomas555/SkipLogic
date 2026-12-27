import {requireOfficeUser} from "../../../../lib/requireOfficeUser";
// pages/api/settings/emails/resend-domains.js
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function resendFetch(path, { method = "GET", body } = {}) {
  const apiKey = process.env.RESEND_API_KEY;
  assert(apiKey, "Missing RESEND_API_KEY env var");

  const res = await fetch(`https://api.resend.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

export default async function handler(req, res) {
  const supabaseAdmin = getSupabaseAdmin();
  const authz = await requireOfficeUser(req,{billingRecovery:true});
  if(authz.ok && authz.profile.role!=="platform_admin") return res.status(403).json({ok:false,error:"Platform administrator access required"});
  if (!authz.ok) return res.status(authz.status || 401).json({ ok: false, error: authz.error });

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = String(body.action || "");

    if (req.method === "POST" && action === "list") {
      const r = await resendFetch("/domains", { method: "GET" });
      if (!r.ok) return res.status(400).json({ ok: false, error: "Resend list failed", details: r.json });
      return res.status(200).json({ ok: true, data: r.json });
    }

    if (req.method === "POST" && action === "create") {
      const name = String(body.name || "").trim();
      assert(name, "Missing domain name");
      const r = await resendFetch("/domains", { method: "POST", body: { name } });
      if (!r.ok) return res.status(400).json({ ok: false, error: "Resend create failed", details: r.json });
      return res.status(200).json({ ok: true, data: r.json });
    }

    if (req.method === "POST" && action === "get") {
      const domain_id = String(body.domain_id || "").trim();
      assert(domain_id, "Missing domain_id");
      const r = await resendFetch(`/domains/${domain_id}`, { method: "GET" });
      if (!r.ok) return res.status(400).json({ ok: false, error: "Resend get failed", details: r.json });
      return res.status(200).json({ ok: true, data: r.json });
    }

    if (req.method === "POST" && action === "verify") {
      const domain_id = String(body.domain_id || "").trim();
      assert(domain_id, "Missing domain_id");
      const r = await resendFetch(`/domains/${domain_id}/verify`, { method: "POST" });
      if (!r.ok) return res.status(400).json({ ok: false, error: "Resend verify failed", details: r.json });
      return res.status(200).json({ ok: true, data: r.json });
    }

    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (e) {
    return res.status(400).json({ ok: false, error: e?.message || String(e) });
  }
}
