<?php

namespace App\Services\Member;

use App\Exceptions\ApiException;
use App\Models\Payment;
use App\Models\Subscription;
use App\Models\User;
use App\Services\Admin\PlatformSettingsService;
use App\Services\Billing\StripeCheckoutService;
use App\Services\Billing\StripeWebhookService;
use Stripe\Exception\ApiErrorException;
use Stripe\StripeClient;

class MemberSubscriptionService
{
    public function __construct(
        protected PlatformSettingsService $settings,
        protected StripeWebhookService $webhooks,
    ) {}

    public function show(User $user): array
    {
        $subscription = $this->latest($user);
        $currency = $subscription?->currency ?? (string) config('services.stripe.currency', 'USD');
        $currentPlan = $subscription?->metadata['plan_key'] ?? $subscription?->plan;

        return [
            'subscription' => $this->present($subscription),
            'plans' => $this->planCatalogueForMember($currentPlan, $currency),
            'invoices' => $this->invoices($user),
        ];
    }

    public function changePlan(User $user, string $plan): array
    {
        $catalogue = $this->planCatalogue();
        $target = collect($catalogue)->firstWhere('key', $plan);

        if ($target === null) {
            throw new ApiException('Choose a valid plan.', 422);
        }

        $subscription = $this->latest($user);
        if ($subscription === null) {
            throw new ApiException('You do not have an active subscription to change.', 404);
        }

        if (($subscription->metadata['plan_key'] ?? $subscription->plan) === $plan && ! $subscription->canceled_at) {
            return $this->show($user);
        }
        $subscription = $this->updateProvider($user, $subscription, false, $target);

        return array_merge(
            ['subscription' => $this->present($subscription->refresh())],
            ['plans' => $this->planCatalogueForMember($plan, $subscription->currency)],
        );
    }

    public function cancel(User $user): array
    {
        $subscription = $this->latest($user);
        if ($subscription === null) {
            throw new ApiException('No subscription found to cancel.', 404);
        }

        if ($subscription->canceled_at === null) {
            $subscription = $this->updateProvider($user, $subscription, true);
        }

        return ['subscription' => $this->present($subscription->refresh())];
    }

    public function resume(User $user): array
    {
        $subscription = $this->latest($user);
        if ($subscription === null) {
            throw new ApiException('No subscription found to resume.', 404);
        }

        $subscription = $this->updateProvider($user, $subscription, false);

        return ['subscription' => $this->present($subscription->refresh())];
    }

    public function updatePaymentMethod(User $user): array
    {
        $subscription = $this->latest($user);
        if ($subscription === null) {
            throw new ApiException('No subscription found.', 404);
        }

        try {
            $session = $this->client()->billingPortal->sessions->create([
                'customer' => $subscription->stripe_customer_id,
                'return_url' => rtrim(config('services.stripe.frontend_url'), '/').'/subscription',
                'flow_data' => ['type' => 'payment_method_update'],
            ]);
        } catch (ApiErrorException) {
            throw new ApiException('The billing portal is temporarily unavailable.', 502);
        }

        return ['portal_url' => $session->url, 'checkout_url' => $session->url];
    }

    public function endNow(Subscription $subscription): void
    {
        if (! $this->isSimulated($subscription)) {
            try {
                $api = $this->client()->subscriptions;
                $remote = $api->retrieve($subscription->stripe_subscription_id);
                if (! in_array($remote->status, ['canceled', 'incomplete_expired'], true)) {
                    $remote = $api->cancel($subscription->stripe_subscription_id);
                }
                if (! in_array($remote->status, ['canceled', 'incomplete_expired'], true)) {
                    throw new ApiException('Stripe has not confirmed cancellation. Please retry.', 502);
                }
            } catch (ApiErrorException) {
                throw new ApiException('Could not confirm cancellation. Your account remains open.', 502);
            }
        }
        $subscription->forceFill(['status' => 'canceled', 'canceled_at' => now()])->save();
    }

