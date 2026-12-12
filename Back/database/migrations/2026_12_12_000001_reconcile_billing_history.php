<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('subscriptions', function (Blueprint $table) {
            $table->dropUnique(['stripe_customer_id']);
            $table->index('stripe_customer_id');
        });

        Schema::create('billing_reviews', function (Blueprint $table) {
            $table->string('event_id')->primary();
            $table->string('event_type');
            $table->string('object_id')->nullable();
            $table->string('reason');
            $table->timestampTz('last_seen_at');
        });

        DB::table('payout_items')->where('transfer_status', 'succeeded')->update(['transfer_status' => 'completed']);
        DB::table('payout_batches')->whereIn('status', ['pending', 'failed', 'processing', 'canceled'])
            ->orderBy('id')->each(function ($batch) {
                DB::table('payout_batches')->where('id', $batch->id)->update([
                    'total_distributed' => DB::table('payout_items')->where('payout_batch_id', $batch->id)
                        ->where('transfer_status', 'completed')->sum('payout_amount'),
                ]);
            });
    }

    public function down(): void
    {
        // Do not discard repeat customers to satisfy the old constraint.
        if (DB::table('subscriptions')->groupBy('stripe_customer_id')->havingRaw('count(*) > 1')->exists()) {
            throw new RuntimeException('Subscription history requires the non-unique customer index.');
        }
        Schema::table('subscriptions', function (Blueprint $table) {
            $table->unique('stripe_customer_id');
            $table->dropIndex(['stripe_customer_id']);
        });
        Schema::dropIfExists('billing_reviews');
    }
};
