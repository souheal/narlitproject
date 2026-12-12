<?php

namespace App\Services\Admin;

use App\Exceptions\ApiException;
use App\Jobs\ExecutePayoutBatchJob;
use App\Models\OrganizationProfile;
use App\Models\PayoutBatch;
use App\Models\PayoutItem;
use App\Models\User;
use Illuminate\Contracts\Pagination\LengthAwarePaginator;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Stripe\StripeClient;

class AdminPayoutService
{
    public function summary(): array
    {
        $currentMonth = now()->startOfMonth();
        $lastMonth = $currentMonth->copy()->subMonthNoOverflow();
        $preview = $this->calculate($currentMonth);
        $currency = (string) config('services.stripe.currency', 'USD');

        $paidLastPeriod = (float) DB::table('payout_items')
            ->join('payout_batches', 'payout_batches.id', '=', 'payout_items.payout_batch_id')
            ->where('payout_items.transfer_status', PayoutItem::COMPLETED)
            ->whereDate('payout_batches.batch_month', $lastMonth)
            ->sum('payout_items.payout_amount');
        $organizationsReady = OrganizationProfile::query()
            ->where('verification_status', 'approved')
            ->whereNotNull('stripe_connect_account_id')
            ->where('payouts_enabled', true)
            ->count();
        $organizationsMissing = OrganizationProfile::query()
            ->where('verification_status', 'approved')
            ->where(function (Builder $query): void {
                $query->whereNull('stripe_connect_account_id')
                    ->orWhere('payouts_enabled', false);
            })
            ->count();
        $summary = [
            'pending_this_period' => $this->money($preview['pool_cents']),
            'paid_last_period' => number_format($paidLastPeriod, 2, '.', ''),
            'next_period_starts' => $currentMonth->toDateString(),
            'next_period_ends' => $currentMonth->copy()->endOfMonth()->toDateString(),
            'currency' => $currency,
            'organizations_ready' => $organizationsReady,
            'organizations_missing_stripe' => $organizationsMissing,
            'current_payout_pool' => $this->money($preview['pool_cents']),
            'pending_payout_amount' => $this->sumItemsByStatuses(['pending']),
            'completed_payout_amount' => $this->sumItemsByStatuses([PayoutItem::COMPLETED]),
            'failed_payout_amount' => $this->sumItemsByStatuses(['failed']),
            'organizations_awaiting_payout' => PayoutItem::query()
                ->where('transfer_status', 'pending')
                ->distinct('organization_profile_id')
                ->count('organization_profile_id'),
            'organizations_missing_stripe_connect_setup' => $organizationsMissing,
            'formula' => $preview['formula'],
        ];

        return ['summary' => $summary];
    }

    public function paginate(Request $request): LengthAwarePaginator
    {
        $query = PayoutBatch::query();

        if ($request->filled('month')) {
            $query->whereDate('batch_month', Carbon::createFromFormat('!Y-m', (string) $request->query('month'))->startOfMonth());
        }

        if ($request->filled('status')) {
            $query->where('status', $request->query('status'));
        }

        if ($request->filled('organization')) {
            $query->whereHas('items.organizationProfile', fn (Builder $organization): Builder => $organization
                ->where('public_id', $request->query('organization')));
        }

        if ($request->filled('transfer_status')) {
            $query->whereHas('items', fn (Builder $item): Builder => $item->where('transfer_status', $request->query('transfer_status')));
        }

        return $query
            ->latest('batch_month')
            ->paginate(min(max((int) $request->query('per_page', 15), 1), 100));
    }

    public function details(string $publicId): PayoutBatch
    {
        $batch = PayoutBatch::query()
            ->with(['items.organizationProfile'])
            ->where('public_id', $publicId)
            ->first();

        if ($batch === null) {
            throw new ApiException('Payout batch was not found.', 404);
        }

        $batch->setAttribute('admin_action_history', DB::table('admin_logs')
            ->join('users as admins', 'admins.id', '=', 'admin_logs.admin_id')
            ->where('admin_logs.entity_type', 'payout_batch')
            ->where('admin_logs.entity_id', $batch->public_id)
            ->latest('admin_logs.created_at')
            ->limit(20)
            ->get(['admin_logs.action', 'admin_logs.metadata', 'admin_logs.created_at', 'admins.full_name as admin_name']));

        return $batch;
    }

