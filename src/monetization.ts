/** Public, provider-agnostic monetization hooks for the launch build. */
export const SUPPORTER_CHECKOUT_URL = (import.meta.env.VITE_SUPPORTER_CHECKOUT_URL ?? '').trim();
export const SERVER_CHECKOUT_ENABLED = String(import.meta.env.VITE_SERVER_CHECKOUT_ENABLED ?? '').toLowerCase() === 'true';

export function hasSupporterCheckout(): boolean {
  return /^https:\/\//i.test(SUPPORTER_CHECKOUT_URL);
}

export function hasServerCheckout(): boolean {
  return SERVER_CHECKOUT_ENABLED;
}
