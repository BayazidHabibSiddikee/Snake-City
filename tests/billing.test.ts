import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  isStripeCheckoutSessionId,
  readStripeCheckoutConfig,
  retrieveStripeCheckoutSession,
  verifyStripeWebhookSignature,
} from '../server/billing.ts';

test('Stripe checkout config requires server-only values and safe return URLs', () => {
  assert.equal(readStripeCheckoutConfig({ STRIPE_SECRET_KEY: 'sk_test', STRIPE_PRICE_ID: 'price_1' }), null);
  const config = readStripeCheckoutConfig({
    STRIPE_SECRET_KEY: 'sk_test',
    STRIPE_PRICE_ID: 'price_1',
    STRIPE_SUCCESS_URL: 'https://snakecity.example/success',
    STRIPE_CANCEL_URL: 'https://snakecity.example/cancel',
  });
  assert.deepEqual(config, {
    secretKey: 'sk_test',
    priceId: 'price_1',
    successUrl: 'https://snakecity.example/success',
    cancelUrl: 'https://snakecity.example/cancel',
  });
  assert.equal(
    readStripeCheckoutConfig({
      STRIPE_SECRET_KEY: 'sk_test',
      STRIPE_PRICE_ID: 'price_1',
      STRIPE_SUCCESS_URL: 'http://attacker.example/success',
      STRIPE_CANCEL_URL: 'https://snakecity.example/cancel',
    }),
    null,
  );
});

test('Stripe webhook signatures accept a valid fresh signature and reject tampering or replay', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ id: 'evt_test', type: 'checkout.session.completed' });
  const timestamp = 1_700_000_000;
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  const header = `t=${timestamp},v1=${signature}`;
  assert.equal(verifyStripeWebhookSignature(body, header, secret, timestamp), true);
  assert.equal(verifyStripeWebhookSignature(`${body} `, header, secret, timestamp), false);
  assert.equal(verifyStripeWebhookSignature(body, header, secret, timestamp + 301), false);
});

test('Stripe checkout session verification only accepts paid sessions and safe ids', async () => {
  assert.equal(isStripeCheckoutSessionId('cs_test_123'), true);
  assert.equal(isStripeCheckoutSessionId('evt_test_123'), false);
  assert.equal(isStripeCheckoutSessionId('cs_test/123'), false);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://api.stripe.com/v1/checkout/sessions/cs_test_123');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer sk_test');
    return new Response(JSON.stringify({ id: 'cs_test_123', status: 'complete', payment_status: 'paid' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    assert.deepEqual(
      await retrieveStripeCheckoutSession(
        {
          secretKey: 'sk_test',
          priceId: 'price_1',
          successUrl: 'https://snakecity.example/success',
          cancelUrl: 'https://snakecity.example/cancel',
        },
        'cs_test_123',
      ),
      {
        id: 'cs_test_123',
        status: 'complete',
        paymentStatus: 'paid',
        supporter: true,
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
