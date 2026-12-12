<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Artisan::command('billing:reviews', function () {
    $this->table(['Event', 'Type', 'Object', 'Reason', 'Last attempt'],
        DB::table('billing_reviews')->orderBy('last_seen_at')
            ->get(['event_id', 'event_type', 'object_id', 'reason', 'last_seen_at'])
            ->map(fn ($review) => (array) $review)->all());
})->purpose('List Stripe events awaiting reconciliation and redelivery');