    public function generate(User $admin, string $month, bool $preview, Request $request): array
    {
        $batchMonth = Carbon::createFromFormat('!Y-m', $month)->startOfMonth();

        if ($preview) {
            return [
                'preview' => true,
                'calculation' => $this->calculate($batchMonth),
            ];
        }

        return DB::transaction(function () use ($admin, $batchMonth, $request): array {
            if (DB::getDriverName() === 'pgsql') {
                DB::statement('LOCK TABLE payout_batches IN SHARE ROW EXCLUSIVE MODE');
            }
            if (PayoutBatch::query()->whereDate('batch_month', $batchMonth)->lockForUpdate()->exists()) {
                throw new ApiException('A payout batch already exists for this month.', 409);
            }

            if ($batchMonth->gte(now()->startOfMonth())) {
                throw new ApiException('Preview this period until the month has closed.', 422);
            }
            $previous = PayoutBatch::query()->where('status', '!=', 'canceled')->latest('batch_month')->lockForUpdate()->first();
            if ($previous && ($previous->status !== PayoutItem::COMPLETED || $previous->batch_month->gte($batchMonth))) {
                throw new ApiException('Complete the preceding payout batch first. Generate months in order.', 409);
            }
            if (DB::table('billing_reviews')->whereIn('event_type', ['invoice.paid', 'invoice.payment_succeeded', 'charge.refunded'])->exists()) {
                throw new ApiException('Resolve outstanding invoice reviews before generating a batch.', 409);
            }
            $calculation = $this->calculate($batchMonth);
            $batch = PayoutBatch::query()->create([
                'public_id' => (string) Str::uuid(),
                'batch_month' => $batchMonth->toDateString(),
                'total_pool' => $this->money($calculation['pool_cents']),
                'total_distributed' => '0.00',
                'total_organizations' => count($calculation['items']),
                'status' => 'pending',
                'metadata' => [
                    'formula' => $calculation['formula'],
                    'inputs' => $calculation['inputs'],
                    'generated_by' => $admin->public_id,
                    'generated_at' => now()->toIso8601String(),
                ],
            ]);

            foreach ($calculation['items'] as $item) {
                PayoutItem::query()->create([
                    'payout_batch_id' => $batch->id,
                    'organization_profile_id' => $item['organization_profile_id'],
                    'engagement_score' => $item['engagement_score'],
                    'payout_amount' => $item['payout_amount'],
                    'total_reads' => $item['total_reads'],
                    'total_points' => $item['total_points'],
                    'transfer_status' => $item['transfer_status'],
                    'metadata' => [
                        'engagement_share' => $item['engagement_share'],
                        'calculation' => $item,
                    ],
                ]);
            }

            $this->log($admin, 'payout_batch', $batch->public_id, 'payout_batch.generated', $request, [
                'batch_month' => $batchMonth->toDateString(),
                'total_pool' => $batch->total_pool,
            ]);

            return [
                'preview' => false,
                'batch' => $batch->refresh()->load('items.organizationProfile'),
            ];
        }, 3);
    }

    public function execute(User $admin, string $publicId, Request $request): PayoutBatch
    {
        $batch = PayoutBatch::query()->where('public_id', $publicId)->first();

        if ($batch === null) {
            throw new ApiException('Payout batch was not found.', 404);
        }

        if (! in_array($batch->status, ['pending', 'failed'], true)) {
            throw new ApiException('Only pending or failed payout batches can be executed.', 422);
        }

        DB::transaction(function () use ($admin, $batch, $request): void {
            $batch = PayoutBatch::query()->lockForUpdate()->findOrFail($batch->id);
            if (! in_array($batch->status, ['pending', 'failed'], true)) {
                throw new ApiException('This batch is no longer available to execute.', 409);
            }
            if (isset($batch->metadata['inputs']['currency']) && $batch->metadata['inputs']['currency'] !== strtoupper(config('services.stripe.currency', 'USD'))) {
                throw new ApiException('The payout currency changed. Reconcile this batch before processing.', 409);
            }
            if (now()->lt($batch->metadata['inputs']['eligible_on'] ?? $batch->batch_month)) {
                throw new ApiException('The configured payout date has not arrived.', 422);
            }
            $batch->items()->where('transfer_status', 'failed')->update(['transfer_status' => 'pending']);
            $batch->forceFill(['status' => 'processing'])->save();
            $this->log($admin, 'payout_batch', $batch->public_id, 'payout_batch.execution_queued', $request);
        }, 3);

        ExecutePayoutBatchJob::dispatch($batch->id);

        return $batch->refresh()->load('items.organizationProfile');
    }

