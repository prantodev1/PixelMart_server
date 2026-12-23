# PixelMart Server

Express.js + TypeScript + MongoDB backend API for the PixelMart digital marketplace.

## Stack

- **Runtime:** Node.js, Express 5, TypeScript
- **Database:** MongoDB with Mongoose + Better Auth MongoDB adapter
- **Auth:** Better Auth (email/password + optional Google OAuth) with RS256 JWTs
- **Payments:** Stripe Checkout + webhook + server-side payment verification
- **Storage:** Local private storage in development, MongoDB GridFS for serverless/Vercel
- **AI:** Optional Gemini/OpenAI-backed product recommendations and role-aware assistant

## Local Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in the values:

   ```bash
   cp .env.example .env
   ```

   Required for local development:

   - `MONGODB_URI` and `MONGODB_DB_NAME=pixelmart`
   - `BETTER_AUTH_SECRET` (at least 32 random characters in production)
   - `BETTER_AUTH_URL=http://localhost:5000`
   - `CLIENT_URL=http://localhost:3000`

   Optional integrations:

   - Google login: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
     - Authorized redirect URI: `${CLIENT_URL}/api/auth/callback/google`
   - Stripe payments: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
     - Webhook endpoint: `${BETTER_AUTH_URL}/api/orders/webhook`
   - AI assistant: `AI_API_KEY`
   - Seed admin: `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`

3. Start the development server:

   ```bash
   npm run dev
   ```

   The API listens on `http://localhost:5000` by default.

## Connecting the Client

The PixelMart Next.js client proxies browser requests from `/api/*` to this server using
the `BACKEND_URL` environment variable in `pixelmart-client`.

Local development:

```env
# pixelmart-client/.env.local
BACKEND_URL=http://localhost:5000
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

Production:

```env
# Vercel client project
BACKEND_URL=https://<your-server-deployment>.vercel.app
NEXT_PUBLIC_APP_URL=https://<your-client-deployment>.vercel.app
```

The server's `CLIENT_URL` must be the client's public origin (for example
`https://pixelmart-client-nu.vercel.app`), and Better Auth's Google redirect URI must use
that same client origin with `/api/auth/callback/google`. To allow additional trusted
browser origins (for example Vercel preview deployments), set `CORS_ORIGINS` to a
comma-separated list of origins.

## Verification and Build

```bash
npm run lint
npm test
npm run build
npm start
```

## Deployment Notes

- Private storage automatically switches to GridFS (`STORAGE_DRIVER=gridfs`) on Vercel and
  AWS Lambda because their project directory (`/var/task`) is read-only. You can also set
  `STORAGE_DRIVER=gridfs` explicitly; local `STORAGE_DRIVER=local` is overridden on those runtimes.
- Demo product assets referenced by existing MongoDB product records are backfilled into the
  active storage at startup when missing. For all local uploads, run `npm run migrate:gridfs`.
- `MONGODB_DB_NAME` must be `pixelmart` or another application-specific database. Reserved
  names such as `test`, `admin`, and `local` are rejected.
- Health check: `GET /api/health`
- Serverless entry point: `src/app.ts` (exports the Express app)
