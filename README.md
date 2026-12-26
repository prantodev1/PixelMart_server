# PixelMart Server

### Backend API for a Multi-Vendor Digital Product Marketplace

PixelMart Server powers the PixelMart digital marketplace. It provides
authentication, authorization, product and seller workflows, order
processing, Stripe payment verification, private digital file delivery,
invoices, analytics, and administrative operations.

> **Accuracy note:** This README describes the current server source code,
> `package.json`, and `.env.example`. Endpoint paths and environment
> variable names listed below are taken from those files.

## Table of Contents

-   [Overview](#-overview)
-   [Core Features](#-core-features)
-   [Architecture](#-architecture)
-   [Authentication and
    Authorization](#-authentication-and-authorization)
-   [Marketplace Workflows](#-marketplace-workflows)
-   [Payments and Revenue](#-payments-and-revenue)
-   [Private File Storage](#-private-file-storage)
-   [Invoices, Reviews, and Analytics](#-invoices-reviews-and-analytics)
-   [Security](#-security)
-   [Technology Stack](#-technology-stack)
-   [Project Structure](#-project-structure)
-   [Installation](#-installation)
-   [Environment Variables](#-environment-variables)
-   [Scripts and Testing](#-scripts-and-testing)
-   [Deployment](#-deployment)
-   [Related Projects](#-related-projects)
-   [Contact](#-contact)

------------------------------------------------------------------------

## 🚀 Overview

PixelMart Server is the backend application for a multi-vendor
marketplace where creators can sell digital products and buyers can
purchase and securely download them.

  -----------------------------------------------------------------------
  Role                                Responsibilities
  ----------------------------------- -----------------------------------
  Visitor                             Access public marketplace
                                      information.

  Buyer                               Manage purchases, access eligible
                                      downloads, and submit verified
                                      reviews.

  Seller                              Apply for seller access, manage
                                      products, and view sales and
                                      earnings.

  Admin                               Manage users, approve sellers,
                                      moderate products and reviews, and
                                      monitor marketplace activity.
  -----------------------------------------------------------------------

## ✨ Core Features

-   Better Auth-based email/password authentication.
-   Optional Google OAuth integration.
-   RS256 JWT and JWKS token verification.
-   Role-based authorization and protected operations.
-   Seller application and administrative approval workflow.
-   Digital product submission, editing, and moderation.
-   Product image and private downloadable-file handling.
-   Order creation and purchase history support.
-   Stripe Checkout integration.
-   Stripe webhook-based payment event processing.
-   Server-side payment and revenue calculations.
-   Purchase-authorized digital downloads.
-   PDF payment invoice generation.
-   Purchase-verified reviews and rating management.
-   Buyer, seller, and admin analytics.
-   Optional OpenAI or Google Gemini assistant integration.
-   Persistent buyer saved-products API (`/api/wishlist`).
-   Immutable admin audit trail with paginated, filterable read access.
-   Admin orders CSV export with spreadsheet-formula injection protection.
-   Request correlation IDs, no-store headers for private API responses, and
    dedicated payment-endpoint rate limiting.

## 🏗️ Architecture

The backend follows a TypeScript, Node.js, and Express architecture
backed by MongoDB.

``` mermaid
flowchart TD
    CLIENT[PixelMart Next.js Client]
    API[Express REST API]
    AUTH[Authentication and Authorization]
    SERVICES[Business Logic Services]
    DB[(MongoDB)]
    GRID[(MongoDB GridFS)]
    DISK[Private Local Storage]
    STRIPE[Stripe Checkout]
    WEBHOOK[Stripe Webhooks]
    PDF[PDF Invoice Service]
    AI[Optional OpenAI or Gemini]

    CLIENT --> API
    API --> AUTH
    AUTH --> SERVICES
    SERVICES --> DB
    SERVICES --> GRID
    SERVICES --> DISK
    SERVICES <--> STRIPE
    STRIPE --> WEBHOOK
    WEBHOOK --> API
    SERVICES --> PDF
    SERVICES --> AI
```

### Main Layers

  -----------------------------------------------------------------------
  Layer                               Responsibility
  ----------------------------------- -----------------------------------
  `app.ts`                            Express application configuration.

  `server.ts`                         Server startup and runtime entry
                                      point.

  `config/`                           Application and integration
                                      configuration.

  `lib/`                              Shared utilities and integrations.

  `middlewares/`                      Authentication, authorization, and
                                      request middleware.

  `models/`                           MongoDB models and schemas.

  `routes/`                           API route definitions.

  `services/`                         Marketplace and integration
                                      business logic.
  -----------------------------------------------------------------------

## 🔐 Authentication and Authorization

PixelMart uses Better Auth for account authentication, with
email/password support and optional Google OAuth. Protected API access
uses RS256 JWT verification and JWKS.

Authorization must be enforced by the backend, not merely by hiding
client-side interface elements.

-   Verify identity on protected requests.
-   Enforce role permissions on the server.
-   Derive user identity from verified authentication context.
-   Enforce blocked-account restrictions.
-   Check resource ownership before private operations.
-   Protect administrative actions with appropriate authorization.

## 🛍️ Marketplace Workflows

### Seller Applications

1.  An authenticated user submits a seller application.
2.  The application is reviewed by an administrator.
3.  The administrator approves or rejects the application.
4.  Approved applicants receive seller access through the
    role-management workflow.

### Product Management

Sellers can submit digital products with descriptions, categories, tags,
pricing, preview images, and private downloadable files. Product
publication is subject to administrative moderation.

### Orders and Reviews

The backend coordinates order creation and payment state. Reviews are
restricted to eligible verified buyers. Buyers can manage their own
eligible reviews; sellers have read-only review access, while
administrators can moderate reviews.

### Saved Products (Wishlist)

Buyers can persist up to 100 approved products in a saved-items list. The
list is stored in MongoDB (`WishlistItem`) and merged with current product
data on read so removed or unapproved products drop out automatically.

-   `GET /api/wishlist` returns saved products in saved order.
-   `POST /api/wishlist/:productId` saves an approved product and rejects
    invalid IDs, unapproved products, a buyer's own product, and additions
    beyond the limit.
-   `DELETE /api/wishlist/:productId` removes a saved product.
-   Every operation requires a verified buyer token, and results exclude
    private storage references.

### Admin Audit Trail and Order Export

Moderation actions performed through `/api/admin` are recorded as immutable
`AuditLog` entries (role changes, account status changes, seller
application decisions, product status changes/archive/delete, review
removal, and order exports). Records store the acting admin, action,
target, summary, metadata, IP address, and timestamp.

-   `GET /api/admin/audit-logs` supports `search`, `action`, `targetType`,
    `page`, and `limit` (capped at 100 per page, default 20).
-   `GET /api/admin/orders/export` streams a UTF-8 CSV attachment for the
    current `search` and `status` filters. Exports include at most the 5,000
    most recent matching orders, reject larger result sets with HTTP 400,
    neutralize spreadsheet formula prefixes and quote special characters,
    log an `orders.exported` audit entry, and return private no-store
    headers. There is no endpoint to modify or delete audit records.

## 💳 Payments and Revenue

PixelMart uses Stripe Checkout for online transactions.

### Payment Lifecycle

1.  Validate product availability and prices on the server.
2.  Create a pending order and payment record.
3.  Create a Stripe Checkout session.
4.  Let the buyer complete payment through Stripe.
5.  Verify payment using trusted Stripe data.
6.  Process Stripe webhook events.
7.  Prevent duplicate fulfillment.
8.  Update order and payment records after successful verification.
9.  Unlock eligible downloads and generate the invoice.

### Revenue Allocation

  Allocation     Share
  ------------ -------
  Seller           90%
  PixelMart        10%

Commission and earnings must be calculated on the server.

> **Important:** The 90/10 split is an accounting allocation. It does
> not automatically transfer money to seller bank accounts. Actual
> payouts require a separately implemented and configured payout
> solution, such as Stripe Connect.

Stripe webhook signatures must be verified using the configured signing
secret and the request body handling required by Stripe. Never fulfill
an order based only on a browser redirect or client-side success
message.

## 📦 Private File Storage

  Runtime                                   Storage
  ----------------------------------------- ----------------------------
  Local development                         Private local disk storage
  Serverless/read-only production runtime   MongoDB GridFS

### Download Authorization

1.  A seller uploads a product file.
2.  The backend validates the upload.
3.  The file is stored privately.
4.  The product passes moderation.
5.  A buyer purchases the product.
6.  The backend verifies the paid order and product ownership.
7.  The authorized buyer receives the file through a protected download
    operation.

Private files must not be exposed through public static URLs. Upload
validation includes file extension, size, and field limits. Internal
storage references should not appear in public product responses.

## 🧾 Invoices, Reviews, and Analytics

### PDF Invoices

The backend generates PDF payment invoices for eligible orders. Invoice
data should come from persisted order and verified payment records.
Never include full card numbers, payment credentials, or secret keys.

### Reviews

-   Purchase-verified review eligibility.
-   One review per purchased product.
-   Buyer review editing and deletion.
-   Seller read-only review access.
-   Administrative review moderation.
-   Product rating recalculation.

### Analytics

The backend supports buyer purchase statistics, seller sales and
earnings reports, product performance insights, monthly revenue
reporting, and administrative marketplace metrics. Data must be scoped
to the authenticated user's permissions.

### Optional AI Assistant

OpenAI or Google Gemini can be configured for product discovery, buyer
support, seller insights, and administrative analytics assistance. AI
responses must respect the requesting user's access permissions and must
not expose private records or secrets.

## 🛡️ Security

  Area                 Protection
  -------------------- ------------------------------------------------
  Authentication       Better Auth
  Token verification   RS256 JWT and JWKS
  Authorization        Role and ownership checks
  Validation           Zod and Mongoose validation
  HTTP headers         Helmet and CORS
  CORS                 Explicit origin allowlist with exposed
                       Content-Disposition and X-Request-Id headers
  Rate limiting        Global API limit plus stricter payment-route limit
  Request tracing      Server-generated X-Request-Id header and
                       requestId field in error responses
  Cache control        Private, no-store headers on auth, user, order,
                       wishlist, dashboard, admin, seller, and AI APIs
  Payments             Stripe session and webhook verification
  Uploads              Extension, size, and field validation
  Downloads            Authentication and purchase-ownership checks
  CSV exports          Formula-injection neutralization, RFC 4180
                       quoting, row cap, and no-store responses
  Account protection   Blocked-account enforcement
  Storage              Private files and protected storage references

Additional practices implemented in the codebase:

-   Client-submitted prices, roles, commissions, and payment statuses are
    never trusted; values are derived or verified on the server.
-   Credentials and secrets are kept out of source control.
-   Payment fulfillment is idempotent and webhook signatures are verified.
-   Ownership is checked for protected resources.
-   Administrative operations are protected by admin authorization and
    recorded in the audit trail.
-   Client-supplied request IDs are ignored in favor of server-generated
    UUIDs, so correlation IDs cannot be spoofed.
-   Tokens, secrets, and sensitive payment data are not logged.
-   HTTPS should be terminated and enforced in production.

## 🧰 Technology Stack

  Technology                Purpose
  ------------------------- ---------------------------------------
  Node.js                   Runtime
  Express 5.3               REST API framework
  TypeScript 5.9            Type-safe backend development
  MongoDB                   Primary database
  Mongoose 9.13             Database modeling
  MongoDB Native Driver 7   Native database and GridFS operations
  Better Auth 1.7           Authentication
  JSON Web Token            Token verification
  Multer                    File upload handling
  Zod                       Validation
  Stripe SDK                Payment integration
  Stripe Webhooks           Payment event processing
  Helmet                    HTTP security headers
  express-rate-limit        Request rate limiting
  OpenAI / Google Gemini    Optional AI integrations

## 📁 Project Structure

``` text
pixelmart-server/
├── src/
│   ├── app.ts
│   ├── server.ts
│   ├── config/
│   ├── lib/
│   │   ├── auditLog.ts
│   │   ├── csv.ts
│   │   └── wishlist.ts
│   ├── middlewares/
│   ├── models/
│   │   ├── AuditLog.model.ts
│   │   └── WishlistItem.model.ts
│   ├── routes/
│   │   ├── admin.route.ts
│   │   └── wishlist.route.ts
│   └── services/
├── tests/
├── vercel.json
├── .env.example
└── package.json
```

## ⚙️ Installation

### Prerequisites

-   Node.js version compatible with the project dependencies.
-   npm.
-   MongoDB or MongoDB Atlas.
-   Stripe account and API credentials.
-   Git.

### 1. Clone the repository

``` bash
git clone https://github.com/prantodev1/PixelMart_server.git
cd PixelMart_server
```

### 2. Install dependencies

``` bash
npm install
```

### 3. Create your local environment file

Windows PowerShell:

``` powershell
Copy-Item .env.example .env
```

macOS/Linux:

``` bash
cp .env.example .env
```

Configure the values required by the actual application. Never commit
`.env` or publish credentials.

### 4. Start the server

``` bash
npm run dev
```

For a production-style run:

``` bash
npm run build
npm start
```

## 🔑 Environment Variables

The server's `.env.example` is the source of truth. It defines:

-   Runtime: `PORT`, `NODE_ENV`.
-   MongoDB: `MONGODB_URI`, `MONGODB_DB_NAME`, `DNS_SERVERS`.
-   Better Auth / JWT: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`,
    `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
-   Client origins: `CLIENT_URL`, `CORS_ORIGINS`.
-   Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
-   AI: `AI_API_KEY`.
-   Storage and uploads: `STORAGE_DRIVER`, `PRIVATE_STORAGE_DIR`,
    `GRIDFS_BUCKET_NAME`, `MAX_UPLOAD_MB`.
-   Invoice branding: `BUSINESS_NAME`, `BUSINESS_ADDRESS`, `SUPPORT_EMAIL`,
    `SUPPORT_PHONE`.
-   Optional seeding: `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`,
    `SEED_DEMO_PRODUCTS`.

Never expose server secrets through client-side variables.

## 📜 Scripts and Testing

Scripts defined in `package.json`:

``` bash
npm run dev              # tsx watch src/server.ts
npm run build            # tsc
npm start                # node dist/server.js
npm run lint             # eslint src
npm test                 # tsx --test tests/*.test.ts
npm run migrate:gridfs   # migrate local private files to GridFS
```

The Node test suite uses `tsx --test` and covers HTTP hardening (CORS,
request IDs, no-store headers, payment rate limiting), wishlist behavior,
admin audit logs, order pagination and CSV export, file uploads, private
downloads, Stripe webhook handling, invoice generation, review
eligibility, and optional AI integration. Before release, test:

-   Authentication and token verification.
-   Role and resource-ownership authorization.
-   Seller application and product moderation.
-   Order creation and server-side price validation.
-   Stripe Checkout and webhook signature verification.
-   Duplicate-event and duplicate-fulfillment protection.
-   PDF invoice generation.
-   Purchase-authorized downloads.
-   Review eligibility and moderation.
-   Buyer, seller, and admin analytics access.
-   Upload validation and private storage behavior.

Use Stripe test mode and test credentials for development. Do not use
real customer payment details in automated tests.

## 🚀 Deployment

PixelMart Server is deployed separately from the client.

1.  Push the server repository to GitHub.
2.  Import it into the deployment provider.
3.  Confirm the project root and build settings (`npm run build`).
4.  Configure production environment variables from `.env.example`.
5.  Configure the production MongoDB database.
6.  Confirm that file storage supports the deployment runtime.
7.  Set the production client origin in `CLIENT_URL` / `CORS_ORIGINS`.
8.  Configure authentication URLs (`BETTER_AUTH_URL`) and trusted origins.
9.  Configure Stripe production credentials and webhook endpoint.
10. Register the production webhook endpoint in Stripe.
11. Deploy the backend.
12. Test authentication, APIs, payment verification, export headers, rate
    limits, invoices, and protected downloads.

Use HTTPS, keep secrets in deployment settings, verify webhook delivery,
and test private file persistence after deployment. The app sets
`trust proxy` to `1` for one reverse-proxy hop so rate limiting sees the
forwarded client IP on Vercel; adjust this if your deployment adds more
proxy layers.

## 🔗 Related Projects

  ---------------------------------------------------------------------------------------------
  Resource                            Link
  ----------------------------------- ---------------------------------------------------------
  Live Website                        [PixelMart](https://pixel-mart-client-wine.vercel.app/)

  Client Repository                   [PixelMart
                                      Client](https://github.com/prantodev1/PixelMart_client)

  Server Repository                   [PixelMart
                                      Server](https://github.com/prantodev1/PixelMart_server)
  ---------------------------------------------------------------------------------------------

## 📬 Contact

  ----------------------------------------------------------------------------------------
  Platform                            Details
  ----------------------------------- ----------------------------------------------------
  Developer                           Pranto Paul

  GitHub                              [@prantodev1](https://github.com/prantodev1)

  Portfolio                           [Visit
                                      Portfolio](https://protfolio-rust-ten.vercel.app/)

  Email                               <prentodev@gmail.com>
  ----------------------------------------------------------------------------------------

------------------------------------------------------------------------

**PixelMart Server --- Powering secure digital commerce.**
