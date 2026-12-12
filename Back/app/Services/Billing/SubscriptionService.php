<?php

namespace App\Services\Billing;

use App\Exceptions\ApiException;
use App\Models\Subscription;
use App\Models\User;
use Illuminate\Support\Facades\DB;

class SubscriptionService
{
    public function userHasRequiredAccess(User $user): bool
    {
        if ($this->userIsOrganization($user)) {
            return $user->organizationProfile?->verification_status === 'approved';
        }

        return $this->userHasActiveSubscription($user);
    }

    public function userHasActiveSubscription(User $user): bool
    {
        return Subscription::query()
            ->where('user_id', $user->id)
            ->where('status', 'active')
            ->where('expires_at', '>', now())
            ->exists();
    }

    public function activateUser(User $user): void
    {
        if (! $user->deleted_at) {
            $user->forceFill(['is_active' => true])->save();
        }
    }

    public function deactivateUser(User $user): void
    {
        $user->forceFill(['is_active' => false])->save();
    }

    public function syncSubscription(User $user, array $attributes): Subscription
    {
        return DB::transaction(function () use ($user, $attributes): Subscription {
            $owner = User::query()->lockForUpdate()->findOrFail($user->id);
            $subscription = Subscription::query()->firstOrNew([
                'stripe_subscription_id' => $attributes['stripe_subscription_id'],
            ]);

            if ($attributes['status'] === 'active' && $attributes['expires_at'] > now()) {
                $conflict = Subscription::query()->where('user_id', $owner->id)
                    ->where('stripe_subscription_id', '!=', $attributes['stripe_subscription_id'])
                    ->where('status', 'active')->where('expires_at', '>', now())->exists();
                if ($conflict || $owner->deleted_at) {
                    throw new ApiException('Overlapping subscription or closed account requires review.', 409);
                }
            }

            if ($subscription->exists) {
                if ($subscription->user_id !== $owner->id || $subscription->stripe_customer_id !== $attributes['stripe_customer_id']) {
                    throw new ApiException('Subscription ownership mismatch.', 409);
                }
                unset($attributes['public_id']);
                $attributes['metadata'] = array_merge($subscription->metadata ?? [], $attributes['metadata'] ?? []);
            }
            $subscription->fill($attributes);
            $subscription->user_id = $owner->id;
            $subscription->save();

            $owner->forceFill(['is_active' => ! $owner->deleted_at && $owner->email_verified_at !== null
                && $this->userHasActiveSubscription($owner)])->save();
            $user->is_active = $owner->is_active;

            return $subscription->refresh();
        });
    }

    protected function userIsOrganization(User $user): bool
    {
        return DB::table('roles')->where('id', $user->role_id)->value('name') === 'organization';
    }
}
