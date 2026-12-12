<?php

namespace App\Services\Billing;

use App\Exceptions\ApiException;
use App\Models\Payment;
use App\Models\Subscription;
use App\Models\User;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Stripe\Event;
use Stripe\Exception\SignatureVerificationException;
use Stripe\StripeClient;
use Stripe\Webhook;
use UnexpectedValueException;

class StripeWebhookService
{
    public function __construct(
        protected SubscriptionService $subscriptionService,
    ) {}

    public function handle(string $payload, string $signature): void
    {
        $event = $this->constructEvent($payload, $signature);
        $processedKey = "narlit:stripe:webhook:processed:{$event->id}";
        $lock = Cache::lock("narlit:stripe:webhook:lock:{$event->id}", 30);

        $lock->block(5, function () use ($event, $processedKey): void {
            if (Cache::has($processedKey)) {
                return;
            }

            try {
                DB::transaction(function () use ($event): void {
                    match ($event->type) {
                        'checkout.session.completed' => $this->handleCheckoutCompleted($event),
                        'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted' => $this->handleSubscriptionEvent($event),
                        'charge.refunded' => $this->handleRefund($event),
                        'invoice.paid', 'invoice.payment_succeeded' => $this->handleInvoicePaid($event),
                        'invoice.payment_failed' => $this->handleInvoiceFailed($event),
                        default => null,
                    };
                }, 3);
            } catch (\Throwable $failure) {
                DB::table('billing_reviews')->updateOrInsert(['event_id' => $event->id], [
                    'event_type' => $event->type,
                    'object_id' => $event->data->object->id ?? null,
                    'reason' => $failure instanceof ApiException ? $failure->getMessage() : class_basename($failure),
                    'last_seen_at' => now(),
                ]);
                throw $failure; // Allow Stripe to retry after incomplete settlement or a transient error.
            }
            DB::table('billing_reviews')->where('event_id', $event->id)->delete();

            Cache::put($processedKey, true, now()->addDays(7));
        });
    }

    protected function handleCheckoutCompleted(Event $event): void
    {
        $session = $event->data->object;

        if (($session->mode ?? null) !== 'subscription' || empty($session->subscription)) {
            return;
        }

        $user = $this->resolveUserFromMetadata($session->metadata?->toArray() ?? [], $session->client_reference_id ?? null);
        $stripeSubscription = $this->client()->subscriptions->retrieve((string) $session->subscription, []);
        $this->syncStripeSubscription($user, $stripeSubscription, $this->resolvePlanFromStripe($stripeSubscription, null));
        cache()->forget('checkout:open:'.$user->public_id);
        cache()->forget('checkout:proof:'.$user->public_id);
    }

    protected function handleSubscriptionEvent(Event $event): void
    {
        // Fetch current state when older snapshots are delivered after an update.
        $stripeSubscription = $event->type === 'customer.subscription.deleted'
            ? $event->data->object : $this->client()->subscriptions->retrieve($event->data->object->id);
        $user = $this->resolveUserFromStripeSubscription($stripeSubscription);
        $plan = $this->resolvePlanFromStripe($stripeSubscription, $stripeSubscription->metadata->plan ?? null);

        $this->syncStripeSubscription($user, $stripeSubscription, $plan);
    }

    protected function invoiceSubscription(object $invoice): ?string
    {
        $ref = $invoice->parent->subscription_details->subscription ?? $invoice->subscription ?? null;

        return is_string($ref) ? $ref : ($ref->id ?? null);
    }

