# PixelMart Server

### Backend API for a Multi-Vendor Digital Product Marketplace

PixelMart Server powers the PixelMart digital marketplace. It provides
authentication, authorization, product and seller workflows, order
processing, Stripe payment verification, private digital file delivery,
invoices, analytics, and administrative operations.

> **Accuracy note:** This README is based on the project details
> currently available. Exact API paths, environment-variable names,
> model fields, and npm scripts must be verified against the current
> source code, `package.json`, and `.env.example`. No unverified
> endpoint or configuration name is invented here.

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
  HTTP headers         Helmet
  CORS                 Explicit origin allowlist
  Rate limiting        Express rate limiting
  Payments             Stripe session and webhook verification
  Uploads              Extension, size, and field validation
  Downloads            Authentication and purchase-ownership checks
  Account protection   Blocked-account enforcement
  Storage              Private files and protected storage references

Additional requirements: - Never trust client-submitted prices, roles,
commissions, or payment statuses. - Never commit credentials or expose
server secrets. - Make payment fulfillment idempotent. - Validate
ownership for every protected resource. - Protect administrative
operations. - Avoid logging tokens, secrets, or sensitive payment
data. - Use HTTPS in production.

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
│   ├── middlewares/
│   ├── models/
│   ├── routes/
│   └── services/
├── tests/
├── vercel.json
├── .env.example
└── package.json
```

Confirm exact filenames and modules against the current repository.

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

Inspect the `scripts` section in `package.json` and run the appropriate
development command. The exact command is intentionally not assumed
here.

## 🔑 Environment Variables

The server's `.env.example` is the source of truth for exact variable
names. Depending on enabled integrations, configuration may include:

-   MongoDB connection settings.
-   Better Auth and JWT/JWKS settings.
-   Client origin and CORS configuration.
-   Stripe API credentials.
-   Stripe webhook signing secret.
-   Private file-storage settings.
-   Optional OpenAI or Gemini credentials.
-   Google OAuth credentials, if enabled.
-   Runtime and deployment configuration.

Use only variable names actually defined by `.env.example`. Never expose
server secrets through client-side variables.

## 📜 Scripts and Testing

Inspect available commands with:

``` bash
npm run
```

Run only scripts defined in `package.json`. Before release, test:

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
3.  Confirm the project root and build settings.
4.  Configure production environment variables from `.env.example`.
5.  Configure the production MongoDB database.
6.  Confirm that file storage supports the deployment runtime.
7.  Set the production client origin in the CORS allowlist.
8.  Configure authentication URLs and trusted origins.
9.  Configure Stripe production credentials.
10. Register the production webhook endpoint in Stripe.
11. Deploy the backend.
12. Test authentication, APIs, payment verification, invoices, and
    protected downloads.

Use HTTPS, keep secrets in deployment settings, verify webhook delivery,
and test private file persistence after deployment.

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
