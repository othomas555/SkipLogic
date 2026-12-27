import test from "node:test";
import assert from "node:assert/strict";
import { authorizeOfficeRequest } from "../lib/officeAccess.mjs";

const request = { headers: { authorization: "Bearer valid-token" }, body: { subscriber_id: "untrusted-tenant", role: "platform_admin" } };
const owner = { id: "auth-user", subscriber_id: "trusted-tenant", role: "owner", is_active: true };
function mock(profile = owner, { authError = false, profileError = false } = {}) {
  const calls = [];
  return {
    calls,
    auth: { getUser: async token => {
      calls.push(["token", token]);
      return authError ? { error: "bad-token" } : { data: { user: { id: "auth-user", user_metadata: { role: "platform_admin" } } } };
    } },
    from(table) {
      calls.push(["table", table]);
      return {
        select(fields) {
          calls.push(["fields", fields]);
          return { eq(key, value) {
            calls.push(["filter", key, value]);
            return { single: async () => profileError ? { error: "db-error" } : { data: profile } };
          } };
        }
      };
    }
  };
}

for (const role of ["owner", "office", "admin", "platform_admin"]) {
  test("active " + role + " receives trusted tenant only", async () => {
    const client = mock({ ...owner, role });
    const result = await authorizeOfficeRequest(request, client);
    assert.equal(result.ok, true);
    assert.equal(result.subscriber_id, "trusted-tenant");
    assert.deepEqual(client.calls[3], ["filter", "id", "auth-user"]);
  });
}

for (const [label, profile] of [
  ["driver", { ...owner, role: "driver" }],
  ["unknown role", { ...owner, role: "unknown" }],
  ["missing role", { ...owner, role: null }],
  ["inactive", { ...owner, is_active: false }],
  ["unknown activation", { ...owner, is_active: null }],
  ["missing tenant", { ...owner, subscriber_id: null }],
  ["wrong profile", { ...owner, id: "different-user" }],
  ["missing profile", null],
]) {
  test("denies " + label, async () => {
    assert.equal((await authorizeOfficeRequest(request, mock(profile))).ok, false);
  });
}

test("rejects missing or malformed bearer header before lookup", async () => {
  for (const authorization of [undefined, "Basic xyz", "Bearer alpha beta", ["Bearer valid-token"]]) {
    const client = mock();
    assert.equal((await authorizeOfficeRequest({ headers: { authorization } }, client)).ok, false);
    assert.deepEqual(client.calls, []);
  }
});
test("invalid token does not query profiles", async () => {
  const client = mock(owner, { authError: true });
  assert.equal((await authorizeOfficeRequest(request, client)).ok, false);
  assert.equal(client.calls.length, 1);
});
test("profile read failure denies access", async () => {
  assert.equal((await authorizeOfficeRequest(request, mock(owner, { profileError: true }))).ok, false);
});
