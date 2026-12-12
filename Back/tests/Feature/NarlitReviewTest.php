<?php

namespace Tests\Feature;

use App\Exceptions\ApiException;
use App\Models\Article;
use App\Models\Bookmark;
use App\Models\OrganizationProfile;
use App\Models\Payment;
use App\Models\Subscription;
use App\Models\User;
use App\Services\Admin\AdminPayoutService;
use App\Services\Admin\PlatformSettingsService;
use App\Services\Billing\StripeCheckoutService;
use App\Services\Billing\StripeWebhookService;
use App\Services\Billing\SubscriptionService;
use App\Services\Impact\UserImpactDashboardService;
use App\Services\Member\MemberAccountService;
use App\Services\Member\MemberBookmarkService;
use App\Services\Member\MemberImpactService;
use App\Services\Member\MemberSubscriptionService;
use App\Services\Organization\OrganizationPayoutService;
use App\Services\PublicApi\PublicArticleService;
use App\Services\PublicApi\PublicSearchService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Stripe\ApiRequestor;
use Stripe\HttpClient\ClientInterface;
use Tests\TestCase;

class NarlitReviewTest extends TestCase
{
    use RefreshDatabase;

    private User $reader;

    private User $admin;

    private OrganizationProfile $org;

    private Subscription $sub;

    private ClientInterface $originalClient;

    private array $responses = [];