    public function retryItem(User $admin, int $id, Request $request): PayoutItem
    {
        $item = PayoutItem::query()->with('batch')->find($id);

        if ($item === null) {
            throw new ApiException('Payout item was not found.', 404);
        }

        if ($item->transfer_status !== 'failed') {
            throw new ApiException('Only failed payout items can be retried.', 422);
        }

        DB::transaction(function () use ($admin, $item, $request): void {
            $batch = PayoutBatch::query()->lockForUpdate()->findOrFail($item->payout_batch_id);
            if ($batch->status !== 'failed' || $item->refresh()->transfer_status !== 'failed') {
                throw new ApiException('This item is no longer available to retry.', 409);
            }
            $item->forceFill([
                'transfer_status' => 'pending',
                'metadata' => array_merge($item->metadata ?? [], [
                    'retry_requested_at' => now()->toIso8601String(),
                    'failure_reason' => null,
                ]),
            ])->save();

            $item->batch->forceFill(['status' => 'processing'])->save();
            $this->log($admin, 'payout_item', (string) $item->id, 'payout_item.retry_queued', $request);
        }, 3);

        ExecutePayoutBatchJob::dispatch($item->payout_batch_id);

        return $item->refresh()->load('organizationProfile');
    }

    public function cancel(User $admin, string $publicId, Request $request): PayoutBatch
    {
        $batch = PayoutBatch::query()->with('items')->where('public_id', $publicId)->first();

        if ($batch === null) {
            throw new ApiException('Payout batch was not found.', 404);
        }

        if (! in_array($batch->status, ['pending', 'failed'], true)) {
            throw new ApiException('Only unprocessed payout batches can be canceled.', 422);
        }

        if ($batch->items->contains(fn (PayoutItem $item): bool => $item->transfer_status === PayoutItem::COMPLETED || $item->stripe_transfer_id !== null)) {
            throw new ApiException('This payout batch has transfer records and cannot be canceled.', 422);
        }

        return DB::transaction(function () use ($admin, $batch, $request): PayoutBatch {
            $batch = PayoutBatch::query()->lockForUpdate()->findOrFail($batch->id);
            if (! in_array($batch->status, ['pending', 'failed'], true)
                || $batch->items()->whereNotNull('stripe_transfer_id')->exists()) {
                throw new ApiException('This batch can no longer be canceled.', 409);
            }
            $batch->items()->update([
                'transfer_status' => 'canceled',
                'updated_at' => now(),
            ]);
            $batch->forceFill([
                'status' => 'canceled',
                'processed_at' => now(),
                'metadata' => array_merge($batch->metadata ?? [], [
                    'canceled_by' => $admin->public_id,
                    'canceled_at' => now()->toIso8601String(),
                ]),
            ])->save();

            $this->log($admin, 'payout_batch', $batch->public_id, 'payout_batch.canceled', $request);

            return $batch->refresh()->load('items.organizationProfile');
        }, 3);
    }

