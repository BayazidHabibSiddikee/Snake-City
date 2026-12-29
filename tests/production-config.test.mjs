import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/verify-production-config.mjs', import.meta.url));

function run(overrides) {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, ...overrides },
  });
}

test('production config verifier accepts a safe public deployment and Stripe checkout', () => {
  const result = run({
    NODE_ENV: 'production',
    PUBLIC_DOMAIN: 'play.snakecity.example',
    TLS_CONTACT_EMAIL: 'ops@snakecity.example',
    ARENA_ALLOWED_ORIGINS: 'https://play.snakecity.example',
    ARENA_REQUIRE_ORIGIN: 'true',
    VITE_SERVER_CHECKOUT_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_live_123',
    STRIPE_PRICE_ID: 'price_123',
    STRIPE_SUCCESS_URL: 'https://play.snakecity.example/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
    STRIPE_CANCEL_URL: 'https://play.snakecity.example/?checkout=cancel',
    STRIPE_WEBHOOK_SECRET: 'whsec_123',
  });
  assert.equal(result.status, 0, result.stderr);
});

test('production config rejects Stripe test keys in production mode', () => {
  const result = run({
    NODE_ENV: 'production',
    PUBLIC_DOMAIN: 'play.snakecity.example',
    TLS_CONTACT_EMAIL: 'ops@snakecity.example',
    ARENA_ALLOWED_ORIGINS: 'https://play.snakecity.example',
    ARENA_REQUIRE_ORIGIN: 'true',
    VITE_SERVER_CHECKOUT_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_123',
    STRIPE_PRICE_ID: 'price_123',
    STRIPE_SUCCESS_URL: 'https://play.snakecity.example/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
    STRIPE_CANCEL_URL: 'https://play.snakecity.example/?checkout=cancel',
    STRIPE_WEBHOOK_SECRET: 'whsec_123',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /live Stripe key/);
});

test('production config verifier fails closed for missing checkout secrets and unsafe origins', () => {
  const result = run({
    PUBLIC_DOMAIN: 'play.snakecity.example',
    TLS_CONTACT_EMAIL: 'ops@snakecity.example',
    ARENA_ALLOWED_ORIGINS: 'https://other.example',
    ARENA_REQUIRE_ORIGIN: 'false',
    VITE_SERVER_CHECKOUT_ENABLED: 'true',
    STRIPE_SECRET_KEY: '',
    STRIPE_PRICE_ID: '',
    STRIPE_SUCCESS_URL: '',
    STRIPE_CANCEL_URL: '',
    STRIPE_WEBHOOK_SECRET: '',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /STRIPE_SECRET_KEY/);
  assert.match(result.stderr, /ARENA_ALLOWED_ORIGINS/);
});

test('public config rejects an enabled private browser relay', () => {
  const result = run({
    PUBLIC_DOMAIN: 'play.snakecity.example',
    TLS_CONTACT_EMAIL: 'ops@snakecity.example',
    ARENA_ALLOWED_ORIGINS: 'https://play.snakecity.example',
    ARENA_REQUIRE_ORIGIN: 'true',
    BROWSER_RELAY_MODE: 'private',
    VITE_SERVER_CHECKOUT_ENABLED: 'false',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /BROWSER_RELAY_MODE/);
});


test('public preflight rejects invalid arena budgets, proxy hops and non-origin URL paths', () => {
  const result = run({
    NODE_ENV:'production',
    PUBLIC_DOMAIN:'play.snakecity.example',
    TLS_CONTACT_EMAIL:'ops@snakecity.example',
    ARENA_ALLOWED_ORIGINS:'https://play.snakecity.example,https://other.example/path',
    ARENA_REQUIRE_ORIGIN:'true',
    BROWSER_RELAY_MODE:'disabled',
    ARENA_MAX_CONNECTIONS:'9999',
    ARENA_MAX_ROOMS:'1.5',
    ARENA_MAX_FILE_BYTES:'-1',
    TRUST_PROXY_HOPS:'5',
    VITE_SERVER_CHECKOUT_ENABLED:'false',
  });
  assert.equal(result.status,1);
  for(const name of ['ARENA_ALLOWED_ORIGINS','ARENA_MAX_CONNECTIONS','ARENA_MAX_ROOMS','ARENA_MAX_FILE_BYTES','TRUST_PROXY_HOPS'])assert.match(result.stderr,new RegExp(name));
});