    private array $requests = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->originalClient = ApiRequestor::httpClient();
        $http = $this->createStub(ClientInterface::class);
        $http->method('request')->willReturnCallback(function ($method, $url, $headers, $params) {
            $this->requests[] = [$method, parse_url($url, PHP_URL_PATH), $params];
            $response = array_shift($this->responses);
            if (! $response) {
                throw new \LogicException('Unexpected Stripe request');
            }

            return [json_encode($response), isset($response['error']) ? 400 : 200, []];
        });
        ApiRequestor::setHttpClient($http);
        Carbon::setTestNow('2026-11-01 00:00:00 UTC');
        config(['services.stripe.fake_checkout' => true, 'services.stripe.secret' => 'sk_test_fixture',
            'services.stripe.webhook_secret' => 'whsec_fixture', 'queue.default' => 'sync']);
        $this->reader = $this->account('user');
        $this->admin = $this->account('admin');
        $this->org = OrganizationProfile::create([
            'public_id' => Str::uuid(), 'user_id' => $this->account('organization')->id,
            'organization_name' => 'Wetland Trust', 'tax_id' => '000000000', 'certificate_file' => 'sample.pdf',
            'irs_verified' => true, 'verification_status' => 'approved', 'stripe_connect_account_id' => 'acct_test',
            'payouts_enabled' => true, 'charges_enabled' => true,
        ]);
        $this->sub = app(SubscriptionService::class)->syncSubscription($this->reader, [
            'public_id' => (string) Str::uuid(), 'stripe_customer_id' => 'cus_reader',
            'stripe_subscription_id' => 'fake_subscription_1', 'plan' => 'monthly', 'amount' => '7.00',
            'currency' => 'USD', 'status' => 'active', 'started_at' => now(), 'expires_at' => now()->addMonth(),
        ]);
    }

    protected function tearDown(): void
    {
        if (isset($this->originalClient)) {
            ApiRequestor::setHttpClient($this->originalClient);
        }
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function account(string $role): User
    {
        $id = DB::table('roles')->insertGetId(['name' => $role]);

        return User::create(['role_id' => $id, 'public_id' => (string) Str::uuid(), 'full_name' => 'Demo '.$role,
            'username' => $role, 'email' => $role.'@example.org', 'email_verified_at' => now(),
            'password' => 'LocalTest123!', 'is_active' => true, 'first_login_mfa_completed_at' => now()]);
    }

    private function article(int $n = 1): Article
    {
        return Article::create(['public_id' => (string) Str::uuid(), 'organization_profile_id' => $this->org->id,
            'title' => 'Story '.$n, 'slug' => 'story-'.$n, 'content' => 'Subscriber copy', 'excerpt' => 'Excerpt',
            'category' => 'Education', 'status' => 'published', 'published_at' => now()]);
    }

    private function read(Article $article, int $seconds = 40, int $depth = 100): array
    {
        return app(UserImpactDashboardService::class)->recordRead($this->reader, $article, [
            'read_percent' => $depth, 'reading_seconds' => $seconds,
        ])['read'];
    }

    public function test_previews_search_and_two_bookmark_pages(): void
    {
        for ($i = 1; $i <= 27; $i++) {
            $article = $this->article($i);
            Bookmark::create(['article_id' => $article->id, 'user_id' => $this->reader->id]);
        }
        $public = app(PublicArticleService::class);
        $this->assertNull($public->show($article->public_id)['article']['body']);
        $this->assertArrayNotHasKey('body', $public->featured()['articles'][0]);
        $this->assertSame('Subscriber copy', $public->show($article->public_id, $this->reader)['article']['body']);
        $search = app(PublicSearchService::class);
        foreach (['education', 'story'] as $q) {
            $results = $search->search(Request::create('/', 'GET', ['q' => $q]))['results'];
            $this->assertCount(10, $results['articles']);
            $this->assertSame(27, $results['total']);
        }
        $results = $search->search(Request::create('/', 'GET', ['q' => 'wetland']))['results'];
        $this->assertSame('Wetland Trust', $results['organizations'][0]['name']);
        $this->assertSame([], $results['suggestions']);
        $bookmarks = app(MemberBookmarkService::class);
        DB::flushQueryLog();
        DB::enableQueryLog();
        $first = $bookmarks->list($this->reader);
        $this->assertLessThanOrEqual(4, count(DB::getQueryLog()));
        DB::disableQueryLog();
        $this->assertCount(25, $first['bookmarks']);
        $end = $bookmarks->list($this->reader, $first['next_cursor']);
        $this->assertCount(2, $end['bookmarks']);
        $this->assertNull($end['next_cursor']);
    }

    public function test_credit_window_and_midnight_reporting(): void
    {
        if (DB::getDriverName() === 'pgsql') {
            $this->assertSame('UTC', DB::scalar('SHOW TIME ZONE'));
        }
        $a = $this->article();
        $this->assertFalse((bool) $this->read($a, 0)['counted_for_payout']);
        $this->assertFalse((bool) $this->read($a, 40, 79)['counted_for_payout']);
        $this->assertTrue((bool) $this->read($a, 30, 80)['counted_for_payout']);
        $this->assertTrue($this->read($a)['already_credited']);
        $this->assertDatabaseCount('impact_transactions', 1);
        $this->assertEquals(8, DB::table('article_reads')->sum('points_earned'));
        $report = app(MemberImpactService::class)->show($this->reader)['impact'];
        $this->assertSame(['0.00', '0.07'], array_column(array_slice($report['monthly'], -2), 'amount'));
        $this->travel(24)->hours();
        $this->assertTrue((bool) $this->read($a)['counted_for_payout']);
        $this->assertDatabaseCount('impact_transactions', 2);
    }

    public function test_held_balance_is_paid_once_and_refunds_adjust_the_next_pool(): void
    {
        app(PlatformSettingsService::class)->update('impact_split', [
            'nonprofit_percentage' => 40, 'operations_percentage' => 30, 'growth_percentage' => 30,
        ], $this->admin, request());
        $payout = app(AdminPayoutService::class);
        $org = app(OrganizationPayoutService::class);
        $first = $this->payment('a', 7);
        $this->read($this->article());
        Carbon::setTestNow('2026-12-15 12:00:00 UTC');
        $nov = $payout->generate($this->admin, '2026-11', false, request())['batch'];
        $this->assertSame('2.80', $nov->total_pool);
        $this->assertSame('0.00', $nov->total_distributed);
        $this->assertSame('on_hold', $nov->items[0]->transfer_status);
        $payout->execute($this->admin, $nov->public_id, request());
        $this->assertSame('2.80', $org->overview($this->org)['summary']['carried_amount']);
        $this->payment('b', 60);
        $this->read($this->article(2));
        Carbon::setTestNow('2027-01-15 12:00:00 UTC');
        $dec = $payout->generate($this->admin, '2026-12', false, request())['batch'];
        $this->assertSame('26.80', $dec->total_pool);
        $this->assertSame('0.00', $dec->total_distributed);
        $paid = $payout->execute($this->admin, $dec->public_id, request());
        $this->assertSame('26.80', $paid->total_distributed);
        $this->assertSame('26.80', $org->overview($this->org)['summary']['total_paid']);
        $this->assertSame('26.80', $payout->summary()['summary']['paid_last_period']);
        $first->update(['status' => 'refunded', 'net_amount' => 0]);
        $this->payment('c', 10);
        $preview = $payout->generate($this->admin, '2027-01', true, request())['calculation'];
        $this->assertSame('1.20', $preview['pool_amount']);
        $this->assertSame(120, $preview['inputs']['unassigned_cents']);
    }

    private function payment(string $id, int $net): Payment
    {
        return Payment::create(['public_id' => (string) Str::uuid(), 'user_id' => $this->reader->id,
            'subscription_id' => $this->sub->id, 'stripe_payment_intent' => 'pi_'.$id, 'stripe_invoice_id' => 'in_'.$id,
            'amount' => $net + 1, 'net_amount' => $net, 'stripe_fee' => 1, 'currency' => 'USD', 'status' => 'paid', 'paid_at' => now()]);
    }

    private function remote(): array
    {
        return ['id' => 'fake_subscription_1', 'object' => 'subscription', 'customer' => 'cus_reader', 'status' => 'active',
            'currency' => 'usd', 'metadata' => ['user_id' => (string) $this->reader->id], 'cancel_at_period_end' => false,
            'items' => ['data' => [['id' => 'si_1', 'current_period_start' => now()->timestamp,
                'current_period_end' => now()->addMonth()->timestamp,
                'price' => ['id' => 'price_monthly', 'unit_amount' => 700, 'recurring' => ['interval' => 'month']]]]]];
    }

    public function test_provider_confirmation_precedes_member_changes_and_closure(): void
    {
        config(['services.stripe.fake_checkout' => false]);
        $service = app(MemberSubscriptionService::class);
        $error = ['error' => ['type' => 'invalid_request_error', 'message' => 'Unavailable']];
        $this->responses = [$error, array_replace($this->remote(), ['cancel_at_period_end' => true]), $this->remote(), $error];
        try {
            $service->cancel($this->reader);
            $this->fail('Unconfirmed change accepted');
        } catch (ApiException $e) {
            $this->assertSame(502, $e->status());
        }
        $this->assertNull($this->sub->refresh()->canceled_at);
        $canceled = $service->cancel($this->reader)['subscription'];
        $this->assertSame($canceled['current_period_end'], $canceled['cancel_at']);
        $this->assertSame($this->sub->public_id, $canceled['public_id']);
        $this->assertSame('true', $this->requests[1][2]['cancel_at_period_end']);
        $this->assertNull($service->resume($this->reader)['subscription']['cancel_at']);
        $this->assertSame('false', $this->requests[2][2]['cancel_at_period_end']);
        try {
            app(MemberAccountService::class)->delete($this->reader, 'LocalTest123!');
            $this->fail('Failed cancellation must keep account open');
        } catch (ApiException $e) {
            $this->assertSame(502, $e->status());
        }
        $this->assertTrue($this->reader->refresh()->is_active);
    }

    public function test_subscription_history_and_closure_survive_replay(): void
    {
        $remote = $this->remote();
        $remote['status'] = 'canceled';
        $sync = app(StripeWebhookService::class);
        $old = json_decode(json_encode($remote));
        $sync->syncStripeSubscription($this->reader, $old, 'monthly');
        $new = app(StripeCheckoutService::class)->createForVerifiedUser($this->reader);
        $this->assertTrue($new['is_active']);
        $this->assertDatabaseCount('subscriptions', 2);
        $sync->syncStripeSubscription($this->reader, $old, 'monthly');
        $this->assertTrue($this->reader->refresh()->is_active);
        $this->reader->createToken('reader');
        app(MemberAccountService::class)->delete($this->reader, 'LocalTest123!');
        $this->assertDatabaseCount('personal_access_tokens', 0);
        $this->assertDatabaseMissing('subscriptions', ['status' => 'active']);
        $sync->syncStripeSubscription($this->reader, $old, 'monthly');
        $this->assertFalse($this->reader->refresh()->is_active);
        $this->assertStringEndsWith('@closed.invalid', $this->reader->email);
    }

    private function event(string $id, string $type, array $data): void
    {
        $json = json_encode(['id' => $id, 'type' => $type, 'object' => 'event', 'created' => now()->timestamp, 'data' => ['object' => $data]]);
        $time = time();
        $signature = hash_hmac('sha256', $time.'.'.$json, 'whsec_fixture');
        app(StripeWebhookService::class)->handle($json, "t=$time,v1=$signature");
    }

    public function test_modern_invoice_settlement_and_cumulative_refund(): void
    {
        config(['services.stripe.fake_checkout' => false]);
        $invoice = ['object' => 'invoice', 'id' => 'in_test', 'currency' => 'usd', 'amount_paid' => 700,
            'parent' => ['subscription_details' => ['subscription' => 'fake_subscription_1']],
            'status_transitions' => ['paid_at' => now()->subDay()->timestamp]];
        $this->responses = [$this->remote(), ['object' => 'list', 'data' => [['payment' => ['payment_intent' => 'pi_test']]]],
            ['object' => 'payment_intent', 'id' => 'pi_test', 'latest_charge' => [
                'amount_refunded' => 0, 'balance_transaction' => ['id' => 'txn_test', 'currency' => 'usd', 'amount' => 700, 'fee' => 50],
            ]]];
        $this->event('evt_paid', 'invoice.paid', $invoice);
        $this->event('evt_paid', 'invoice.paid', $invoice);
        $payment = Payment::sole();
        $this->assertSame('6.50', $payment->net_amount);
        $this->assertSame('2026-10-31', $payment->paid_at->toDateString());
        $this->assertSame('/v1/invoice_payments', $this->requests[1][1]);
        $charge = ['object' => 'charge', 'id' => 'ch_1', 'amount' => 700, 'payment_intent' => 'pi_test'];
        $this->event('evt_a', 'charge.refunded', $charge + ['amount_refunded' => 100]);
        $this->assertSame('5.50', $payment->refresh()->net_amount);
        $this->event('evt_b', 'charge.refunded', $charge + ['amount_refunded' => 700]);
        $this->assertSame('refunded', $payment->refresh()->status);
        $this->assertSame('0.00', $payment->net_amount);
    }

    public function test_plan_switch_confirms_the_price_and_the_return_session(): void
    {
        config(['services.stripe.fake_checkout' => false]);
        app(PlatformSettingsService::class)->update('subscription_plans', ['plans' => [[
            'key' => 'annual', 'name' => 'Annual', 'enabled' => true, 'billing_interval' => 'yearly',
            'stripe_price_id' => 'price_annual', 'display_price' => '75.00',
        ]]], $this->admin, request());
        $price = ['id' => 'price_annual', 'object' => 'price', 'currency' => 'usd', 'active' => true, 'unit_amount' => 7500,
            'recurring' => ['interval' => 'year', 'interval_count' => 1]];
        $year = $this->remote();
        $year['items']['data'][0]['price'] = $price;
        $year['items']['data'][0]['current_period_end'] = now()->addYear()->timestamp;
        $session = ['id' => 'cs_fixture', 'object' => 'checkout.session', 'mode' => 'subscription', 'status' => 'complete',
            'payment_status' => 'paid', 'subscription' => $this->sub->stripe_subscription_id,
            'customer' => 'cus_reader', 'client_reference_id' => (string) $this->reader->id];
        $this->responses = [$this->remote(), $price, $year, $session, array_replace($session, ['payment_status' => 'unpaid'])];
        $result = app(MemberSubscriptionService::class)->changePlan($this->reader, 'annual');
        $this->assertSame('annual', $result['subscription']['plan']);
        $this->assertSame('75.00', $result['subscription']['amount']);
        $this->assertSame('yearly', $this->sub->refresh()->plan);
        $this->assertSame('price_annual', $this->requests[2][2]['items'][0]['price']);
        $this->assertSame('error_if_incomplete', $this->requests[2][2]['payment_behavior']);
        $this->assertSame('active', app(StripeCheckoutService::class)->status('cs_fixture'));
        $this->assertSame('pending', app(StripeCheckoutService::class)->status('cs_fixture'));
    }

    public function test_incomplete_event_enters_review_and_legacy_redelivery_clears_it(): void
    {
        $legacy = $this->remote();
        unset($legacy['items']['data'][0]['current_period_start'], $legacy['items']['data'][0]['current_period_end']);
        $legacy['status'] = 'canceled';
        try {
            $this->event('evt_old', 'customer.subscription.deleted', $legacy);
            $this->fail('Missing period must not be converted to an epoch date.');
        } catch (ApiException $error) {
            $this->assertSame(503, $error->status());
        }
        $this->assertDatabaseHas('billing_reviews', ['event_id' => 'evt_old']);
        $this->assertSame('active', $this->sub->refresh()->status);
        $this->event('evt_old', 'customer.subscription.deleted', $legacy + [
            'current_period_start' => now()->timestamp, 'current_period_end' => now()->addMonth()->timestamp,
        ]);
        $this->assertDatabaseCount('billing_reviews', 0);
        $this->assertSame('canceled', $this->sub->refresh()->status);
    }

    public function test_default_yearly_checkout_matches_twelve_months_and_rejects_a_stale_quote(): void
    {
        $this->getJson('/api/v1/subscription/plans')->assertOk()
            ->assertJsonPath('data.plans.0.display_price', '7.00')
            ->assertJsonPath('data.plans.1.key', 'yearly')
            ->assertJsonPath('data.plans.1.display_price', '84.00');

        $this->sub->update(['status' => 'canceled']);
        $order = ['email' => $this->reader->email, 'password' => 'LocalTest123!', 'subscription_plan' => 'yearly'];
        $this->postJson('/api/v1/billing/checkout', $order + ['expected_price' => '96.00'])->assertStatus(409);
        $this->postJson('/api/v1/billing/checkout', $order + ['expected_price' => '84.00'])
            ->assertOk()->assertJsonPath('data.plan', 'yearly')->assertJsonPath('data.amount', '84.00');
        $this->assertDatabaseHas('subscriptions', ['plan' => 'yearly', 'status' => 'active', 'amount' => 84]);
    }

    public function test_yearly_checkout_rejects_old_stripe_amount_before_creating_a_session(): void
    {
        $this->sub->update(['status' => 'canceled']);
        config(['services.stripe.fake_checkout' => false]);
        $settings = app(PlatformSettingsService::class);
        $plans = $settings->defaults()['subscription_plans'];
        $plans['plans'][1]['stripe_price_id'] = 'price_yearly';
        $settings->update('subscription_plans', $plans, $this->admin, request());

        $price = ['id' => 'price_yearly', 'object' => 'price', 'currency' => 'usd', 'active' => true,
            'unit_amount' => 8400, 'recurring' => ['interval' => 'year', 'interval_count' => 1]];
        $this->responses = [array_replace($price, ['unit_amount' => 9600]), $price, [
            'id' => 'cs_yearly', 'object' => 'checkout.session', 'expires_at' => time() + 1800,
            'url' => 'https://checkout.stripe.test/yearly',
        ]];

        $order = ['email' => $this->reader->email, 'password' => 'LocalTest123!',
            'subscription_plan' => 'yearly', 'expected_price' => '84.00'];
        $this->postJson('/api/v1/billing/checkout', $order)->assertStatus(409);
        $this->assertCount(1, $this->requests);
        $this->postJson('/api/v1/billing/checkout', $order)->assertOk()->assertJsonPath('data.checkout_session_id', 'cs_yearly');
        $this->assertSame('price_yearly', $this->requests[2][2]['line_items'][0]['price']);
    }

    public function test_checkout_requires_proof_and_rechecks_the_displayed_price(): void
    {
        $this->sub->update(['status' => 'canceled']);
        $checkout = ['email' => $this->reader->email, 'subscription_plan' => 'monthly'];
        $this->postJson('/api/v1/billing/checkout', $checkout)->assertForbidden();
        $this->postJson('/api/v1/billing/checkout', $checkout + ['password' => 'LocalTest123!', 'expected_price' => '1.00'])
            ->assertStatus(409);
        $this->assertDatabaseCount('subscriptions', 1);
    }

    public function test_guest_receipt_appears_in_admin_inbox(): void
    {
        $id = $this->postJson('/api/v1/contact', ['name' => 'Reader', 'email' => 'reader@example.org',
            'subject' => 'Billing', 'message' => 'Please check this payment.'])->assertCreated()->json('data.ticket.public_id');
        Sanctum::actingAs($this->admin);
        $this->getJson('/api/v1/admin/support')->assertOk()->assertJsonPath('data.tickets.data.0.public_id', $id);
        $this->patchJson('/api/v1/admin/support/'.$id, ['action' => 'claim'])->assertOk();
        $this->patchJson('/api/v1/admin/support/'.$id, ['action' => 'resolve'])->assertOk();
        $this->getJson('/api/v1/admin/support')->assertJsonCount(0, 'data.tickets.data');
    }
}