    public function processBatch(int $batchId): void
    {
        $batch = PayoutBatch::query()->with('items.organizationProfile')->find($batchId);

        if ($batch === null || $batch->status !== 'processing') {
            return;
        }

        foreach ($batch->items as $item) {
            if ($item->transfer_status === 'pending') {
                $this->processItem($item);
            }
        }

        $batch->refresh()->load('items');
        $failed = $batch->items->where('transfer_status', 'failed')->count();
        $pending = $batch->items->where('transfer_status', 'pending')->count();
        $completed = $batch->items->where('transfer_status', PayoutItem::COMPLETED)->count();

        $batch->forceFill([
            'status' => $failed > 0 ? 'failed' : ($pending > 0 ? 'processing' : PayoutItem::COMPLETED),
            'processed_at' => $pending === 0 ? now() : null,
            'total_distributed' => $this->money($batch->items->where('transfer_status', PayoutItem::COMPLETED)->sum(fn (PayoutItem $item): int => $this->decimalToCents((string) $item->payout_amount))),
            'metadata' => array_merge($batch->metadata ?? [], [
                'execution_summary' => [
                    'completed' => $completed,
                    'failed' => $failed,
                    'pending' => $pending,
                    'executed_at' => now()->toIso8601String(),
                ],
            ]),
        ])->save();
    }

    protected function processItem(PayoutItem $item): void
    {
        $item = PayoutItem::query()->with('organizationProfile')->whereKey($item->id)->lockForUpdate()->first();

        if ($item === null || $item->transfer_status !== 'pending') {
            return;
        }

        if ($item->stripe_transfer_id !== null) {
            $item->forceFill(['transfer_status' => PayoutItem::COMPLETED, 'transferred_at' => $item->transferred_at ?? now()])->save();

            return;
        }

        $organization = $item->organizationProfile;

        if ($organization?->verification_status !== 'approved' || $organization?->stripe_connect_account_id === null || ! $organization->payouts_enabled) {
            $this->failItem($item, 'Organization is missing Stripe Connect payout setup.');

            return;
        }

        if (! (bool) config('services.stripe.fake_checkout', false) && ! (bool) config('services.stripe.transfers_enabled', false)) {
            $this->failItem($item, 'Stripe transfers are disabled for this environment.');

            return;
        }

        try {
            $transfer = (bool) config('services.stripe.fake_checkout', false)
                ? (object) ['id' => 'fake_transfer_'.$item->id, 'status' => 'paid']
                : $this->client()->transfers->create([
                    'amount' => $this->decimalToCents((string) $item->payout_amount),
                    'currency' => strtolower((string) config('services.stripe.currency', 'USD')),
                    'destination' => $organization->stripe_connect_account_id,
                    'metadata' => [
                        'payout_item_id' => (string) $item->id,
                        'payout_batch_id' => (string) $item->payout_batch_id,
                    ],
                ], [
                    'idempotency_key' => "payout-item-{$item->id}",
                ]);

            $item->forceFill([
                'stripe_transfer_id' => (string) $transfer->id,
                'transfer_status' => PayoutItem::COMPLETED,
                'transferred_at' => now(),
                'metadata' => array_merge($item->metadata ?? [], [
                    'stripe_transfer_status' => (string) ($transfer->status ?? 'paid'),
                    'failure_reason' => null,
                ]),
            ])->save();
        } catch (\Throwable $exception) {
            $this->failItem($item, $exception->getMessage());
        }
    }

    protected function failItem(PayoutItem $item, string $reason): void
    {
        $item->forceFill([
            'transfer_status' => 'failed',
            'metadata' => array_merge($item->metadata ?? [], [
                'failure_reason' => $reason,
                'failed_at' => now()->toIso8601String(),
            ]),
        ])->save();
    }

