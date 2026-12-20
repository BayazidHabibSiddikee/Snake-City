# Public HTTPS deployment

This profile runs SnakeCity behind Caddy with automatic HTTPS and WebSocket
forwarding. It is separate from the root `docker-compose.yml`, which remains
useful for local or LAN deployments on port 3000.

1. Point a DNS `A`/`AAAA` record for your hostname at the server and open TCP
   ports 80 and 443 (and UDP 443 if HTTP/3 is desired).
2. Copy the repository `.env.example` to `.env` and set at least:

   ```dotenv
   PUBLIC_DOMAIN=play.example.com
   TLS_CONTACT_EMAIL=ops@example.com
   ARENA_ALLOWED_ORIGINS=https://play.example.com
   TRUST_PROXY_HOPS=1
   FIREBASE_PROJECT_ID=your-firebase-project-id
   ```

   Ranked matches also require Firebase Admin credentials. Set
   `FIREBASE_SERVICE_ACCOUNT_JSON` to the service-account JSON as a deployment
   secret. Grant the identity only the required Firestore access. Ranked
   matchmaking is unavailable until server credentials are configured.

3. Start the public profile from the repository root:

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.public.yml up --build -d
   ```

Before starting the profile, validate the public host, HTTPS origin allowlist,
TLS contact, and optional Stripe checkout configuration:

```bash
set -a; . ./.env; set +a
npm run verify:production-config
```

The verifier never prints secret values. It fails closed when checkout is marked
enabled but any Stripe value is missing or malformed.

Caddy obtains and renews the certificate automatically. The app container is
not published directly to the host; browser traffic and `wss://` arena traffic
enter through Caddy. Keep Stripe, Gemini, and Firebase credentials only in the
server `.env` and never commit that file.

Check deployment readiness with:

```bash
curl -fsS https://play.example.com/api/readyz
docker compose --env-file .env -f deploy/docker-compose.public.yml ps
```
