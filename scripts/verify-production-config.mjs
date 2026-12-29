#!/usr/bin/env node

const env = process.env;
const errors = [];

function required(name) {
  const value = String(env[name] ?? '').trim();
  if (!value || value.includes('example.com') || value.includes('your-domain')) {
    errors.push(`${name} must be set to a real deployment value.`);
  }
  return value;
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

const domain = required('PUBLIC_DOMAIN');
const contactEmail = required('TLS_CONTACT_EMAIL');
if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
  errors.push('TLS_CONTACT_EMAIL must be a valid email address.');
}

if (domain) {
  try {
    const parsed = new URL(`https://${domain}`);
    if (parsed.hostname !== domain || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      errors.push('PUBLIC_DOMAIN must be a bare DNS hostname without a scheme or path.');
    }
  } catch {
    errors.push('PUBLIC_DOMAIN must be a valid DNS hostname.');
  }
}

const allowedOrigins = String(env.ARENA_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
if (env.ARENA_REQUIRE_ORIGIN !== 'true') {
  errors.push('ARENA_REQUIRE_ORIGIN must be true for a public deployment.');
}
if (domain && !allowedOrigins.includes(`https://${domain}`)) {
  errors.push('ARENA_ALLOWED_ORIGINS must include the public HTTPS origin.');
}
for (const origin of allowedOrigins) {
  if (!isHttpsUrl(origin)) errors.push(`ARENA_ALLOWED_ORIGINS contains a non-HTTPS origin: ${origin}`);
}

if (env.BROWSER_RELAY_MODE && env.BROWSER_RELAY_MODE !== 'disabled') {
  errors.push('BROWSER_RELAY_MODE must be disabled for a public deployment.');
}

const hostedCheckout = String(env.VITE_SUPPORTER_CHECKOUT_URL ?? '').trim();
if (hostedCheckout && !isHttpsUrl(hostedCheckout)) {
  errors.push('VITE_SUPPORTER_CHECKOUT_URL must be HTTPS when configured.');
}

if (String(env.VITE_SERVER_CHECKOUT_ENABLED ?? '').toLowerCase() === 'true') {
  const stripeSecret = required('STRIPE_SECRET_KEY');
  const stripePrice = required('STRIPE_PRICE_ID');
  const successUrl = required('STRIPE_SUCCESS_URL');
  const cancelUrl = required('STRIPE_CANCEL_URL');
  const webhookSecret = required('STRIPE_WEBHOOK_SECRET');
  if (stripeSecret && !/^sk_(test|live)_/.test(stripeSecret)) errors.push('STRIPE_SECRET_KEY must be a Stripe secret key.');
  if (stripeSecret && env.NODE_ENV === 'production' && stripeSecret.startsWith('sk_test_')) {
    errors.push('STRIPE_SECRET_KEY must use a live Stripe key when NODE_ENV=production.');
  }
  if (stripePrice && !/^price_[A-Za-z0-9]+$/.test(stripePrice)) errors.push('STRIPE_PRICE_ID must be a Stripe Price id.');
  if (successUrl && (!isHttpsUrl(successUrl) || !successUrl.includes('{CHECKOUT_SESSION_ID}'))) {
    errors.push('STRIPE_SUCCESS_URL must be HTTPS and include {CHECKOUT_SESSION_ID}.');
  }
  if (cancelUrl && !isHttpsUrl(cancelUrl)) errors.push('STRIPE_CANCEL_URL must be HTTPS.');
  if (webhookSecret && !/^whsec_/.test(webhookSecret)) errors.push('STRIPE_WEBHOOK_SECRET must be a Stripe webhook secret.');
}

if (errors.length > 0) {
  console.error('SnakeCity production configuration is not ready:');
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log('SnakeCity production configuration passed: HTTPS, origins, and enabled checkout settings are valid.');
}
