<?php

namespace App\Services\Member;

use App\Exceptions\ApiException;
use App\Models\Article;
use App\Models\ArticleRead;
use App\Models\Bookmark;
use App\Models\User;

class MemberBookmarkService
{
    public function list(User $user, ?int $before = null): array
    {
        $bookmarks = Bookmark::query()
            ->with('article.organizationProfile')
            ->whereHas('article', fn ($q) => $q->where('status', 'published'))
            ->where('user_id', $user->id)
            ->when($before, fn ($q) => $q->where('id', '<', $before))
            ->orderByDesc('id')
            ->limit(26)->get();

        $page = $bookmarks->take(25);
        $read = ArticleRead::where('user_id', $user->id)->where('counted_for_payout', true)
            ->whereIn('article_id', $page->pluck('article_id'))->pluck('article_id')->flip();

        return [
            'bookmarks' => $page->map(fn (Bookmark $b) => $this->present($b, $read->has($b->article_id)))->values()->all(),
            'next_cursor' => $bookmarks->count() > 25 ? $page->last()->id : null,
        ];
    }

    public function create(User $user, string $articlePublicId): array
    {
        $article = Article::query()
            ->with('organizationProfile')
            ->where('public_id', $articlePublicId)
            ->first();

        if ($article === null) {
            throw new ApiException('Article not found.', 404);
        }

        $bookmark = Bookmark::query()->firstOrCreate([
            'user_id' => $user->id,
            'article_id' => $article->id,
        ]);
        $bookmark->refresh();
        $bookmark->setRelation('article', $article);

        $read = ArticleRead::where('user_id', $user->id)->where('article_id', $article->id)
            ->where('counted_for_payout', true)->exists();

        return ['bookmark' => $this->present($bookmark, $read)];
    }

    public function delete(User $user, string $articlePublicId): array
    {
        $article = Article::query()->where('public_id', $articlePublicId)->first();

        if ($article === null) {
            throw new ApiException('Article not found.', 404);
        }

        $deleted = Bookmark::query()
            ->where('user_id', $user->id)
            ->where('article_id', $article->id)
            ->delete();

        return ['deleted' => $deleted > 0];
    }

    protected function present(Bookmark $b, bool $isRead): array
    {
        $article = $b->article;

        return [
            'id' => $b->id,
            'public_id' => (string) $b->id,
            'article' => $article ? [
                'public_id' => $article->public_id,
                'title' => $article->title,
                'excerpt' => $article->excerpt,
                'category' => $article->category,
                'organization' => [
                    'public_id' => $article->organizationProfile?->public_id,
                    'name' => $article->organizationProfile?->organization_name,
                ],
                'published_at' => $article->published_at?->toIso8601String(),
                'read_time_minutes' => $article->read_time,
                'is_read' => $isRead,
            ] : null,
            'created_at' => $b->created_at?->toIso8601String(),
        ];
    }
}