    protected function calculate(Carbon $batchMonth): array
    {
        $start = $batchMonth->copy()->startOfMonth();
        $end = $start->copy()->addMonth();
        $settings = app(PlatformSettingsService::class);
        $split = $settings->group('impact_split');
        $rules = $settings->group('payout');
        $minimum = $this->decimalToCents((string) $rules['minimum_payout_amount']);
        $eligible = $end->copy()->day(min($end->daysInMonth, (int) $rules['payout_day_of_month']));
        $nonprofitShare = (int) $split['nonprofit_percentage'];
        $previous = PayoutBatch::query()->whereDate('batch_month', '<', $start)->where('status', '!=', 'canceled')
            ->latest('batch_month')->first();
        $held = $previous ? $previous->items()->with('organizationProfile')->where('transfer_status', 'on_hold')
            ->get()->keyBy('organization_profile_id') : collect();
        $monthExpression = match (DB::getDriverName()) {
            'pgsql' => "to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM')",
            'sqlite' => "strftime('%Y-%m', paid_at)",
            default => "DATE_FORMAT(paid_at, '%Y-%m')",
        };
        $totals = DB::table('payments')->where('status', 'paid')
            ->where('paid_at', '<', $end)->where('currency', strtoupper(config('services.stripe.currency', 'USD')))
            ->selectRaw("{$monthExpression} as period, SUM(net_amount) as net")
            ->groupByRaw($monthExpression)->pluck('net', 'period');
        $netRevenueCents = $this->decimalToCents((string) $totals->get($start->format('Y-m'), 0));

        // Reconcile late payments and refunds using each closed month's original split.
        $adjustment = 0;
        foreach (PayoutBatch::query()->whereDate('batch_month', '<', $start)->where('status', PayoutItem::COMPLETED)->get() as $prior) {
            $inputs = $prior->metadata['inputs'] ?? [];
            if (! isset($inputs['base_pool_cents'])) {
                continue;
            }
            $net = $this->decimalToCents((string) $totals->get($prior->batch_month->format('Y-m'), 0));
            $adjustment += intdiv($net * $inputs['nonprofit_share_percent'], 100) - $inputs['base_pool_cents']
                - $inputs['applied_adjustment_cents'];
        }
        $base = intdiv($netRevenueCents * $nonprofitShare, 100);
        $unassigned = (int) ($previous?->metadata['inputs']['unassigned_cents'] ?? 0);
        $applied = max(-($base + $unassigned), $adjustment);
        $poolCents = $base + $unassigned + $applied;

        $rows = DB::table('article_reads')
            ->join('articles', 'articles.id', '=', 'article_reads.article_id')
            ->join('organization_profiles', 'organization_profiles.id', '=', 'articles.organization_profile_id')
            ->where('article_reads.counted_for_payout', true)
            ->where('article_reads.created_at', '>=', $start)->where('article_reads.created_at', '<', $end)
            ->where('organization_profiles.verification_status', 'approved')
            ->orderByDesc('total_points')->orderBy('organization_profiles.id')
            ->groupBy('organization_profiles.id', 'organization_profiles.public_id', 'organization_profiles.organization_name')
            ->selectRaw('organization_profiles.id as organization_profile_id, organization_profiles.public_id, organization_profiles.organization_name, COUNT(article_reads.id) as total_reads, SUM(article_reads.points_earned) as total_points')
            ->get();

        $scores = $rows->map(function (object $row): array {
            $points = (int) ($row->total_points ?? 0);
            $reads = (int) ($row->total_reads ?? 0);

            return [
                'organization_profile_id' => (int) $row->organization_profile_id,
                'organization_public_id' => $row->public_id,
                'organization_name' => $row->organization_name,
                'total_reads' => $reads,
                'total_points' => $points,
                'score_cents' => max($points, $reads),
            ];
        });

        foreach ($held as $id => $prior) {
            if (! $scores->contains('organization_profile_id', $id)) {
                $scores->push([
                    'organization_profile_id' => $id,
                    'organization_public_id' => $prior->organizationProfile->public_id,
                    'organization_name' => $prior->organizationProfile->organization_name,
                    'total_reads' => 0, 'total_points' => 0, 'score_cents' => 0,
                ]);
            }
        }
        $totalScore = max(0, (int) $scores->sum('score_cents'));
        $allocated = 0;
        $items = [];

        foreach ($scores as $row) {
            $amountCents = $totalScore > 0 ? intdiv($poolCents * $row['score_cents'], $totalScore) : 0;
            $allocated += $amountCents;
            $items[] = array_merge($row, [
                'engagement_score' => number_format($row['score_cents'], 4, '.', ''),
                'engagement_share' => $totalScore > 0 ? round($row['score_cents'] / $totalScore, 6) : 0,
                'payout_amount' => $this->money($amountCents),
                'payout_cents' => $amountCents,
            ]);
        }

        if ($totalScore > 0 && $poolCents > $allocated) {
            $items[0]['payout_cents'] += $poolCents - $allocated;
            $items[0]['payout_amount'] = $this->money($items[0]['payout_cents']);
            $allocated = $poolCents;
        }

        $heldTotal = 0;
        $carry = 0;
        foreach ($items as &$item) {
            $prior = $held->get($item['organization_profile_id']);
            $broughtForward = $this->decimalToCents((string) ($prior?->payout_amount ?? 0));
            $carry += $broughtForward;
            $item['carried_in'] = $this->money($broughtForward);
            $item['payout_cents'] += $broughtForward;
            $item['payout_amount'] = $this->money($item['payout_cents']);
            $item['transfer_status'] = $item['payout_cents'] >= max(1, $minimum) ? 'pending' : 'on_hold';
            if ($item['transfer_status'] === 'on_hold') {
                $heldTotal += $item['payout_cents'];
            }
        }
        unset($item);

        return [
            'batch_month' => $start->toDateString(),
            'pool_cents' => $poolCents + $carry,
            'pool_amount' => $this->money($poolCents + $carry),
            'allocated_amount' => $this->money($allocated + $carry),
            'held_amount' => $this->money($heldTotal),
            'payable_amount' => $this->money($allocated + $carry - $heldTotal),
            'distributed_cents' => 0,
            'distributed_amount' => '0.00',
            'items' => $items,
            'inputs' => [
                'policy_version' => 1,
                'currency' => strtoupper(config('services.stripe.currency', 'USD')),
                'payable_amount' => $this->money($allocated + $carry - $heldTotal),
                'held_amount' => $this->money($heldTotal),
                'impact_split' => $split,
                'payout' => $rules,
                'base_pool_cents' => $base,
                'applied_adjustment_cents' => $applied,
                'unassigned_cents' => $poolCents - $allocated,
                'carried_in' => $this->money($carry),
                'eligible_on' => $eligible->toDateString(),
                'net_collected_subscription_revenue' => $this->money($netRevenueCents),
                'nonprofit_share_percent' => $nonprofitShare,
                'valid_counted_reads' => (int) $rows->sum('total_reads'),
                'total_engagement_score' => $totalScore,
            ],
            'formula' => 'Apply the configured share to net receipts, reconcile prior months and add unassigned funds. Weight by qualifying points or reads, whichever is greater. Give rounding cents to the highest ranked organization, then add held balances and apply the payout minimum.',
        ];
    }

