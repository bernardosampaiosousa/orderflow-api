# OrderFlow API

[![CI](https://github.com/bernardosampaiosousa/orderflow-api/actions/workflows/ci.yml/badge.svg)](https://github.com/bernardosampaiosousa/orderflow-api/actions/workflows/ci.yml)

I built OrderFlow to work through a common checkout problem: what happens when two customers try to buy the last item at the same time?

It's a small REST API for products and orders. The interesting part is the MySQL transaction that checks inventory, saves a snapshot of the product price, and updates stock together. There's no payment processing or frontend.

## Built with

- TypeScript, Node.js 24, Express 5
- MySQL (using `mysql2`, without an ORM)
- Zod for request validation, JWT for authentication, `scrypt` for password hashing
- Vitest, Supertest, Docker Compose

## Run locally

You need Docker and Docker Compose.

```bash
git clone https://github.com/bernardosampaiosousa/orderflow-api.git
cd orderflow-api
cp .env.example .env
```

Set `DB_PASSWORD` and `MYSQL_ROOT_PASSWORD` to different, strong passwords. Generate a random `JWT_SECRET` with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Then start the stack:

```bash
docker compose up --build -d
curl http://localhost:3000/health
```

The health endpoint checks MySQL and returns `{"status":"ok"}` when the database is ready.
Compose also runs the additive schema migration before starting the API, including when an existing MySQL volume is reused.

**Existing Docker volumes:** MySQL only uses the initial password when the volume is created. If you change the password in `.env` later, update the user inside MySQL too; don't delete the volume just to fix credentials.

For a local Node.js setup, use Node 22+ and an existing MySQL database:

```bash
npm ci
npm run docs:install
cp .env.example .env
npm run db:migrate
npm run dev
```

## Operations

The API exposes its OpenAPI 3.1 contract at http://localhost:3000/openapi.json. Explore the interactive Swagger UI at http://localhost:3000/docs. The pinned Swagger UI assets are installed locally by `npm run docs:install` (included in the Docker build), not loaded from a CDN. JWT authorization is kept in browser memory only. Each HTTP response includes a server-generated `X-Request-Id`; JSON access logs contain the same ID, method, status and elapsed time, not query strings, headers or request bodies.

`npm run db:migrate` records the SHA-256 of each numbered SQL file in `schema_migrations`, serializes concurrent runners with a MySQL advisory lock, and rejects edited, missing or out-of-order migrations. Existing installations replay the idempotent `001_init.sql` once to establish the baseline; this does not verify every existing column. Never edit an applied migration. MySQL DDL is not transactional: future migration scripts must be restart-safe and reviewed against a backup before deployment.

## API routes

| Method | Route | Who can use it |
| --- | --- | --- |
| `POST` | `/api/auth/register` | Anyone |
| `POST` | `/api/auth/login` | Anyone |
| `GET` | `/api/auth/me` | Signed-in users |
| `GET` | `/api/products` | Anyone |
| `GET` | `/api/products/:id` | Anyone |
| `POST` | `/api/products` | Admins |
| `PATCH` | `/api/products/:id` | Admins |
| `POST` | `/api/orders` | Signed-in users |
| `GET` | `/api/orders` | Owner (or admin) |
| `GET` | `/api/orders/:id` | Owner (or admin) |
| `POST` | `/api/orders/:id/cancel` | Owner (or admin) |

All requests and responses use JSON. Authenticated routes expect `Authorization: Bearer <token>`.
Login and registration each allow eight requests with parsed bodies per client IP in a fixed one-minute window. Excess requests return HTTP 429 with `Retry-After` in seconds. The counters are process-local and bounded in memory; they reset on restart and do not coordinate across replicas. Forwarded IP headers are not trusted by default. A deployment behind a proxy must configure trusted proxy hops and use a shared limiter or gateway; this simple limit does not stop distributed credential attacks.
`POST /api/orders` also **requires** an `Idempotency-Key` header (8–128 letters, numbers, hyphens or underscores).
Generate a new key for each intended purchase and reuse that key with the **same items and quantities** if the request times out. Retrying returns the original order (HTTP 201); using the same key with different items returns HTTP 409.

A typical flow is:

1. Register with `POST /api/auth/register`.
2. Sign in and use the returned JWT.
3. Browse products with `GET /api/products`.
4. Send `POST /api/orders` with product IDs and quantities.

Example order body:

```json
{
  "items": [
    { "productId": "YOUR-PRODUCT-UUID", "quantity": 2 }
  ]
}
```

New accounts are customers. To test admin-only routes on your own database, register a test user and update its role using an administrative MySQL session:

```sql
UPDATE users SET role = 'ADMIN' WHERE email = 'your-test-email@example.com';
```

Log in again after the role change. There is deliberately no public admin registration route.

With a product ID from the catalog, a checkout request looks like this:

```bash
curl -X POST http://localhost:3000/api/orders \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer YOUR_TOKEN' \
  -H 'Idempotency-Key: checkout-attempt-10001' \
  -d '{"items":[{"productId":"YOUR-PRODUCT-UUID","quantity":1}]}'
```

## Why checkout uses a transaction

The API locks the requested product rows with `SELECT ... FOR UPDATE`. It then checks stock, inserts the order and its items, and decrements inventory. If any step fails, MySQL rolls back the entire checkout. Product prices are saved in cents on each order item, so a later price change doesn't rewrite old orders.

Cancellation locks the order, restores stock once, and changes its status to `CANCELLED`. Repeating a cancellation returns a conflict instead of incrementing inventory again.

Idempotency keys are stored with a hash of the requested items and the original response in the same transaction. Concurrent requests with the same key cannot both create an order: an atomic upsert obtains an exclusive key lock, and later transactions receive the saved result. A plain duplicate-key insert followed by a locking read can deadlock when several retries compete to upgrade their locks; the upsert avoids that upgrade pattern. Failed transactions release their keys so a subsequent retry can proceed.

The code for this lives in [`src/services/orders.ts`](src/services/orders.ts), with the rules for line prices in [`src/services/orderPolicy.ts`](src/services/orderPolicy.ts).

### Checkout flow

```mermaid
flowchart TD
    A["POST /api/orders"] --> B["Validate items"]
    B --> C["Begin MySQL transaction"]
    C --> D["Lock product rows"]
    D --> E{"Products active and enough stock?"}
    E -->|No| F["Roll back and return an error"]
    E -->|Yes| G["Save order, items and decrement stock"]
    G --> H["Commit"]
```

The [MySQL integration test](tests/integration/mysql.test.ts) sends two simultaneous checkouts for the final unit of a product. It verifies that only one succeeds and that stock never becomes negative.

## Tests

```bash
npm run check
```

This runs TypeScript checks, unit/API tests, and a production build. The test suite uses fake database responses for most route tests. A separate integration suite exercises the checkout rules against a temporary MySQL test database:

```bash
TEST_MYSQL_URL=mysql://orderflow:your-password@127.0.0.1:3306/orderflow_test npm run test:integration
```

Only run the integration suite against a disposable database whose name ends in `_test`; it clears test tables.

## Local load smoke test

With the local API running and k6 installed, run `k6 run benchmarks/catalog.js`. This bounded, read-only test targets health and catalog reads on localhost; thresholds are goals, not benchmark results. It does not measure concurrent checkout throughput. GitHub Actions starts an isolated Compose stack, seeds 100 fictional catalog products, checks the Swagger UI assets, and runs the same 20-second, five-user test. The summary JSON is saved as a workflow artifact.

### Concurrent checkout benchmark

GitHub Actions also runs a separate bounded write workload in the disposable Compose database. It creates a fresh customer and submits two bursts of ten parallel HTTP requests:

- Ten distinct checkout keys compete for four units; exactly four orders must succeed and six must return `INSUFFICIENT_STOCK`.
- Ten requests share one checkout key; every response must reference the same order, and inventory must decrease only once.

The script verifies stock and order history over HTTP. CI additionally checks MySQL directly for five orders, five committed replay keys, and the exact quantities sold. Expected stock conflicts are not transport failures. Each burst has a p95 latency target of 3 seconds; the resulting JSON artifact records measurements, not a production throughput claim.

To reproduce on a **new, disposable** local Compose stack only (never use an existing or shared database), set the local Compose credentials, start the stack, then run:

```bash
docker compose exec -T db mysql -uorderflow -p"$DB_PASSWORD" orderflow < benchmarks/checkout-seed.sql
DISPOSABLE_CHECKOUT=yes k6 run --summary-export k6-checkout-summary.json benchmarks/checkout.js
docker compose exec -T db mysql -N -B -uorderflow -p"$DB_PASSWORD" orderflow < benchmarks/checkout-verify.sql
```

Export the disposable database password as `DB_PASSWORD` in your shell first. The final query must return `0,4,5,5,4,1`. The fixtures and fixed customer are deliberately single-use. The test writes data and does not clean existing databases. CI destroys its isolated stack after the run.

## Current limits

This is a portfolio API, not an e-commerce system you should deploy as-is. It has no payment flow, inventory reservations, or distributed rate limiting. My next priorities would be longer, varied checkout workloads and deployment-specific observability.

Licensed under MIT.
