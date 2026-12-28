// lib/xeroOAuth.js
import { getSupabaseAdmin } from "./supabaseAdmin";
import {randomUUID} from "node:crypto";
import {authenticationEventId,organisationChoices} from "./xeroConnectionSecurity.mjs";
export {makeVerifier,makeChallenge} from "./xeroConnectionSecurity.mjs";

const AUTHORIZE_URL = "https://login.xero.com/identity/connect/authorize";
const TOKEN_URL = "https://identity.xero.com/connect/token";
const CONNECTIONS_URL = "https://api.xero.com/connections";

export function buildAuthorizeUrl({ state, codeChallenge }) {
  const clientId = process.env.XERO_CLIENT_ID;
  const redirectUri = process.env.XERO_REDIRECT_URI;

  if (!clientId) throw new Error("Missing XERO_CLIENT_ID");
  if (!redirectUri) throw new Error("Missing XERO_REDIRECT_URI");

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: [
      "offline_access",
      "accounting.transactions",
      "accounting.contacts",
      "accounting.settings",
    ].join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCodeForToken({ code, codeVerifier }) {
  const clientId = process.env.XERO_CLIENT_ID;
  const clientSecret = process.env.XERO_CLIENT_SECRET;
  const redirectUri = process.env.XERO_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error("Missing Xero env vars (XERO_CLIENT_ID / XERO_CLIENT_SECRET / XERO_REDIRECT_URI)");
  }

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error("Xero token exchange failed");
  }

  if (!json.access_token || !json.refresh_token || !Number.isFinite(Number(json.expires_in)) || Number(json.expires_in)<=0) throw Error("Xero returned incomplete credentials");
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_in: json.expires_in,
    scope: json.scope,
  };
}

export async function refreshAccessToken(refreshToken) {
  const clientId = process.env.XERO_CLIENT_ID;
  const clientSecret = process.env.XERO_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Missing XERO_CLIENT_ID or XERO_CLIENT_SECRET");

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error("Xero refresh failed; retry or reconnect the organisation");
  }

  if (!json.access_token || !json.refresh_token || !Number.isFinite(Number(json.expires_in)) || Number(json.expires_in)<=0) throw Error("Xero returned incomplete credentials");
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_in: json.expires_in,
  };
}

export async function fetchConnections(accessToken) {
  const url = new URL(CONNECTIONS_URL);
  url.searchParams.set("authEventId", authenticationEventId(accessToken));
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !Array.isArray(json)) throw new Error("Could not fetch Xero connections");
  return organisationChoices(json);
}

const columns = "id,subscriber_id,tenant_id,tenants,access_token,refresh_token,expires_at,connection_revision,refresh_lease_id,refresh_lease_until";
export async function getXeroConnection(subscriberId) {
  const {data,error}=await getSupabaseAdmin().from("xero_connections").select(columns).eq("subscriber_id",subscriberId).maybeSingle();
  if(error) throw Error("Failed to load Xero connection");
  return data||null;
}

export function noActiveLease(query, now = new Date().toISOString()) {
  return query.or(`refresh_lease_until.is.null,refresh_lease_until.lt.${now}`);
}

// Compare-and-swap; never upsert during refresh or reconnect. A disconnected
// connection must not be resurrected by a slow response.
export async function saveXeroConnection({subscriberId,tenantId,tenants,accessToken,refreshToken,expiresAtIso,expectedRevision}) {
  const table=getSupabaseAdmin().from("xero_connections");
  const value={subscriber_id:subscriberId,tenant_id:tenantId||null,tenants,access_token:accessToken,
    refresh_token:refreshToken,expires_at:expiresAtIso,updated_at:new Date().toISOString(),connection_revision:randomUUID(),
    refresh_lease_id:null,refresh_lease_until:null};
  const query=expectedRevision===null?table.insert(value):
    noActiveLease(table.update(value).eq("subscriber_id",subscriberId).eq("connection_revision",expectedRevision));
  const {data,error}=await query.select("id").maybeSingle();
  if(error?.code==="23505") throw Error("Xero organisation or connection is already associated with a workspace");
  if(error||!data) throw Error("Xero connection changed while authorising; reconnect again");
}

function client(row) {return {tenantId:row.tenant_id||null,accessToken:row.access_token,tenants:row.tenants||[]};}
function fresh(row) {return row && Date.parse(row.expires_at)-Date.now()>120_000;}
export async function getValidXeroClient(subscriberId) {
  const row=await getXeroConnection(subscriberId);
  if(!row) throw Error("Xero not connected");
  if(fresh(row)) return client(row);
  const db=getSupabaseAdmin(), lease=randomUUID(), now=new Date().toISOString();
  const claimed=await noActiveLease(db.from("xero_connections").update({refresh_lease_id:lease,
    refresh_lease_until:new Date(Date.now()+90000).toISOString()}).eq("id",row.id).eq("subscriber_id",subscriberId)
    .eq("connection_revision",row.connection_revision),now).select("id").maybeSingle();
  if(claimed.error) throw Error("Could not reserve Xero token refresh");
  if(!claimed.data) {
    const latest=await getXeroConnection(subscriberId);
    if(fresh(latest)) return client(latest);
    throw Error("Xero connection is refreshing; please retry shortly");
  }
  const matchLease = query=>query.eq("id",row.id).eq("subscriber_id",subscriberId)
    .eq("connection_revision",row.connection_revision).eq("refresh_lease_id",lease);
  try {
    const refreshed=await refreshAccessToken(row.refresh_token);
    const value={access_token:refreshed.access_token,refresh_token:refreshed.refresh_token,
      expires_at:new Date(Date.now()+Number(refreshed.expires_in)*1000).toISOString(),updated_at:new Date().toISOString(),
      refresh_lease_id:null,refresh_lease_until:null,connection_revision:randomUUID()};
    const {data,error}=await matchLease(db.from("xero_connections").update(value)).select(columns).maybeSingle();
    if(error||!data) throw Error("Xero connection changed during refresh; please retry or reconnect");
    return client(data);
  } catch(e) {
    // Release only our own lease. If release fails the lease expires automatically.
    try {await matchLease(db.from("xero_connections").update({refresh_lease_id:null,refresh_lease_until:null}));} catch {}
    throw e;
  }
}