    protected function sumItemsByStatuses(array $statuses): string
    {
        return $this->money($this->decimalToCents((string) PayoutItem::query()
            ->whereIn('transfer_status', $statuses)
            ->sum('payout_amount')));
    }

    protected function client(): StripeClient
    {
        $secret = (string) config('services.stripe.secret');

        if ($secret === '' || $secret === 'sk_test_replace_me' || $secret === 'sk_live_replace_me') {
            throw new ApiException('Stripe is not configured.', 500);
        }

        return new StripeClient($secret);
    }

    protected function decimalToCents(string $value): int
    {
        $normalized = trim($value);
        $negative = str_starts_with($normalized, '-');
        $normalized = ltrim($normalized, '-');
        [$dollars, $cents] = array_pad(explode('.', $normalized, 2), 2, '0');
        $cents = str_pad(substr(preg_replace('/\D/', '', $cents), 0, 2), 2, '0');
        $amount = (((int) preg_replace('/\D/', '', $dollars)) * 100) + (int) $cents;

        return $negative ? -$amount : $amount;
    }

    protected function money(int $cents): string
    {
        $negative = $cents < 0;
        $absolute = abs($cents);
        $dollars = intdiv($absolute, 100);
        $minor = $absolute % 100;

        return ($negative ? '-' : '').$dollars.'.'.str_pad((string) $minor, 2, '0', STR_PAD_LEFT);
    }

    protected function log(User $admin, string $entityType, string $entityId, string $action, Request $request, array $metadata = []): void
    {
        DB::table('admin_logs')->insert([
            'admin_id' => $admin->id,
            'action' => $action,
            'entity_type' => $entityType,
            'entity_id' => $entityId,
            'ip_address' => $request->ip(),
            'user_agent' => (string) $request->userAgent(),
            'metadata' => $metadata === [] ? null : json_encode($metadata),
            'created_at' => now(),
        ]);
    }
}