    private function updateProvider(User $user, Subscription $subscription, bool $cancel, ?array $plan = null): Subscription
    {
        if ($subscription->status !== 'active' || ! $subscription->expires_at?->isFuture()) {
            throw new ApiException('This subscription can no longer be changed.', 422);
        }
        if ($this->isSimulated($subscription)) {
            $subscription->canceled_at = $cancel ? now() : null;
            if ($plan) {
                $subscription->plan = $plan['billing_interval'];
                $subscription->metadata = array_merge($subscription->metadata ?? [], ['plan_key' => $plan['key']]);
                $subscription->amount = $plan['display_price'];
                $subscription->started_at = now();
                $subscription->expires_at = $plan['billing_interval'] === 'yearly' ? now()->addYear() : now()->addMonthNoOverflow();
            }
            $subscription->save();

            return $subscription;
        }

        $payload = ['cancel_at_period_end' => $cancel];
        try {
            $api = $this->client()->subscriptions;
            if ($plan) {
                $remote = $api->retrieve($subscription->stripe_subscription_id);
                if (! $plan['stripe_price_id'] || count($remote->items->data) !== 1) {
                    throw new ApiException('This plan cannot be changed online.', 422);
                }
                StripeCheckoutService::validatePrice($this->client(), $plan);
                $payload += [
                    'items' => [['id' => $remote->items->data[0]->id, 'price' => $plan['stripe_price_id']]],
                    'metadata' => ['plan' => $plan['key'], 'selected_plan_key' => $plan['key']],
                    'payment_behavior' => 'error_if_incomplete',
                    'proration_behavior' => 'always_invoice',
                ];
            }
            $remote = $api->update($subscription->stripe_subscription_id, $payload);
        } catch (ApiErrorException) {
            throw new ApiException('Stripe could not confirm the change. Check your payment method and try again.', 502);
        }

        if ($remote->cancel_at_period_end !== $cancel || $remote->status !== 'active'
            || ($plan && $remote->items->data[0]->price->id !== $plan['stripe_price_id'])) {
            throw new ApiException('The change is not confirmed. Refresh your subscription before retrying.', 409);
        }

        return $this->webhooks->syncStripeSubscription($user, $remote, $plan['key'] ?? $subscription->metadata['plan_key'] ?? $subscription->plan);
    }

    private function isSimulated(Subscription $subscription): bool
    {
        return config('services.stripe.fake_checkout') && str_starts_with($subscription->stripe_subscription_id, 'fake_subscription_');
    }

    protected function client(): StripeClient
    {
        if (! ($secret = config('services.stripe.secret')) || config('services.stripe.fake_checkout')) {
            throw new ApiException('Online billing is not configured.', 503);
        }

        return new StripeClient($secret);
    }

    public function planCatalogue(): array
    {
        $settings = $this->settings->group('subscription_plans');
        $plans = $settings['plans'] ?? [];

        if (! is_array($plans)) {
            return [];
        }

        return collect($plans)
            ->filter(fn (mixed $plan): bool => is_array($plan) && ($plan['enabled'] ?? false) === true)
            ->map(fn (array $plan): array => $this->normalisePlan($plan))
            ->filter(fn (array $plan): bool => $plan !== [])
            ->values()
            ->all();
    }

    protected function planCatalogueForMember(?string $currentPlan, string $currency): array
    {
        return collect($this->planCatalogue())
            ->map(function (array $plan) use ($currentPlan, $currency): array {
                $plan['currency'] = $currency;
                $plan['is_current'] = $plan['key'] === $currentPlan;
                $plan['amount'] = $plan['display_price'];
                $plan['price'] = $plan['display_price'];
                $plan['interval'] = $plan['billing_interval'];

                return $plan;
            })
            ->all();
    }

