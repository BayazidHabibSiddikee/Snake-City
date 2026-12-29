import http from 'node:http';
import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { getStudyPageFrameDirective } from './src/browser/studyModePolicy.mjs';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { strToU8, zipSync } from 'fflate';
import { browserRelayAllowed, BrowserRelayBudget, readBrowserRelayMode } from './server/browserRelay.ts';
import { attachArenaWebSocketServer } from './server/arenaServer.ts';
import {
  DailyBudgetTracker,
  fetchWithSafeRedirects,
  MAX_PROXY_HTML_BYTES,
  MAX_PROXY_REDIRECTS,
  MAX_PROXY_TEXT_BYTES,
  PROXY_TIMEOUT_MS,
  readResponseBodyWithLimit,
  resolveTrustedParentOrigin,
  ShortTtlCache,
  SlidingWindowRateLimiter,
} from './server/security.ts';
import {
  createStripeCheckoutSession,
  readStripeCheckoutConfig,
  retrieveStripeCheckoutSession,
  verifyStripeWebhookSignature,
} from './server/billing.ts';

function resolveServerPort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
    } else if ((arg === '--port' || arg === '-p') && i + 1 < argv.length) {
      const parsed = Number(argv[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) return envPort;
  return 3000;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = resolveServerPort();
const IS_PROD = process.env.NODE_ENV === 'production';
const APP_VERSION = (JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as { version: string }).version;

const COMPLIMENT_MODEL = 'gemini-4-hydrogen';

const aiRateLimiter = new SlidingWindowRateLimiter(15, 60_000);
const proxyRateLimiter = new SlidingWindowRateLimiter(30, 60_000);
const mediaRateLimiter = new SlidingWindowRateLimiter(6, 60_000);
const browserRelayMode = readBrowserRelayMode(process.env.BROWSER_RELAY_MODE, IS_PROD);
const browserRelayBudget = new BrowserRelayBudget();
const browserRelayRateLimiter = new SlidingWindowRateLimiter(120, 60_000);
const billingRateLimiter = new SlidingWindowRateLimiter(5, 10 * 60_000);
const aiDailyBudget = new DailyBudgetTracker(600);
const complimentCache = new ShortTtlCache<string>(35_000, 120);
const tauntCache = new ShortTtlCache<string>(25_000, 120);

function getClientIp(req: Request): string {
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

const COMPLIMENT_SYSTEM_INSTRUCTION = [
  'You are the warm, poetic Mountain Spirit watching over a cultivating serpent climbing alpine peaks.',
  'Always respond with ONE short, heartfelt, uplifting compliment directly addressing the serpent (8 to 16 words).',
  'Praise its grace, courage, patience, scales, combat mastery, or perseverance in the mountains.',
  'Never use hashtags, emojis, quotation marks, bullet points, or meta-commentary. Output only the single compliment sentence.',
].join(' ');

const TAUNT_SYSTEM_INSTRUCTION = [
  'You are the voice of a fierce cultivating serpent-to-human warrior fighting enemies high in the alpine peaks.',
  'Respond with ONE razor-sharp, charismatic in-character combat taunt spoken directly to the enemy (5 to 11 words).',
  'Tailor the taunt specifically to the enemy type (wolf pack hunter, armored crag boar, sky griffin/eagle, mythic peak guardian, nether earth wraith, or soul hall reaper) and the combat moment (engaging, parrying, staggering, or executing).',
  'Never use hashtags, emojis, quotation marks, bullet points, or meta-commentary. Output only the single taunt line.',
].join(' ');

interface ComplimentRequestBody {
  event?: string;
  stageTitle?: string;
  level?: number;
  realmName?: string;
  weather?: string;
  enemyName?: string;
  combo?: number;
  peaksVisited?: number;
  recentCompliments?: unknown;
}

interface TauntRequestBody {
  enemyKind?: string;
  enemyName?: string;
  enemyFaction?: string;
  isBoss?: boolean;
  moment?: string;
  stageTitle?: string;
  level?: number;
  realmName?: string;
  hasGun?: boolean;
  weather?: string;
  recentTaunts?: unknown;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeText(val: unknown, maxLen: number, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
  return cleaned || fallback;
}

function buildComplimentPrompt(body: ComplimentRequestBody): string {
  const event = sanitizeText(body.event, 40, 'roaming');
  const stageTitle = sanitizeText(body.stageTitle, 48, 'Valley Serpent');
  const realmName = sanitizeText(body.realmName, 40, 'Dou Zhi Qi');
  const weather = sanitizeText(body.weather, 32, 'mist');
  const enemyName = sanitizeText(body.enemyName, 48, '');
  const level =
    typeof body.level === 'number' && Number.isFinite(body.level)
      ? Math.max(1, Math.min(12, Math.round(body.level)))
      : 1;
  const combo =
    typeof body.combo === 'number' && Number.isFinite(body.combo)
      ? Math.max(0, Math.min(999, Math.round(body.combo)))
      : 0;
  const peaksVisited =
    typeof body.peaksVisited === 'number' && Number.isFinite(body.peaksVisited)
      ? Math.max(0, Math.min(12, Math.round(body.peaksVisited)))
      : 0;

  const recentList = Array.isArray(body.recentCompliments)
    ? body.recentCompliments
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(-5)
        .map((s) => s.trim().slice(0, 120))
    : [];

  const momentMap: Record<string, string> = {
    expedition_start: 'The serpent just began a fresh climb across the mountain trails.',
    roaming: 'The serpent is gliding steadily across the alpine ridges with calm focus.',
    combo: `The serpent chained a graceful ${combo}x essence streak.`,
    combat_parry: enemyName
      ? `The serpent just executed a crisp counter-parry clash against ${enemyName}!`
      : 'The serpent just executed a crisp counter-parry clash mid-duel!',
    combat_victory: enemyName
      ? `The serpent triumphed in a fierce duel against ${enemyName}!`
      : 'The serpent triumphed in a fierce duel against a mountain foe!',
    peak_conquered: `The serpent just conquered Trial Peak #${peaksVisited} high in the range!`,
    climate_endured: `The serpent presses onward fearlessly through ${weather} weather.`,
    evolution: `The serpent just ascended to Level ${level} (${stageTitle}) in the ${realmName} realm!`,
  };

  const momentLine = momentMap[event] ?? momentMap.roaming;
  const avoidLine =
    recentList.length > 0
      ? `\nAvoid repeating phrasing from these recent compliments:\n- ${recentList.join('\n- ')}`
      : '';

  return [
    `Serpent form: Level ${level} ${stageTitle} (${realmName} realm).`,
    `Current climate: ${weather}. Trial Peaks conquered: ${peaksVisited}/12.`,
    `Moment: ${momentLine}`,
    'Give the serpent a fresh, warm, vivid compliment for this moment.',
  ].join('\n') + avoidLine;
}

function buildTauntPrompt(body: TauntRequestBody): string {
  const enemyKind = sanitizeText(body.enemyKind, 32, 'wolf');
  const enemyName = sanitizeText(body.enemyName, 48, 'Dire Mountain Wolf');
  const enemyFaction = sanitizeText(body.enemyFaction, 32, 'beast');
  const moment = sanitizeText(body.moment, 24, 'engage');
  const stageTitle = sanitizeText(body.stageTitle, 48, 'Valley Serpent');
  const realmName = sanitizeText(body.realmName, 40, 'Dou Zhi Qi');
  const weather = sanitizeText(body.weather, 32, 'mist');
  const isBoss = Boolean(body.isBoss);
  const hasGun = Boolean(body.hasGun);
  const level =
    typeof body.level === 'number' && Number.isFinite(body.level)
      ? Math.max(1, Math.min(12, Math.round(body.level)))
      : 1;

  const recentList = Array.isArray(body.recentTaunts)
    ? body.recentTaunts
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(-5)
        .map((s) => s.trim().slice(0, 100))
    : [];

  const enemyArchetypeMap: Record<string, string> = {
    wolf: 'a fang-baring pack predator relying on reckless lunges and claws',
    boar: 'a heavy iron-tusked crag brute hiding behind thick granite hide and blind charges',
    eagle: 'an arrogant sky talon predator swooping down from the mountain gales',
    guardian: 'an ancient mythic Trial Peak Guardian colossus defending the sacred summit',
    wraith: 'a spectral Ghost Clan shadow assassin creeping out of nether mist and chains',
    soul_elder: 'a high-ranking Soul Hall Reaper boss wielding dark soul-harvesting chains',
  };

  const momentMap: Record<string, string> = {
    engage: `Locking eyes and trading strikes with ${enemyName} in close combat.`,
    parry: `Just deflected ${enemyName}'s telegraph strike with a frame-perfect Counter-Parry Clash!`,
    stagger: `Just shattered ${enemyName}'s posture guard, leaving them reeling and exposed!`,
    execute: `Delivering the finishing blow to vanquish ${enemyName}!`,
  };

  const archetype = enemyArchetypeMap[enemyKind] ?? enemyArchetypeMap.wolf;
  const momentDesc = momentMap[moment] ?? momentMap.engage;
  const weaponNote = hasGun
    ? 'Wielding both serpent cultivation arts and a runic hand cannon in half-human form.'
    : 'Coiled in serpent form using fangs, venom breath, and tail strikes.';
  const avoidLine =
    recentList.length > 0
      ? `\nDo not repeat or closely echo these recent taunts:\n- ${recentList.join('\n- ')}`
      : '';

  return [
    `Speaker: Level ${level} ${stageTitle} (${realmName} realm). ${weaponNote}`,
    `Target Enemy: ${enemyName} (type: ${enemyKind}, faction: ${enemyFaction}${isBoss ? ', BOSS' : ''}) — ${archetype}.`,
    `Combat Moment: ${momentDesc} Climate: ${weather}.`,
    'Deliver one short, punchy combat taunt (5 to 11 words) mocking or challenging this specific enemy type.',
  ].join('\n') + avoidLine;
}

async function startServer(): Promise<void> {
  const app = express();
  let isReady = false;
  app.disable('x-powered-by');
  const trustedProxyHops = Math.max(0, Math.min(4, Number(process.env.TRUST_PROXY_HOPS || 0) || 0));
  app.set('trust proxy', trustedProxyHops > 0 ? trustedProxyHops : false);

  app.get('/api/healthz', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'snakecity',
      mode: IS_PROD ? 'production' : 'development',
      version: APP_VERSION,
    });
  });

  app.get('/api/readyz', (_req: Request, res: Response) => {
    res.status(isReady ? 200 : 503).json({
      status: isReady ? 'ready' : 'starting',
      service: 'snakecity',
    });
  });

  // Stripe requires the exact raw request bytes for signature verification, so this
  // route must be registered before the application-wide JSON parser below.
  app.post(
    '/api/billing/webhook',
    express.raw({ type: 'application/json', limit: '256kb' }),
    (req: Request, res: Response) => {
      const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      if (!secret || !verifyStripeWebhookSignature(rawBody, req.get('stripe-signature'), secret)) {
        res.status(400).send('Invalid Stripe webhook signature.');
        return;
      }
      try {
        const event = JSON.parse(rawBody.toString('utf8')) as { id?: unknown; type?: unknown };
        // Payment fulfillment is intentionally not automatic yet. The verified event
        // is acknowledged so Stripe can retry only on transport/server failures; an
        // operator can attach entitlements here once an account system is enabled.
        if (event.type === 'checkout.session.completed') {
          console.info(`Verified SnakeCity checkout completion ${String(event.id ?? 'unknown')}`);
        }
        res.json({ received: true });
      } catch {
        res.status(400).send('Invalid Stripe webhook payload.');
      }
    },
  );

  app.use(express.json({ limit: '16kb' }));

  app.post('/api/billing/create-checkout-session', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = billingRateLimiter.check(`billing:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Checkout rate limit exceeded. Please try again later.' });
      return;
    }
    const config = readStripeCheckoutConfig();
    if (!config) {
      res.status(503).json({ error: 'Supporter checkout is not configured for this deployment.' });
      return;
    }
    try {
      const session = await createStripeCheckoutSession(config);
      res.json({ id: session.id, url: session.url, requestId: randomUUID() });
    } catch {
      res.status(502).json({ error: 'Supporter checkout is temporarily unavailable.' });
    }
  });

  app.get('/api/billing/verify-session', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = billingRateLimiter.check(`billing-verify:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Checkout verification rate limit exceeded. Please try again later.' });
      return;
    }
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id.trim() : '';
    if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      res.status(400).json({ error: 'A valid Stripe checkout session id is required.' });
      return;
    }
    const config = readStripeCheckoutConfig();
    if (!config) {
      res.status(503).json({ error: 'Supporter checkout is not configured for this deployment.' });
      return;
    }
    try {
      const session = await retrieveStripeCheckoutSession(config, sessionId);
      res.json({
        id: session.id,
        status: session.status,
        paymentStatus: session.paymentStatus,
        supporter: session.supporter,
      });
    } catch {
      res.status(502).json({ error: 'Checkout status is temporarily unavailable.' });
    }
  });

  app.post('/api/compliment', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = aiRateLimiter.check(`ai:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before requesting another compliment.',
      });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Live spirit compliments are temporarily unavailable.',
      });
      return;
    }

    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as ComplimentRequestBody;
      const cacheKey = `${sanitizeText(body.event, 32, 'roaming')}:${Math.round(Number(body.level) || 1)}:${sanitizeText(body.weather, 16, 'mist')}:${Math.round(Number(body.peaksVisited) || 0)}`;
      const cached = complimentCache.get(cacheKey);
      if (cached) {
        res.json({ compliment: cached, model: COMPLIMENT_MODEL, cached: true });
        return;
      }

      const budget = aiDailyBudget.consume();
      if (!budget.allowed) {
        res.status(429).json({
          error: 'Daily spirit voice quota reached. Try again tomorrow.',
        });
        return;
      }

      const prompt = buildComplimentPrompt(body);
      const response = await ai.models.generateContent({
        model: COMPLIMENT_MODEL,
        contents: prompt,
        config: {
          systemInstruction: COMPLIMENT_SYSTEM_INSTRUCTION,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
        },
      });

      const rawText = (response.text ?? '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Unable to generate a spirit compliment right now.',
        });
        return;
      }

      const safeText = rawText.slice(0, 180);
      complimentCache.set(cacheKey, safeText);
      res.json({
        compliment: safeText,
        model: COMPLIMENT_MODEL,
      });
    } catch {
      res.status(502).json({
        error: 'Unable to generate a spirit compliment right now.',
      });
    }
  });

  app.post('/api/taunt', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = aiRateLimiter.check(`ai:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before requesting another taunt.',
      });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Live combat taunts are temporarily unavailable.',
      });
      return;
    }

    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as TauntRequestBody;
      const cacheKey = `${sanitizeText(body.enemyKind, 24, 'wolf')}:${sanitizeText(body.moment, 16, 'engage')}:${Math.round(Number(body.level) || 1)}`;
      const cached = tauntCache.get(cacheKey);
      if (cached) {
        res.json({ taunt: cached, model: COMPLIMENT_MODEL, cached: true });
        return;
      }

      const budget = aiDailyBudget.consume();
      if (!budget.allowed) {
        res.status(429).json({
          error: 'Daily combat voice quota reached. Try again tomorrow.',
        });
        return;
      }

      const prompt = buildTauntPrompt(body);
      const response = await ai.models.generateContent({
        model: COMPLIMENT_MODEL,
        contents: prompt,
        config: {
          systemInstruction: TAUNT_SYSTEM_INSTRUCTION,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
        },
      });

      const rawText = (response.text ?? '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Unable to generate a combat taunt right now.',
        });
        return;
      }

      const safeText = rawText.slice(0, 120);
      tauntCache.set(cacheKey, safeText);
      res.json({
        taunt: safeText,
        model: COMPLIMENT_MODEL,
      });
    } catch {
      res.status(502).json({
        error: 'Unable to generate a combat taunt right now.',
      });
    }
  });

  app.get('/api/browser/extensions/studyfish/download', (_req: Request, res: Response) => {
    const extensionRoots = [
      path.resolve(__dirname, 'extensions', 'studyfish-ai-bridge'),
      path.resolve(process.cwd(), 'extensions', 'studyfish-ai-bridge'),
    ];
    const extensionRoot = extensionRoots.find((candidate) => fs.existsSync(path.join(candidate, 'manifest.json')));
    const files = ['manifest.json', 'content.js', 'README.md'];
    try {
      if (!extensionRoot) throw new Error('Extension files unavailable');
      const archive = zipSync(Object.fromEntries(files.map((file) => [file, strToU8(fs.readFileSync(path.join(extensionRoot, file), 'utf8'))])));
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="snakecity-studyfish-ai-bridge.zip"');
      res.send(Buffer.from(archive));
    } catch {
      res.status(404).send('Study Material Bridge package is unavailable.');
    }
  });

  app.get('/api/browser/extensions/shield/download', (_req: Request, res: Response) => {
    const extensionRoots = [
      path.resolve(__dirname, 'extensions', 'snakecity-shield'),
      path.resolve(process.cwd(), 'extensions', 'snakecity-shield'),
    ];
    const extensionRoot = extensionRoots.find((candidate) => fs.existsSync(path.join(candidate, 'manifest.json')));
    const files = ['manifest.json', 'rules.json', 'README.md'];
    try {
      if (!extensionRoot) throw new Error('Extension files unavailable');
      const archive = zipSync(Object.fromEntries(files.map((file) => [file, strToU8(fs.readFileSync(path.join(extensionRoot, file), 'utf8'))])));
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="snakecity-shield.zip"');
      res.send(Buffer.from(archive));
    } catch {
      res.status(404).send('SnakeCity Shield package is unavailable.');
    }
  });

  // Public hosts must not operate as anonymous outbound relays. Gate before
  // rate-limit allocation, DNS, or any upstream requests.
  app.use(['/api/browser/proxy', '/api/browser/media-download'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!browserRelayAllowed(
      browserRelayMode, req.socket.remoteAddress, req.get('host'),
      trustedProxyHops > 0 || Boolean(req.get('forwarded') || req.get('x-forwarded-for') || req.get('x-forwarded-host') || req.get('x-forwarded-proto')),
      req.get('sec-fetch-site'),
    )) {
      res.status(403).type('text/plain').send('Browser relay is unavailable on this server. Use Direct Embed for supported sites, open the site in your browser, or use SnakeCity desktop with native Chromium.');
      return;
    }
    const rate = browserRelayRateLimiter.check('all');
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).type('text/plain').send('Browser relay is busy. Please try again shortly.');
      return;
    }
    next();
  });

  app.get('/api/browser/media-download', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const mediaRate = mediaRateLimiter.check(`media:${clientIp}`);
    if (!mediaRate.allowed) {
      res.setHeader('Retry-After', String(mediaRate.retryAfterSec));
      res.status(429).send('Media download rate limit exceeded. Please wait briefly and try again.');
      return;
    }
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).send('Missing media URL.');
      return;
    }
    const release = browserRelayBudget.acquire(clientIp);
    if (!release) {
      res.setHeader('Retry-After', '10');
      res.status(429).send('Browser relay is busy. Try again shortly.');
      return;
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);
    const abortIfDisconnected = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', abortIfDisconnected);
    try {
      const { response: upstream, finalUrl } = await fetchWithSafeRedirects(rawUrl, {
        maxRedirects: MAX_PROXY_REDIRECTS,
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 SerpentPeaksPortal/2.5', Accept: 'video/*,audio/*,*/*;q=0.8' },
      });
      if (!upstream.body) throw new Error('Media response has no body');
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      if (!/^(audio|video)\//i.test(contentType)) {
        await upstream.body.cancel();
        res.status(415).type('text/plain').send('Only direct audio and video files are supported by the media relay.');
        return;
      }
      const contentLength = Number(upstream.headers.get('content-length') || 0);
      const maxBytes = 250 * 1024 * 1024;
      if (contentLength > maxBytes) {
        await upstream.body.cancel();
        res.status(413).send('Media download exceeds the 250 MB browser limit.');
        return;
      }
      const safeName = (new URL(finalUrl).pathname.split('/').pop() || 'snakecity-media').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
      res.status(upstream.status).setHeader('X-Content-Type-Options', 'nosniff').setHeader('Content-Type', contentType).setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      let total = 0;
      const sizeGuard = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          total += chunk.byteLength;
          if (total > maxBytes) callback(new Error('MEDIA_DOWNLOAD_TOO_LARGE'));
          else callback(null, chunk);
        },
      });
      await pipeline(Readable.from(upstream.body as unknown as AsyncIterable<Uint8Array>), sizeGuard, res);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'MEDIA_DOWNLOAD_TOO_LARGE';
      if (res.destroyed) return;
      if (!res.headersSent) {
        res.status(tooLarge ? 413 : 502).send(
          tooLarge ? 'Media download exceeds the 250 MB browser limit.' : 'Media could not be downloaded through the safe proxy.',
        );
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      clearTimeout(timeoutId);
      res.off('close', abortIfDisconnected);
      release();
    }
  });

  app.get('/api/browser/proxy', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = proxyRateLimiter.check(`proxy:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).send('Portal proxy rate limit exceeded. Please wait briefly and try again.');
      return;
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).send('Missing url query parameter.');
      return;
    }

    const uaPreset = typeof req.query.ua === 'string' ? req.query.ua : 'serpent_portal';
    const UA_PRESETS: Record<string, string> = {
      serpent_portal:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 SerpentPeaksPortal/2.5',
      desktop_chrome:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      mobile_chrome:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    };
    const resolvedUserAgent = UA_PRESETS[uaPreset] ?? UA_PRESETS.serpent_portal;
    const shieldEnabled = req.query.shield !== '0';
    const bridgeToken =
      typeof req.query.bt === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(req.query.bt)
        ? req.query.bt
        : '';

    const parentOrigin = resolveTrustedParentOrigin(
      req.get('origin'),
      req.get('referer'),
      req.get('host'),
      req.protocol,
    );

    const controller = new AbortController();
    const release = browserRelayBudget.acquire(clientIp);
    if (!release) {
      res.setHeader('Retry-After', '10');
      res.status(429).send('Browser relay is busy. Try again shortly.');
      return;
    }
    const timeoutId = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
    const abortIfDisconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', abortIfDisconnected);

    try {
      const { response: upstream, finalUrl } = await fetchWithSafeRedirects(rawUrl, {
        maxRedirects: MAX_PROXY_REDIRECTS,
        signal: controller.signal,
        headers: {
          'User-Agent': resolvedUserAgent,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(shieldEnabled ? { DNT: '1', 'Sec-GPC': '1' } : {}),
        },
      });

      const finalParsed = new URL(finalUrl);
      const contentType = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
      const isHtml = contentType.toLowerCase().includes('text/html');
      const { text: rawText, truncated } = await readResponseBodyWithLimit(
        upstream,
        isHtml ? MAX_PROXY_HTML_BYTES : MAX_PROXY_TEXT_BYTES,
      );

      if (truncated) {
        res.status(413).type('text/plain').send('This page exceeds the browser relay size limit. Open it directly instead.');
        return;
      }

      const sourcePolicy = upstream.headers.get('content-security-policy');
      // Respect the site's own frame restrictions instead of re-hosting a blocked page.
      if (upstream.headers.has('x-frame-options') || /(?:^|[;,])\s*frame-ancestors(?:\s|;|$)/i.test(sourcePolicy ?? '')) {
        res.status(403).type('text/plain').send('The website restricts embedding. Open it directly in your browser or SnakeCity desktop.');
        return;
      }
      res.setHeader('X-Portal-Final-Url', finalUrl);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      // Enforce opaque sandbox origin at HTTP header level so proxied third-party HTML
      // can NEVER access parent localStorage, cookies, Firebase auth, or application DOM.
      res.setHeader(
        'Content-Security-Policy',
        [`sandbox allow-scripts allow-forms allow-popups; ${getStudyPageFrameDirective(finalUrl)} object-src 'none'; base-uri https: http:;`, ...(sourcePolicy ? [sourcePolicy] : [])],
      );

      if (!isHtml) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.status(upstream.status).send(rawText);
        return;
      }

      const safeBaseHref = finalUrl.replace(/"/g, '&quot;');
      const bridgeScript = `
<base href="${safeBaseHref}" target="_self" />
<script>
(function(){
  try {
    var TARGET_ORIGIN = ${JSON.stringify(parentOrigin)};
    var BRIDGE_TOKEN = ${JSON.stringify(bridgeToken)};
    function postToParent(payload) {
      payload.bridgeToken = BRIDGE_TOKEN;
      window.parent.postMessage(payload, TARGET_ORIGIN);
    }
    postToParent({
      type: 'SERPENT_PORTAL_TAB_LOADED',
      url: ${JSON.stringify(finalUrl)},
      title: document.title || ${JSON.stringify(finalParsed.hostname)}
    });
    document.addEventListener('DOMContentLoaded', function() {
      postToParent({
        type: 'SERPENT_PORTAL_TAB_LOADED',
        url: ${JSON.stringify(finalUrl)},
        title: document.title || ${JSON.stringify(finalParsed.hostname)}
      });
    });
    document.addEventListener('click', function(e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href');
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return;
      try {
        var resolved = new URL(href, ${JSON.stringify(finalUrl)}).toString();
        if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
          e.preventDefault();
          postToParent({
            type: 'SERPENT_PORTAL_NAVIGATE',
            url: resolved
          });
        }
      } catch (_) {}
    }, true);
    document.addEventListener('submit', function(e) {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      var method = (form.getAttribute('method') || 'get').toLowerCase();
      if (method !== 'get') return;
      try {
        var actionAttr = form.getAttribute('action') || ${JSON.stringify(finalUrl)};
        var targetUrl = new URL(actionAttr, ${JSON.stringify(finalUrl)});
        var fd = new FormData(form);
        fd.forEach(function(val, key) {
          if (typeof val === 'string') targetUrl.searchParams.set(key, val);
        });
        if (targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:') {
          e.preventDefault();
          postToParent({
            type: 'SERPENT_PORTAL_NAVIGATE',
            url: targetUrl.toString()
          });
        }
      } catch (_) {}
    }, true);
    window.addEventListener('message', function(e) {
      var data = e.data;
      if (!data || data.type !== 'SERPENT_MEDIA_CONTROL' || data.bridgeToken !== BRIDGE_TOKEN) return;
      var media = document.querySelector('video, audio');
      if (!media) {
        postToParent({ type: 'SERPENT_MEDIA_STATUS', mediaKind: '', playing: false });
        return;
      }
      try {
        if (data.action === 'play') media.play();
        else if (data.action === 'pause') media.pause();
        else if (data.action === 'mute') media.muted = !media.muted;
        else if (data.action === 'volume-up') media.volume = Math.min(1, media.volume + 0.1);
        else if (data.action === 'volume-down') media.volume = Math.max(0, media.volume - 0.1);
        else if (data.action === 'download' && media.currentSrc) {
          postToParent({ type: 'SERPENT_MEDIA_DOWNLOAD', mediaUrl: media.currentSrc });
          return;
        }
        postToParent({ type: 'SERPENT_MEDIA_STATUS', mediaKind: media.tagName.toLowerCase(), playing: !media.paused });
      } catch (_) {}
    });
  } catch (_) {}
})();
</script>`;

      let rewrittenHtml = rawText;

      if (shieldEnabled) {
        rewrittenHtml = rewrittenHtml.replace(
        /<script[^>]+src=["'][^"']*(?:googletagmanager|google-analytics|doubleclick|googlesyndication|adservice|facebook\.net\/[^"']*fbevents|hotjar|segment\.com\/analytics)[^"']*["'][^>]*>\s*<\/script>/gi,
        '',
      );
      rewrittenHtml = rewrittenHtml.replace(
        /<iframe[^>]+(?:doubleclick|googlesyndication|adnxs|adform|adsystem)[^>]*>[\s\S]*?<\/iframe>/gi,
        '',
      );
      }

      const shieldScript = shieldEnabled
        ? `<style data-serpent-shield>ins.adsbygoogle,[id*="google_ads" i],[id*="ad-container" i],[class*="ad-container" i],[class*="advert" i],[class*="sponsor" i]{display:none!important}</style><script data-serpent-shield>(function(){try{var s='ins.adsbygoogle,[id*="google_ads" i],[id*="ad-container" i],[class*="ad-container" i],[class*="advert" i],[class*="sponsor" i]';var hide=function(){document.querySelectorAll(s).forEach(function(e){e.remove()})};hide();new MutationObserver(hide).observe(document.documentElement,{childList:true,subtree:true})}catch(_){}})();</script>`
        : '';

      if (/<head[^>]*>/i.test(rewrittenHtml)) {
        rewrittenHtml = rewrittenHtml.replace(/<head[^>]*>/i, (match) => `${match}${shieldScript}${bridgeScript}`);
      } else {
        rewrittenHtml = `${shieldScript}${bridgeScript}${rewrittenHtml}`;
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(upstream.status).send(rewrittenHtml);
    } catch (err: unknown) {
      if (res.destroyed) return;
      const statusCode =
        err instanceof Error && err.message === 'ERR_UPSTREAM_PAYLOAD_TOO_LARGE' ? 413 :
        typeof err === 'object' && err !== null && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 502;
      const safeReason =
        statusCode === 403
          ? 'Destination blocked by Portal Browser network safety policy.'
          : statusCode === 413
            ? 'This page exceeds the browser relay size limit.'
          : statusCode === 400
            ? 'Invalid or unsupported destination URL.'
            : 'The remote site could not be reached via Portal Browser Proxy.';
      const escapedUrl = rawUrl.slice(0, 260).replace(/[<>&"']/g, '');
      res
        .status(statusCode)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline';")
        .send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Portal Browser — Connection Notice</title>
<style>
  body { background:#0b1318; color:#d8ece4; font-family:system-ui,-apple-system,sans-serif; padding:36px 28px; margin:0; }
  .card { max-width:560px; margin:24px auto; background:#111f26; border:1px solid rgba(56,189,248,0.3); border-radius:14px; padding:24px 28px; }
  h1 { font-size:18px; margin:0 0 8px; color:#38bdf8; }
  code { display:block; margin:12px 0; padding:10px 12px; background:#070d10; border-radius:8px; color:#f87171; font-size:12px; word-break:break-all; }
  p { font-size:13.5px; line-height:1.5; color:#9ec5b8; }
</style>
</head>
<body>
  <div class="card">
    <h1>This destination cannot be loaded via Portal Browser Proxy</h1>
    <p>Target URL: <strong>${escapedUrl}</strong></p>
    <code>${safeReason}</code>
    <p>Try toggling <strong>Direct Embed</strong> in the toolbar or searching via DuckDuckGo / Wikipedia from the Omnibox.</p>
  </div>
</body>
</html>`);
    } finally {
      clearTimeout(timeoutId);
      res.off('close', abortIfDisconnected);
      release();
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // HMR and WebSockets are disabled in this runtime; serve a lightweight @vite/client
    // module implementing style injection and no-op hot context without opening WebSockets.
    const viteClientShim = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (!url.startsWith('.') && !url.startsWith('/'))) return url;
  const [pathname, search] = url.split('?');
  return pathname + '?' + queryToInject + (search ? '&' + search : '');
}
export class ErrorOverlay extends HTMLElement {}
`.trim();

    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).send(viteClientShim);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const arenaHandle = attachArenaWebSocketServer(httpServer, { trustedProxyHops });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    isReady = false;
    console.log(`Received ${signal}; draining SnakeCity server.`);
    arenaHandle.close();
    httpServer.close((error) => {
      if (error) {
        console.error('Failed to close SnakeCity server cleanly:', error);
        process.exitCode = 1;
      }
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    isReady = true;
    console.log(`Serpent Peaks server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Serpent Peaks server:', err);
  process.exit(1);
});
