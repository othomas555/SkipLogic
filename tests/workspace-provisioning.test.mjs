import test from "node:test";
import assert from "node:assert/strict";
import { provisionWorkspace } from "../lib/workspaceProvisioning.mjs";

const user = { id: "verified-user", email: "owner@example.test", email_confirmed_at: "2026-01-01" };
const req = { method: "POST", headers: { authorization: "Bearer valid" }, body: { company_name: " Example Skips ", full_name: " Jane Smith ", role: "platform_admin", subscriber_id: "victim", email: "spoof@example.test" } };
function mock({ authUser = user, authError = null, rpcError = null, result = { subscriber_id: "new-company", already: false } } = {}) {
  const calls = [];
  return { calls, auth: { getUser: async token => { calls.push(["auth", token]); return { data: { user: authUser }, error: authError }; } }, rpc: async (name, args) => { calls.push([name, args]); return { data: result, error: rpcError }; } };
}
test("valid registration sends only verified identity and company details", async () => {
  const c = mock();
  const res = await provisionWorkspace(req, c);
  assert.equal(res.status, 200);
  assert.deepEqual(c.calls[1], ["provision_subscriber_workspace", { p_user_id: user.id, p_email: user.email, p_company_name: "Example Skips", p_full_name: "Jane Smith" }]);
  assert.equal(res.body.subscriber_id, "new-company");
});
test("existing workspace result is returned without creating another account", async () => {
  const r = await provisionWorkspace(req, mock({ result: { subscriber_id: "existing-company", already: true } }));
  assert.deepEqual(r.body, { ok: true, subscriber_id: "existing-company", already: true });
});
test("unauthenticated or malformed header invokes no RPC", async () => {
  for (const header of [undefined, "Basic x", "Bearer x y"]) {
    const c = mock();
    assert.equal((await provisionWorkspace({ ...req, headers: { authorization: header } }, c)).status, 401);
    assert.equal(c.calls.length, 0);
  }
});
test("unconfirmed email is denied before provisioning", async () => {
  const c = mock({ authUser: { ...user, email_confirmed_at: null } });
  assert.equal((await provisionWorkspace(req, c)).status, 403);
  assert.equal(c.calls.length, 1);
});
test("invalid session fails closed", async () => {
  const c = mock({ authError: "bad-token" });
  assert.equal((await provisionWorkspace(req, c)).status, 401);
  assert.equal(c.calls.length, 1);
});
test("blank, nonstring or oversized company and name are rejected", async () => {
  for (const body of [{ company_name: "", full_name: "A" }, { company_name: 123, full_name: "A" }, { company_name: "A", full_name: "x".repeat(201) }]) {
    const c = mock();
    assert.equal((await provisionWorkspace({ ...req, body }, c)).status, 400);
    assert.equal(c.calls.length, 1);
  }
});
test("RPC denial is not exposed as an internal error", async () => {
  const r = await provisionWorkspace(req, mock({ rpcError: { code: "42501", message: "private details" } }));
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "Workspace access denied");
});
test("RPC failure or missing result offers a retry without leaking internal data", async () => {
  for (const c of [mock({ rpcError: { message: "private details" } }), mock({ result: null })]) {
    const r = await provisionWorkspace(req, c);
    assert.equal(r.status, 503);
    assert.ok(!JSON.stringify(r).includes("private details"));
  }
});
test("GET is not accepted", async () => {
  const c = mock();
  assert.equal((await provisionWorkspace({ ...req, method: "GET" }, c)).status, 405);
  assert.equal(c.calls.length, 0);
});
