# NarLit release notes

These changes address F01–F11, B01–B14 and E01 in Omar Alkhateeb’s review. The report describes the earlier revision. This branch changes both the API contract and the web client.

## Prepare a release

1. Back up the database and check historical payouts and payments against Stripe. Identify old batches that still need approval, unpaid holds, duplicate read credits, and old zero-fee invoices. The migrations preserve transaction history. Historical payment fees and credits cannot be reconstructed from the old database alone.
2. Apply both December 12 migrations in Back with `php artisan migrate --force`. The first permits one customer to have multiple subscriptions, normalizes completed transfers, recomputes incomplete batch totals and creates the event review queue. The second adds ticket assignments and fixes guest submissions on SQLite. Restoring the old unique customer constraint requires a database with no repeat customers.
3. Use UTC for Laravel and database connections. Check how timestamps near midnight were stored before the change. Existing timestamps are preserved.
4. Set `FRONTEND_URL` to the web origin and point the Stripe return URLs to its `/billing/success` and `/billing/cancel` pages. Set `NEXT_PUBLIC_API_BASE_URL` to the API base including `/api/v1` and `NEXT_PUBLIC_SITE_URL` to the public website origin before building. The frontend server and browser both need access to the API. Use a shared cache for verification, checkout locks and webhook deduplication.
5. Build Front with Node 24, `npm ci` and `npm run build`. Release both applications together, refresh cached Laravel configuration and restart queue workers. The web client sends a checkout proof from verification or asks a returning reader for their password.
6. Check the enabled plans against Stripe prices, currency and monthly or yearly intervals. Configure the customer portal for payment method updates. Rehearse renewal, declined payment, plan change, cancellation, resume, a second subscription, refund and account closure with Stripe test mode before enabling live billing. Keep fake checkout disabled outside local testing. Live transfers require a separate explicit enablement.

## Annual plan

The default is $7 per month or $84 per year. Saved plans take precedence over these defaults. Before releasing to an installation with saved plans, open **Admin → Settings → Plans & pricing**. If the yearly plan is still $96, use **Match 12 monthly payments** and enter the ID of an active Stripe price for USD 84.00 recurring once a year. Save the amount and price ID together. Confirm that the public pricing page, signup and Stripe test checkout all show the same annual total. A mismatched price blocks checkout. Changing the catalog does not reprice existing Stripe subscriptions.

## Billing and operations

Deliver these Stripe events to `/api/v1/stripe/webhook` with the matching webhook secret.

- `checkout.session.completed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
- `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`
- `charge.refunded`

Run `php artisan billing:reviews` to list events needing attention. Investigate missing settlement data, unsupported currency, multiple payments, overlapping subscriptions and incomplete periods. Correct the underlying problem and redeliver the original event. A successful replay clears the review. Unresolved invoice and refund reviews block new payout batches.

A reader cancellation takes effect at period end. Plan changes invoice the prorated difference immediately. Closing a reader account requests immediate cancellation and removes local profile details and access. The service retains pseudonymous financial and reading records, support history and references to external billing records. An organization or administrator needs an ownership handoff through support.

Administrators can claim, release and resolve guest and member requests at `/admin/support`. Reply using the support mailbox and include the ticket reference. The inbox does not send mail automatically.

## Funding rules

- Active time and article depth are reported by the client. The API applies saved thresholds and serializes credits per reader. The same qualifying read drives estimated impact and payout points. The per-read figure is an estimate.
- Net receipts use the provider payment timestamp, processing fee and cumulative refunds. Annual receipts enter the month collected. This version handles a single recurring price and a single payment in the configured two-decimal currency per invoice.
- Generate closed months in order. The policy snapshot includes the split, minimum and first eligible transfer date. New batches account for later changes to prior receipts using the original split. Negative adjustments exceeding available funds continue into later months.
- Organizations are ranked by points, then ID. Amounts round down to cents and the highest ranked organization gets remaining cents. Balances under the minimum carry forward. A month with no qualifying reads retains the unassigned pool. Only completed transfers count as distributed.
- Processing remains manual. Complete each batch, including a batch consisting entirely of holds, before generating the next one. Inspect the per-item outcomes and reconcile failed or uncertain transfers with Stripe before retrying.

## Repeat the checks

Use disposable databases only. The Laravel suite creates and rebuilds schemas. With dependencies installed in Back and the framework cache, view and session directories present, run `php vendor/bin/phpunit`. For the PostgreSQL migration checks, point the test environment at an isolated empty PostgreSQL database and run `php vendor/bin/phpunit --filter NarlitReviewTest`. Stripe traffic in the integration tests uses an in-memory HTTP stub.

In Front, use the local API base `http://127.0.0.1:8000/api/v1` for the test build. Run `npm run lint`, `npm run build`, then `npm run test:ui`. Playwright starts its own fixture API and production web process on loopback ports 8000 and 39586. Install Playwright Chromium or set `PLAYWRIGHT_CHANNEL=chrome` for an installed Chrome browser. Fixture stories and prices are isolated from the application.
