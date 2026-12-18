# SnakeCity monetization launch

SnakeCity currently supports one honest revenue path: a voluntary one-time
supporter contribution. The checkout does not unlock gameplay power, advertise
an entitlement that does not exist, or require an account. This keeps the beta
commercially usable while the operator decides whether a future paid product
needs accounts and durable entitlements.

## Fastest launch: hosted payment link

Create a one-time payment link with Stripe, Paddle, PayPal, or another provider
that the operator has reviewed. Build the web app with:

```dotenv
VITE_SUPPORTER_CHECKOUT_URL=https://your-provider.example/checkout
```

The main menu then shows **Support SnakeCity** and opens the provider checkout.
The URL must be HTTPS. Configure the provider's receipt, refund, tax, currency,
and customer-support details before publishing it.

## Server-owned Stripe Checkout

For a Stripe Price and Checkout Session created by the SnakeCity server, set all
of these values in the private deployment environment:

```dotenv
NODE_ENV=production
VITE_SERVER_CHECKOUT_ENABLED=true
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PRICE_ID=price_...
STRIPE_SUCCESS_URL=https://play.example.com/?checkout=success&session_id={CHECKOUT_SESSION_ID}
STRIPE_CANCEL_URL=https://play.example.com/?checkout=cancel
STRIPE_WEBHOOK_SECRET=whsec_...
```

Configure the Stripe webhook endpoint as:

```text
https://play.example.com/api/billing/webhook
```

Subscribe to `checkout.session.completed`. SnakeCity verifies the webhook
signature and acknowledges the event, but it does not persist supporter
entitlements yet. Do not market supporter status as a paid feature until an
account and entitlement store are deliberately added.

Validate before starting the public Compose profile:

```bash
set -a; . ./.env; set +a
npm run verify:production-config
```

The verifier rejects placeholder domains, unsafe origins, missing Stripe values,
and Stripe test keys when `NODE_ENV=production`. Use a separate staging
environment for test-mode payments.

## Operator launch checklist

- Use a live provider account and a reviewed one-time price.
- Publish the legal operator name, support address, refund policy, tax handling,
  currency, and age requirements.
- Test a successful payment and a cancelled payment in staging.
- Confirm the webhook reaches `/api/billing/webhook` and Stripe sees a 2xx reply.
- Keep `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` server-only; never put
  them in Vite variables or commit `.env`.
- Re-run the production verifier after any payment or domain change.
