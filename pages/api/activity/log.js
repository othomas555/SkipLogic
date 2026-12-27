import {requireOfficeUser} from "../../../lib/requireOfficeUser";
// pages/api/activity/log.js
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";

function getBearer(req) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method not allowed" });

  const supabaseAdmin = getSupabaseAdmin();

  try {
    const auth=await requireOfficeUser(req);
    if(!auth.ok) return res.status(auth.status||401).json({ok:false,error:auth.error});
    const user_id=auth.user.id;

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const event_type = String(body.event_type || "").trim();
    const entity_type = body.entity_type ? String(body.entity_type) : null;
    const entity_id = body.entity_id ? String(body.entity_id) : null;
    const meta = body.meta && typeof body.meta === "object" ? body.meta : {};

    assert(event_type, "Missing event_type");

    const prof=auth.profile;

    // update last_seen_at
    const nowIso = new Date().toISOString();
    await supabaseAdmin.from("profiles").update({ last_seen_at: nowIso }).eq("id", user_id);

    // insert activity event
    const { data: ev, error: evErr } = await supabaseAdmin
      .from("activity_events")
      .insert({
        subscriber_id: prof.subscriber_id,
        user_id,
        event_type,
        entity_type,
        entity_id,
        meta,
      })
      .select("id, subscriber_id, created_at")
      .maybeSingle();

    if (evErr) throw new Error(evErr.message);

    return res.status(200).json({ ok: true, event: ev });
  } catch (e) {
    return res.status(400).json({ ok: false, error: e?.message || String(e) });
  }
}
