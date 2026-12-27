import Stripe from "stripe";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin";
import { reconcileEvent } from "../../../lib/subscriptionBilling.mjs";

export const config = {
  api: { bodyParser: false },
};

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: "2024-06-20" });

function mustEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

// Previously issued platform-account extension checkouts must never reopen operational hires.
// Test events are ignored; genuine legacy live payments require manual reconciliation.
// New recovery payments are handled only by the verified Connect-account webhook.
function handleTermHireCheckoutCompleted(_supabase,session){
  if(session?.metadata?.flow!=="term_hire_extension")return {handled:false};
  if(session.livemode!==true||!String(session.id||"").startsWith("cs_live_"))return {handled:true,ok:true,reason:"Legacy test payment ignored"};
  throw Error("Legacy live term hire payment requires manual reconciliation");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");

  try {
    const webhookSecret = mustEnv("STRIPE_WEBHOOK_SECRET");
    const rawBody = await readRawBody(req);
    const sig = req.headers["stripe-signature"];

    if (!sig) return res.status(400).send("Missing stripe-signature header");

    let event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
    } catch (err) {
      return res.status(400).send("Webhook signature verification failed");
    }

    const supabase = getSupabaseAdmin();

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;

      const termHireResult = await handleTermHireCheckoutCompleted(supabase, session);
      if (termHireResult.handled) {
        return res.status(200).json({ ok: true, term_hire: termHireResult });
      }

    }
    const result = await reconcileEvent(supabase, stripe, event);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error(err);
    return res.status(500).send("Webhook processing failed");
  }
}
