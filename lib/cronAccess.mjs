import { timingSafeEqual } from "node:crypto";

/** Require a configured server-only secret for scheduled tasks; fail closed. */
export function isAuthorizedCronRequest(req, secret = process.env.CRON_SECRET) {
  const header = req?.headers?.authorization;
  if (typeof secret !== "string" || secret.trim().length === 0 || typeof header !== "string") {
    return false;
  }
  const supplied = Buffer.from(header, "utf8");
  const expected = Buffer.from("Bearer " + secret, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
