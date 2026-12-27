// Stripe Connect financial control is limited to the same roles as subscription billing.
export function canManageConnect(auth) {
  return auth?.ok === true && ["owner", "platform_admin"].includes(auth.profile?.role);
}
export function isStripeManaged(account, accountId) {
  if (!account || !accountId || account.id !== accountId || account.deleted) return false;
  const liability = account.controller?.losses?.payments;
  return liability == null ? account.type === "standard" : liability === "stripe";
}
export function connectReady(account, accountId) {
  return isStripeManaged(account, accountId) && account.charges_enabled === true && account.payouts_enabled === true;
}
