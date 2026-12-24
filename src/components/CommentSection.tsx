import { useState } from 'react';
import { ChevronDown, ChevronUp, ThumbsUp } from 'lucide-react';
import { CommentItem, RegionKey } from '../types/yt';
import { fetchCommentsPage } from '../lib/ytClient';

interface CommentRowProps {
  comment: CommentItem;
  regionKey: RegionKey;
  onOpenChannel: (channelId: string) => void;
  isReply?: boolean;
}

function CommentRow({ comment, regionKey, onOpenChannel, isReply = false }: CommentRowProps) {
  const [avErr, setAvErr] = useState(false);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [replies, setReplies] = useState<CommentItem[]>([]);
  const [replyNext, setReplyNext] = useState('');
  const [loadingReplies, setLoadingReplies] = useState(false);

  const hasReplies = !isReply && Boolean(comment.replyToken || comment.replyCount);

  const handleToggleReplies = async () => {
    if (repliesOpen) {
      setRepliesOpen(false);
      return;
    }
    setRepliesOpen(true);
    if (replies.length > 0 || !comment.replyToken || loadingReplies) return;
    setLoadingReplies(true);
    try {
      const page = await fetchCommentsPage(comment.replyToken, regionKey);
      setReplies(page.items);
      setReplyNext(page.nextToken);
    } catch {
      // keep empty state
    } finally {
      setLoadingReplies(false);
    }
  };

  const handleMoreReplies = async () => {
    if (!replyNext || loadingReplies) return;
    setLoadingReplies(true);
    try {
      const page = await fetchCommentsPage(replyNext, regionKey);
      setReplies((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
      });
      setReplyNext(page.nextToken);
    } finally {
      setLoadingReplies(false);
    }
  };

  return (
    <div className="flex gap-3 py-2.5">
      <button
        type="button"
        onClick={() => comment.authorId && onOpenChannel(comment.authorId)}
        className={`shrink-0 overflow-hidden rounded-full bg-[var(--yt-bg-elevated)] ${
          isReply ? 'h-6 w-6' : 'h-10 w-10'
        } ${comment.authorId ? 'cursor-pointer' : 'cursor-default'}`}
        aria-label={comment.author}
      >
        {comment.authorAvatar && !avErr ? (
          <img
            src={comment.authorAvatar}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setAvErr(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-xs font-semibold text-[var(--yt-text-secondary)]">
            {(comment.author || 'U').replace(/^@/, '').slice(0, 1).toUpperCase()}
          </span>
        )}
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <button
            type="button"
            onClick={() => comment.authorId && onOpenChannel(comment.authorId)}
            className="font-semibold text-[var(--yt-text)] hover:underline cursor-pointer"
          >
            {comment.author}
          </button>
          {comment.published && (
            <span className="text-[12px] text-[var(--yt-text-secondary)]">{comment.published}</span>
          )}
        </div>

        <p className="mt-1 whitespace-pre-wrap break-words text-[14px] leading-[1.45] text-[var(--yt-text)]">
          {comment.text}
        </p>

        {!isReply && (
          <div className="mt-1.5 flex items-center gap-4 text-[12px] text-[var(--yt-text-secondary)]">
            <span className="inline-flex items-center gap-1 tabular-nums">
              <ThumbsUp className="h-3.5 w-3.5" />
              {comment.likes || ''}
            </span>
          </div>
        )}

        {hasReplies && (
          <div className="mt-1">
            <button
              type="button"
              onClick={handleToggleReplies}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-semibold text-[#3ea6ff] transition-colors hover:bg-[#3ea6ff]/15 cursor-pointer"
            >
              {repliesOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              <span>
                {comment.replyCount ? `${comment.replyCount}件の返信` : '返信を表示'}
              </span>
            </button>

            {repliesOpen && (
              <div className="mt-1 space-y-1 pl-1">
                {replies.map((rep) => (
                  <CommentRow
                    key={rep.id}
                    comment={rep}
                    regionKey={regionKey}
                    onOpenChannel={onOpenChannel}
                    isReply
                  />
                ))}
                {loadingReplies && (
                  <p className="py-1 text-xs text-[var(--yt-text-secondary)]">返信を読み込み中...</p>
                )}
                {replyNext && !loadingReplies && (
                  <button
                    type="button"
                    onClick={handleMoreReplies}
                    className="text-xs font-semibold text-[#3ea6ff] hover:underline cursor-pointer"
                  >
                    返信をさらに表示
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface CommentSectionProps {
  comments: CommentItem[];
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  regionKey: RegionKey;
  onLoadMore: () => void;
  onOpenChannel: (channelId: string) => void;
}

export default function CommentSection({
  comments,
  loading,
  hasMore,
  loadingMore,
  regionKey,
  onLoadMore,
  onOpenChannel,
}: CommentSectionProps) {
  return (
    <section className="mt-6">
      <h2 className="mb-3 text-[18px] font-bold text-[var(--yt-text)] tabular-nums">
        コメント {comments.length > 0 ? `(${comments.length}+)` : ''}
      </h2>

      {loading ? (
        <div className="space-y-4 py-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex gap-3 yt-skeleton">
              <div className="h-10 w-10 shrink-0 rounded-full bg-[var(--yt-bg-elevated)]" />
              <div className="flex-1 space-y-2 py-1">
                <div className="h-3 w-32 rounded bg-[var(--yt-bg-elevated)]" />
                <div className="h-3 w-4/5 rounded bg-[var(--yt-bg-elevated)]" />
              </div>
            </div>
          ))}
        </div>
      ) : comments.length === 0 ? (
        <p className="py-4 text-sm text-[var(--yt-text-secondary)]">コメントはありません。</p>
      ) : (
        <div className="space-y-1">
          {comments.map((c) => (
            <CommentRow
              key={c.id}
              comment={c}
              regionKey={regionKey}
              onOpenChannel={onOpenChannel}
            />
          ))}
          {hasMore && (
            <div className="pt-3">
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                className="rounded-full bg-[var(--yt-chip-bg)] px-5 py-2 text-xs font-semibold text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] disabled:opacity-50 cursor-pointer"
              >
                {loadingMore ? '読み込み中...' : 'コメントをさらに表示'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
