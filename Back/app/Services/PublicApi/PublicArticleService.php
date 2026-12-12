<?php

namespace App\Services\PublicApi;

use App\Exceptions\ApiException;
use App\Models\Article;
use App\Models\ArticleRead;
use App\Models\Bookmark;
use App\Models\Subscription;
use App\Models\User;
use App\Services\Admin\PlatformSettingsService;
use App\Support\ArticleMedia;

class PublicArticleService
{
    /**
     * Published articles for the landing page, featured ones first.
     * Articles an admin has featured sort above the rest; within each band the
     * most recently published wins.
     */
    public function featured(int $limit = 3): array
    {
        $limit = max(1, min($limit, 12));

        $articles = Article::query()
            ->with('organizationProfile')
            ->where('status', 'published')
            ->orderByRaw('CASE WHEN featured_at IS NULL THEN 1 ELSE 0 END')
            ->orderByDesc('featured_at')
            ->orderByDesc('published_at')
            ->limit($limit)
            ->get()
            ->map(fn (Article $article): array => $this->transform($article))
            ->all();

        return ['articles' => $articles];
    }

    public function show(string $publicId, ?User $user = null): array
    {
        $article = Article::query()
            ->with('organizationProfile')
            ->where('public_id', $publicId)
            ->first();

        if ($article === null) {
            throw new ApiException('The requested article was not found.', 404);
        }

        $ownerUserId = $article->organizationProfile?->user_id;
        $isOwner = $user !== null
            && $ownerUserId !== null
            && (int) $user->id === (int) $ownerUserId;

        if ($article->status !== 'published' && ! $isOwner) {
            throw new ApiException('The requested article was not found.', 404);
        }

        $data = $this->transform($article);
        $data['requires_subscription'] = true;
        $data['has_access'] = $isOwner || $this->hasActiveSubscription($user);
        $data['body'] = $data['has_access'] ? $article->content : null;
        $policy = app(PlatformSettingsService::class)->group('content');
        $data['completion'] = [
            'seconds' => (int) $policy['minimum_reading_seconds'],
            'percent' => (int) $policy['minimum_scroll_percentage'],
            'hours' => (int) $policy['one_counted_read_period_hours'],
        ];
        $data['can_credit'] = $data['has_access'] && ! $isOwner;
        $data['is_read'] = $user !== null && ArticleRead::query()
            ->where('user_id', $user->id)
            ->where('article_id', $article->id)
            ->where('counted_for_payout', true)
            ->where('created_at', '>', now()->subHours($data['completion']['hours']))
            ->exists();
        $data['is_bookmarked'] = $user !== null && Bookmark::query()
            ->where('user_id', $user->id)
            ->where('article_id', $article->id)
            ->exists();
        $data['related'] = $this->relatedArticles($article, $user);

        return ['article' => $data];
    }

    protected function hasActiveSubscription(?User $user): bool
    {
        if ($user === null || ! $user->is_active || $user->deleted_at) {
            return false;
        }

        return Subscription::query()
            ->where('user_id', $user->id)
            ->where('status', 'active')
            ->where(function ($query): void {
                $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })
            ->exists();
    }

    protected function relatedArticles(Article $article, ?User $user): array
    {
        $related = Article::query()
            ->with('organizationProfile')
            ->where('id', '!=', $article->id)
            ->where('status', 'published')
            ->where(function ($query) use ($article): void {
                $query->where('organization_profile_id', $article->organization_profile_id);
                if ($article->category !== null) {
                    $query->orWhere('category', $article->category);
                }
            })
            ->orderByDesc('published_at')
            ->limit(3)
            ->get();

        if ($related->isEmpty()) {
            return [];
        }

        $readIds = $user === null
            ? collect()
            : ArticleRead::query()
                ->where('user_id', $user->id)
                ->whereIn('article_id', $related->pluck('id'))->where('counted_for_payout', true)
                ->pluck('article_id')
                ->all();

        return $related->map(function (Article $item) use ($readIds): array {
            $organization = $item->organizationProfile;

            return [
                'public_id' => $item->public_id,
                'title' => $item->title,
                'excerpt' => $item->excerpt,
                'category' => $item->category,
                'organization' => [
                    'public_id' => $organization?->public_id,
                    'name' => $organization?->organization_name,
                ],
                'read_time_minutes' => $item->read_time,
                'is_read' => in_array($item->id, is_array($readIds) ? $readIds : $readIds->all(), true),
            ];
        })->all();
    }

    protected function transform(Article $article): array
    {
        $organization = $article->organizationProfile;

        return [
            'public_id' => $article->public_id,
            'title' => $article->title,
            'slug' => $article->slug,
            'excerpt' => $article->excerpt,
            'category' => $article->category,
            'organization' => [
                'public_id' => $organization?->public_id,
                'name' => $organization?->organization_name,
                'website' => $organization?->website,
                'verification_status' => $organization?->verification_status,
            ],
            'read_time_minutes' => $article->read_time,
            'published_at' => $article->published_at?->toIso8601String(),
            'total_reads' => (int) $article->total_reads,
            'total_unique_reads' => (int) $article->total_unique_reads,
            'cover_image_url' => ArticleMedia::coverUrl($article),
            'images' => ArticleMedia::galleryUrls($article),
        ];
    }
}
