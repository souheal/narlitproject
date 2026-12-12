<?php

namespace App\Http\Controllers\Api\Billing;

use App\Exceptions\ApiException;
use App\Http\Controllers\Controller;
use App\Http\Requests\Billing\CreateCheckoutSessionRequest;
use App\Models\User;
use App\Services\Billing\StripeCheckoutService;
use App\Support\ApiResponse;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;

class StripeCheckoutController extends Controller
{
    use ApiResponse;

    public function __construct(
        protected StripeCheckoutService $stripeCheckoutService,
    ) {}

    public function status(Request $request): JsonResponse
    {
        $input = $request->validate(['session_id' => ['required', 'string', 'max:255', 'regex:/^cs_[A-Za-z0-9_]+$/']]);

        return $this->success('Checkout status', [
            'status' => $this->stripeCheckoutService->status($input['session_id']),
        ])->header('Cache-Control', 'no-store');
    }

    public function store(CreateCheckoutSessionRequest $request): JsonResponse
    {
        $user = User::query()->where('email', $request->validated('email'))->first();

        $proof = $user ? cache()->get('checkout:proof:'.$user->public_id) : null;
        $verified = $proof && hash_equals($proof, hash('sha256', (string) $request->validated('checkout_token')));
        if (! $user || $user->deleted_at || (! $verified && ! Hash::check(
            (string) $request->validated('password'), $user->password
        ))) {
            throw new ApiException('Please resume checkout with your email and password.', 403);
        }

        $checkout = cache()->lock('checkout:lock:'.$user->id, 30)->block(5, function () use ($user, $request) {
            return $this->stripeCheckoutService->createForVerifiedUser(
                $user,
                $request->validated('subscription_plan') ?? 'monthly',
                $request->validated('expected_price'),
            );
        });

        $message = ($checkout['mode'] ?? null) === 'fake'
            ? 'Payment completed. Registration is now complete and the account is active.'
            : 'Checkout session created successfully.';

        return $this->success($message, $checkout);
    }
}
