<?php

namespace App\Services\Member;

use App\Exceptions\ApiException;
use App\Models\ArticleRead;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class MemberAccountService
{
    public function download(User $user): array
    {
        return [
            'user' => [
                'public_id' => $user->public_id,
                'full_name' => $user->full_name,
                'username' => $user->username,
                'email' => $user->email,
                'phone' => $user->phone,
                'country' => $user->country,
                'created_at' => $user->created_at?->toIso8601String(),
            ],
            'reads' => ArticleRead::query()
                ->with('article:id,public_id,title,category')
                ->where('user_id', $user->id)
                ->orderByDesc('created_at')
                ->get()
                ->map(fn (ArticleRead $r): array => [
                    'article' => $r->article ? [
                        'public_id' => $r->article->public_id,
                        'title' => $r->article->title,
                        'category' => $r->article->category,
                    ] : null,
                    'read_percent' => (int) $r->read_percent,
                    'reading_seconds' => (int) $r->reading_seconds,
                    'points_earned' => (int) $r->points_earned,
                    'read_at' => $r->created_at?->toIso8601String(),
                ])
                ->all(),
            'generated_at' => now()->toIso8601String(),
        ];
    }

    public function delete(User $user, ?string $password): array
    {
        if ($password === null || $password === '') {
            throw new ApiException('Please enter your current password to confirm.', 422);
        }

        if (! Hash::check($password, (string) $user->password)) {
            throw new ApiException('Password does not match.', 422);
        }

        if ($user->organizationProfile()->exists() || $user->role?->name === 'admin') {
            throw new ApiException('Contact support to transfer responsibility for this account.', 409);
        }

        return DB::transaction(function () use ($user) {
            $owner = User::query()->lockForUpdate()->findOrFail($user->id);
            foreach ($owner->subscriptions()->where('status', '!=', 'canceled')->get() as $subscription) {
                app(MemberSubscriptionService::class)->endNow($subscription);
            }
            $owner->tokens()->delete();
            $owner->bookmarks()->delete();
            $owner->preference()->delete();
            $owner->notifications()->delete();
            $owner->articleReads()->update(['ip_address' => null, 'user_agent' => null, 'country' => null, 'session_id' => null]);
            DB::table('sessions')->where('user_id', $owner->id)->delete();
            DB::table('password_reset_tokens')->where('email', $owner->email)->delete();
            $owner->forceFill([
                'is_active' => false, 'deleted_at' => now(), 'email_verified_at' => null,
                'email' => $owner->public_id.'@closed.invalid', 'username' => 'closed_'.$owner->public_id,
                'full_name' => 'Closed account', 'city' => null, 'gender' => null, 'country' => null, 'phone' => null,
                'password' => Str::random(64), 'remember_token' => null,
                'otp_code' => null, 'phone_mfa_code' => null, 'password_reset_otp_code' => null, 'last_login_ip' => null,
            ])->save();

            cache()->forget('checkout:proof:'.$owner->public_id);
            cache()->forget('narlit:stripe-customer:'.$owner->id);

            return ['deleted' => true, 'closed_at' => now()->toIso8601String()];
        });
    }

    public function update(User $user, array $data): array
    {
        foreach (['full_name', 'phone', 'country'] as $field) {
            if (array_key_exists($field, $data) && $data[$field] !== null) {
                $user->{$field} = $data[$field];
            }
        }

        $user->save();

        return [
            'user' => [
                'public_id' => $user->public_id,
                'full_name' => $user->full_name,
                'username' => $user->username,
                'email' => $user->email,
                'phone' => $user->phone,
                'country' => $user->country,
            ],
        ];
    }
}
