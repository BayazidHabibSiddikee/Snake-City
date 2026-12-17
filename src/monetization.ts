/** Public, provider-agnostic monetization hooks for the launch build. */
export const SUPPORTER_CHECKOUT_URL = (import.meta.env.VITE_SUPPORTER_CHECKOUT_URL ?? '').trim();

export function hasSupporterCheckout(): boolean {
  return /^https:\/\//i.test(SUPPORTER_CHECKOUT_URL);
}