    protected function handleInvoicePaid(Event $event): void
    {
        $invoice = $event->data->object;
        $id = $this->invoiceSubscription($invoice);
        if (! $id) {
            return; // One-off invoice
        }
        $remote = $this->client()->subscriptions->retrieve($id);
        $user = $this->resolveUserFromStripeSubscription($remote);
        $subscription = $this->syncStripeSubscription($user, $remote, $this->resolvePlanFromStripe($remote, null));
        $gross = (int) $invoice->amount_paid;
        if ($gross === 0) {
            return;
        }

        $intent = $invoice->payment_intent ?? null;
        if (! $intent) {
            $list = $this->client()->invoicePayments->all(['invoice' => $invoice->id, 'status' => 'paid', 'limit' => 2]);
            if (count($list->data) !== 1) {
                throw new ApiException('Review invoice payment allocation.', 503);
            }
            $intent = $list->data[0]->payment->payment_intent ?? null;
        }
        $intent = is_string($intent) ? $intent : ($intent->id ?? null);
        $paidAt = $invoice->status_transitions->paid_at ?? null;
        if (! $intent || ! $paidAt) {
            throw new ApiException('Payment reference or paid date missing.', 503);
        }
        $charge = $this->client()->paymentIntents->retrieve($intent, ['expand' => ['latest_charge.balance_transaction']])->latest_charge;
        $balance = $charge->balance_transaction ?? null;
        $currency = strtoupper($invoice->currency);
        if (! isset($balance->fee) || $balance->amount !== $gross || strtoupper($balance->currency) !== $currency
            || $currency !== strtoupper(config('services.stripe.currency', 'USD'))) {
            throw new ApiException('Fee unavailable or settlement requires reconciliation.', 503);
        }

        $payment = Payment::query()->where('stripe_invoice_id', $invoice->id)->lockForUpdate()->first() ?? new Payment;
        $refund = max((int) ($payment->metadata['refunded_cents'] ?? 0), (int) $charge->amount_refunded);
        $refunded = $payment->status === 'refunded' || $refund >= $gross;
        $payment->fill([
            'public_id' => $payment->public_id ?? (string) Str::uuid(),
            'stripe_payment_intent' => $intent,
            'user_id' => $user->id,
            'subscription_id' => $subscription->id,
            'stripe_invoice_id' => $invoice->id,
            'amount' => $gross / 100,
            'stripe_fee' => $balance->fee / 100,
            'net_amount' => $refunded ? 0 : max(0, $gross - $refund - $balance->fee) / 100,
            'currency' => $currency,
            'status' => $refunded ? 'refunded' : 'paid',
            'paid_at' => now()->createFromTimestampUTC($paidAt),
            'metadata' => array_merge($payment->metadata ?? [], [
                'stripe_event_id' => $event->id, 'balance_transaction' => $balance->id, 'refunded_cents' => $refund,
            ]),
        ])->save();
    }

    protected function handleRefund(Event $event): void
    {
        $charge = $event->data->object;
        if (empty($charge->payment_intent)) {
            return;
        }
        $payment = Payment::query()->where('stripe_payment_intent', $charge->payment_intent)->lockForUpdate()->first();
        if (! $payment || $payment->status === 'refunded') {
            return; // Invoice handling also reads the cumulative refund directly from the charge.
        }
        $refund = (int) $charge->amount_refunded;
        if ($refund <= ($payment->metadata['refunded_cents'] ?? 0)) {
            return;
        }
        $full = $refund >= $charge->amount;
        $payment->forceFill([
            'net_amount' => max(0, round($payment->amount * 100) - round($payment->stripe_fee * 100) - $refund) / 100,
            'status' => $full ? 'refunded' : 'paid',
            'refunded_at' => $full ? now()->createFromTimestampUTC($event->created) : null,
            'metadata' => array_merge($payment->metadata ?? [], ['refunded_cents' => $refund]),
        ])->save();
    }

    protected function handleInvoiceFailed(Event $event): void
    {
        $id = $this->invoiceSubscription($event->data->object);
        if ($id) {
            $remote = $this->client()->subscriptions->retrieve($id);
            $this->syncStripeSubscription($this->resolveUserFromStripeSubscription($remote), $remote, $this->resolvePlanFromStripe($remote, null));
        }
    }

