import test from "node:test";
import assert from "node:assert/strict";
import { isAuthorizedCronRequest } from "../lib/cronAccess.mjs";

const req = authorization => ({ headers: { authorization } });
test("allows the configured bearer secret", () => {
  assert.equal(isAuthorizedCronRequest(req("Bearer mock-secret"), "mock-secret"), true);
});
test("rejects missing and incorrect bearer headers", () => {
  for (const header of [undefined, "", "Bearer other-secret", "Basic mock-secret", ["Bearer mock-secret"]]) {
    assert.equal(isAuthorizedCronRequest(req(header), "mock-secret"), false);
  }
});
test("rejects missing and blank configuration even with a matching-looking header", () => {
  for (const secret of [null, "", " ", 123]) {
    assert.equal(isAuthorizedCronRequest(req("Bearer " + secret), secret), false);
  }
});
test("rejects differing UTF-8 length without throwing", () => {
  assert.equal(isAuthorizedCronRequest(req("Bearer é"), "xx"), false);
});
