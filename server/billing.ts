import { createHmac, timingSafeEqual } from 'node:crypto';

export interface StripeCheckoutConfig {
  secretKey: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeCheckoutResult {
  id: string;
  url: string;
}

export interface StripeCheckoutSessionSummary {
  id: string;
  status: string | null;
  paymentStatus: string | null;
  supporter: boolean;
}

export function readStripeCheckoutConfig(env: NodeJS.ProcessEnv = process.env): StripeCheckoutConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY?.trim() ?? '';
  const priceId = env.STRIPE_PRICE_ID?.trim() ?? '';
  const successUrl = env.STRIPE_SUCCESS_URL?.trim() ?? '';
  const cancelUrl = env.STRIPE_CANCEL_URL?.trim() ?? '';
  if (!secretKey || !priceId || !successUrl || !cancelUrl) return null;

  try {
    for (const value of [successUrl, cancelUrl]) {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        return null;
      }
    }
  } catch {
    return null;
  }

  return { secretKey, priceId, successUrl, cancelUrl };
}

export async function createStripeCheckoutSession(config: StripeCheckoutConfig): Promise<StripeCheckoutResult> {
  const body = new URLSearchParams({
    mode: 'payment',
    'line_items[0][price]': config.priceId,
    'line_items[0][quantity]': '1',
    success_url: config.successUrl,
    cancel_url: config.cancelUrl,
  });
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const payload = (await response.json().catch(() => ({}))) as { id?: unknown; url?: unknown; error?: { message?: unknown } };
  if (!response.ok || typeof payload.id !== 'string' || typeof payload.url !== 'string') {
    const reason = typeof payload.error?.message === 'string' ? payload.error.message : 'Stripe rejected the checkout request.';
    throw new Error(reason);
  }
  return { id: payload.id, url: payload.url };
}

export function isStripeCheckoutSessionId(value: string): boolean {
  return /^cs_[A-Za-z0-9_]+$/.test(value);
}

export async function retrieveStripeCheckoutSession(
  config: StripeCheckoutConfig,
  sessionId: string,
): Promise<StripeCheckoutSessionSummary> {
  if (!isStripeCheckoutSessionId(sessionId)) throw new Error('Invalid Stripe checkout session id.');
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${config.secretKey}` },
    signal: AbortSignal.timeout(12_000),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    id?: unknown;
    status?: unknown;
    payment_status?: unknown;
    error?: { message?: unknown };
  };
  if (!response.ok || payload.id !== sessionId) {
    const reason = typeof payload.error?.message === 'string' ? payload.error.message : 'Stripe rejected the session lookup.';
    throw new Error(reason);
  }
  const paymentStatus = typeof payload.payment_status === 'string' ? payload.payment_status : null;
  return {
    id: sessionId,
    status: typeof payload.status === 'string' ? payload.status : null,
    paymentStatus,
    supporter: paymentStatus === 'paid',
  };
}

function parseStripeSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  const values = new Map<string, string[]>();
  for (const part of header.split(',')) {
    const [key, value] = part.split('=', 2);
    if (!key || !value) continue;
    const list = values.get(key) ?? [];
    list.push(value);
    values.set(key, list);
  }
  const timestamp = Number(values.get('t')?.[0] ?? NaN);
  const signatures = values.get('v1') ?? [];
  return Number.isSafeInteger(timestamp) && signatures.length > 0 ? { timestamp, signatures } : null;
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parsed = parseStripeSignatureHeader(signatureHeader);
  if (!parsed || Math.abs(nowSeconds - parsed.timestamp) > 300) return false;
  const payload = `${parsed.timestamp}.${typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')}`;
  const expected = createHmac('sha256', webhookSecret).update(payload).digest('hex');
  return parsed.signatures.some((candidate) => {
    const expectedBuffer = Buffer.from(expected, 'utf8');
    const candidateBuffer = Buffer.from(candidate, 'utf8');
    return expectedBuffer.length === candidateBuffer.length && timingSafeEqual(expectedBuffer, candidateBuffer);
  });
}