    public function syncStripeSubscription(User $user, object $stripeSubscription, ?string $plan): Subscription
    {
        $item = $stripeSubscription->items->data[0] ?? null;
        $start = $item->current_period_start ?? $stripeSubscription->current_period_start ?? null;
        $end = $item->current_period_end ?? $stripeSubscription->current_period_end ?? null;
        if (! $start || $end <= $start || ! isset($item->price->unit_amount)) {
            throw new ApiException('Missing or inconsistent subscription period or price.', 503);
        }
        $localStatus = $this->mapStripeStatus((string) $stripeSubscription->status);

        return $this->subscriptionService->syncSubscription($user, [
            'public_id' => (string) Str::uuid(),
            'stripe_customer_id' => (string) $stripeSubscription->customer,
            'stripe_subscription_id' => (string) $stripeSubscription->id,
            'plan' => match ($item->price->recurring->interval ?? null) {
                'month' => 'monthly',
                'year' => 'yearly',
                default => throw new ApiException('Subscription interval requires review.', 503),
            },
            'amount' => number_format(((int) ($stripeSubscription->items->data[0]->price->unit_amount ?? 0)) / 100, 2, '.', ''),
            'currency' => strtoupper((string) ($stripeSubscription->currency ?? 'usd')),
            'status' => $localStatus,
            'started_at' => now()->createFromTimestampUTC($start),
            'expires_at' => now()->createFromTimestampUTC($end),
            'canceled_at' => ($stripeSubscription->cancel_at_period_end ?? false) || $localStatus === 'canceled'
                ? now()->createFromTimestampUTC($stripeSubscription->canceled_at ?? time()) : null,
            'trial_ends_at' => isset($stripeSubscription->trial_end) && $stripeSubscription->trial_end ? now()->createFromTimestampUTC((int) $stripeSubscription->trial_end) : null,
            'metadata' => [
                'stripe_status' => $stripeSubscription->status,
                'plan_key' => $plan ?? 'monthly',
            ],
        ]);
    }

    protected function resolveUserFromMetadata(array $metadata, mixed $clientReferenceId = null): User
    {
        $userId = $metadata['user_id'] ?? $clientReferenceId;
        $user = User::query()->find($userId);

        if ($user === null) {
            throw new ApiException('Stripe webhook user mapping failed.', 404);
        }

        return $user;
    }

    protected function resolveUserFromStripeSubscription(object $stripeSubscription): User
    {
        $userId = $stripeSubscription->metadata->user_id ?? null;

        if ($userId !== null) {
            $user = User::query()->find($userId);

            if ($user !== null) {
                return $user;
            }
        }

        $existingSubscription = Subscription::query()
            ->where('stripe_subscription_id', (string) $stripeSubscription->id)
            ->first();

        if ($existingSubscription !== null) {
            return $existingSubscription->user;
        }

        throw new ApiException('Stripe webhook user mapping failed.', 404);
    }

    protected function resolvePlanFromStripe(object $stripeSubscription, ?string $fallback): string
    {
        $fallback ??= $stripeSubscription->metadata->plan ?? null;
        if ($fallback && ! in_array($fallback, ['yearly', 'monthly'], true)) {
            return $fallback;
        }
        $interval = $stripeSubscription->items->data[0]->price->recurring->interval ?? null;

        return match ($interval) {
            'year' => 'yearly',
            'month' => 'monthly',
            default => $fallback ?? 'monthly',
        };
    }

    protected function mapStripeStatus(string $status): string
    {
        return match ($status) {
            'active', 'trialing' => 'active',
            'canceled', 'incomplete_expired' => 'canceled',
            'past_due' => 'past_due',
            'unpaid' => 'unpaid',
            default => 'incomplete',
        };
    }

    protected function constructEvent(string $payload, string $signature): Event
    {
        $secret = (string) config('services.stripe.webhook_secret');

        if ($secret === '') {
            throw new ApiException('Stripe webhook secret is not configured.', 500);
        }

        try {
            return Webhook::constructEvent($payload, $signature, $secret);
        } catch (UnexpectedValueException|SignatureVerificationException $exception) {
            throw new ApiException('Invalid Stripe webhook signature.', 400);
        }
    }

    protected function client(): StripeClient
    {
        $secret = (string) config('services.stripe.secret');

        if ($secret === '') {
            throw new ApiException('Stripe is not configured.', 500);
        }

        return new StripeClient($secret);
    }
}
