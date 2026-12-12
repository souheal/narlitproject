<?php

namespace App\Http\Controllers\Api\Admin;

use App\Exceptions\ApiException;
use App\Http\Controllers\Controller;
use App\Models\SupportTicket;
use App\Support\ApiResponse;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class AdminSupportController extends Controller
{
    use ApiResponse;

    public function index(Request $request): JsonResponse
    {
        $tickets = SupportTicket::query()->with('user:id,email')
            ->whereNull('resolved_at')->oldest('id')->paginate(25)
            ->through(fn ($ticket) => [
                'public_id' => $ticket->public_id,
                'message' => $ticket->message,
                'subject' => $ticket->subject,
                'email' => $ticket->guest_email ?? $ticket->user?->email,
                'status' => $ticket->status,
                'mine' => $ticket->assigned_to === $request->user()->id,
                'created_at' => $ticket->created_at,
            ]);

        return $this->success('Open requests', ['tickets' => $tickets])->header('Cache-Control', 'no-store');
    }

    public function update(Request $request, string $publicId): JsonResponse
    {
        $action = $request->validate(['action' => ['required', 'in:claim,release,resolve']])['action'];
        DB::transaction(function () use ($request, $publicId, $action) {
            $ticket = SupportTicket::query()->where('public_id', $publicId)->lockForUpdate()->firstOrFail();
            $admin = $request->user()->id;
            if ($ticket->resolved_at || ($action === 'claim' ? $ticket->assigned_to !== null : $ticket->assigned_to !== $admin)) {
                throw new ApiException('Ticket assignment changed. Refresh the inbox.', 409);
            }
            $ticket->forceFill([
                'assigned_to' => $action === 'release' ? null : $admin,
                'status' => match ($action) {
                    'claim' => 'assigned', 'resolve' => 'resolved', 'release' => 'open',
                },
                'resolved_at' => $action === 'resolve' ? now() : null,
            ])->save();
        });

        return $this->success('Request updated.', []);
    }
}
