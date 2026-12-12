<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('support_tickets', function (Blueprint $table) {
            // The original guest migration added the fields but kept the SQLite owner mandatory.
            if (Schema::getConnection()->getDriverName() === 'sqlite') {
                $table->foreignId('user_id')->nullable()->change();
            }
            $table->foreignId('assigned_to')->nullable()->constrained('users')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('support_tickets', fn (Blueprint $table) => $table->dropConstrainedForeignId('assigned_to'));
    }
};