    protected function normalisePlan(array $plan): array
    {
        foreach (['key', 'name', 'billing_interval', 'display_price'] as $field) {
            if (! array_key_exists($field, $plan) || ! is_scalar($plan[$field])) {
                return [];
            }
        }

        $stripePriceId = $plan['stripe_price_id'] ?? null;

        if ($stripePriceId !== null && ! is_scalar($stripePriceId)) {
            return [];
        }

        return [
            'key' => (string) $plan['key'],
            'name' => (string) $plan['name'],
            'billing_interval' => (string) $plan['billing_interval'],
            'display_price' => (string) $plan['display_price'],
            'stripe_price_id' => $stripePriceId === null ? null : (string) $stripePriceId,
            'enabled' => true,
        ];
    }

    protected function latest(User $user): ?Subscription
    {
        return Subscription::query()
            ->where('user_id', $user->id)
            ->orderByRaw("CASE WHEN status = 'active' AND expires_at > ? THEN 0 ELSE 1 END", [now()])
            ->latest('started_at')->latest('id')
            ->first();
    }

    protected function present(?Subscription $subscription): array
    {
        if ($subscription === null) {
            return [
                'public_id' => null,
                'plan' => null,
                'amount' => '0.00',
                'currency' => (string) config('services.stripe.currency', 'USD'),
                'status' => 'inactive',
                'started_at' => null,
                'expires_at' => null,
                'canceled_at' => null,
                'next_billing_date' => null,
                'current_period_start' => null,
                'current_period_end' => null,
                'cancel_at' => null,
                'card_brand' => null,
                'card_last_four' => null,
                'payment_method_id' => null,
                'payment_method' => null,
            ];
        }

        $meta = $subscription->metadata ?? [];
        $cardBrand = $meta['card_brand'] ?? null;
        $cardLast4 = $meta['card_last4'] ?? ($meta['card_last_four'] ?? null);
        $expMonth = $meta['card_exp_month'] ?? null;
        $expYear = $meta['card_exp_year'] ?? null;
        $paymentMethodId = $meta['payment_method_id'] ?? null;

        return [
            'public_id' => $subscription->public_id,
            'plan' => $subscription->metadata['plan_key'] ?? $subscription->plan,
            'amount' => number_format((float) $subscription->amount, 2, '.', ''),
            'currency' => $subscription->currency,
            'status' => $subscription->status,
            'started_at' => $subscription->started_at?->toIso8601String(),
            'expires_at' => $subscription->expires_at?->toIso8601String(),
            'canceled_at' => $subscription->canceled_at?->toIso8601String(),
            'cancel_at' => $subscription->canceled_at ? $subscription->expires_at?->toIso8601String() : null,
            'current_period_start' => $subscription->started_at?->toIso8601String(),
            'current_period_end' => $subscription->expires_at?->toIso8601String(),
            'next_billing_date' => $subscription->canceled_at === null
                ? $subscription->expires_at?->toIso8601String()
                : null,
            'card_brand' => $cardBrand,
            'card_last_four' => $cardLast4,
            'payment_method_id' => $paymentMethodId,
            'payment_method' => $cardLast4 ? [
                'brand' => $cardBrand,
                'last4' => $cardLast4,
                'exp_month' => $expMonth,
                'exp_year' => $expYear,
            ] : null,
        ];
    }

    protected function invoices(User $user): array
    {
        return Payment::query()
            ->where('user_id', $user->id)
            ->orderByDesc('paid_at')
            ->limit(24)
            ->get()
            ->map(fn (Payment $p): array => [
                'public_id' => $p->public_id,
                'amount' => number_format((float) $p->amount, 2, '.', ''),
                'currency' => $p->currency,
                'status' => $p->status,
                'invoice_number' => $p->stripe_invoice_id,
                'paid_at' => $p->paid_at?->toIso8601String(),
                'pdf_url' => null,
                'created_at' => $p->created_at?->toIso8601String(),
            ])
            ->all();
    }
}
