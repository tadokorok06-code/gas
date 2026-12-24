import { useEffect, useState } from 'react';
import { Globe, Share2, ThumbsUp } from 'lucide-react';
import { CommentItem, RegionKey, StreamInfo, VideoCard, WatchMeta } from '../types/yt';
import {
  fetchCommentsPage,
  fetchRelatedMore,
  fetchStreamInfo,
  fetchWatchMeta,
} from '../lib/ytClient';
import {
  getSubscribedChannels,
  isVideoLiked,
  pushHistory,
  toggleLikedVideo,
  toggleSubscribe,
} from '../lib/storage';
import EvolvedVideoPlayer from './EvolvedVideoPlayer';
import CommentSection from './CommentSection';
import VideoCardItem from './VideoCardItem';

interface WatchViewProps {
  videoId: string;
  regionKey: RegionKey;
  onOpenVideo: (videoId: string) => void;
  onOpenChannel: (channelId: string) => void;
  onOpenInSee: (url: string) => void;
  onToast: (msg: string) => void;
}

export default function WatchView({
  videoId,
  regionKey,
  onOpenVideo,
  onOpenChannel,
  onOpenInSee,
  onToast,
}: WatchViewProps) {
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [streamLoading, setStreamLoading] = useState(true);
  const [meta, setMeta] = useState<WatchMeta | null>(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsNext, setCommentsNext] = useState('');
  const [commentsMoreLoading, setCommentsMoreLoading] = useState(false);
  const [related, setRelated] = useState<VideoCard[]>([]);
  const [relatedNext, setRelatedNext] = useState('');
  const [relatedMoreLoading, setRelatedMoreLoading] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [liked, setLiked] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [avErr, setAvErr] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setStreamInfo(null);
    setStreamLoading(true);
    setMeta(null);
    setComments([]);
    setCommentsLoading(true);
    setCommentsNext('');
    setRelated([]);
    setRelatedNext('');
    setDescExpanded(false);
    setAvErr(false);
    setLiked(isVideoLiked(videoId));

    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    // Launch stream resolution and watch metadata in parallel for blazing speed
    fetchStreamInfo(videoId, regionKey, reloadNonce > 0, controller.signal)
      .then((info) => {
        if (!active) return;
        setStreamInfo(info);
        setStreamLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setStreamLoading(false);
      });

    fetchWatchMeta(videoId, regionKey, controller.signal)
      .then(async (m) => {
        if (!active) return;
        setMeta(m);
        setRelated(m.related.filter((v) => v.videoId !== videoId));
        setRelatedNext(m.relatedToken);
        if (m.authorChannelId) {
          setSubscribed(getSubscribedChannels().includes(m.authorChannelId));
        }

        // Save history
        pushHistory({
          videoId,
          title: m.title || videoId,
          channelName: m.author || 'YouTube',
          channelId: m.authorChannelId || '',
          thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
          duration: '',
        });

        // Fetch comments
        if (m.commentToken) {
          try {
            const cPage = await fetchCommentsPage(m.commentToken, regionKey);
            if (!active) return;
            setComments(cPage.items);
            setCommentsNext(cPage.nextToken);
          } catch {
            // ignore
          }
        }
        if (active) setCommentsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setCommentsLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [videoId, regionKey, reloadNonce]);

  const title = meta?.title || streamInfo?.videoDetails?.title || '読み込み中...';
  const author = meta?.author || streamInfo?.videoDetails?.author || 'YouTube';
  const authorChannelId = meta?.authorChannelId || streamInfo?.videoDetails?.channelId || '';
  const views = meta?.views ||
    (streamInfo?.videoDetails?.viewCount
      ? `${Number(streamInfo.videoDetails.viewCount).toLocaleString('ja-JP')} 回視聴`
      : '');
  const description = meta?.description || streamInfo?.videoDetails?.shortDescription || '';

  const handleLoadMoreComments = async () => {
    if (!commentsNext || commentsMoreLoading) return;
    setCommentsMoreLoading(true);
    try {
      const page = await fetchCommentsPage(commentsNext, regionKey);
      setComments((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
      });
      setCommentsNext(page.nextToken);
    } finally {
      setCommentsMoreLoading(false);
    }
  };

  const handleLoadMoreRelated = async () => {
    if (!relatedNext || relatedMoreLoading) return;
    setRelatedMoreLoading(true);
    try {
      const page = await fetchRelatedMore(relatedNext, regionKey);
      setRelated((prev) => {
        const seen = new Set([videoId, ...prev.map((x) => x.videoId)]);
        return [...prev, ...page.videos.filter((x) => !seen.has(x.videoId))];
      });
      setRelatedNext(page.nextToken);
    } finally {
      setRelatedMoreLoading(false);
    }
  };

  const handleShare = async () => {
    const shareUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      onToast('動画URLをコピーしました');
    } catch {
      onToast(shareUrl);
    }
  };

  const handleLike = () => {
    const nextLiked = toggleLikedVideo({
      videoId,
      title,
      channelName: author,
      channelId: authorChannelId,
      channelAvatar: meta?.authorAvatar || '',
      views,
      published: meta?.dateText || '',
      duration: '',
      isLive: false,
      thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
    });
    setLiked(nextLiked);
    onToast(nextLiked ? '高く評価した動画に追加しました' : '高評価を解除しました');
  };

  const handleSubscribe = () => {
    if (!authorChannelId) return;
    const nextSub = toggleSubscribe(authorChannelId);
    setSubscribed(nextSub);
    onToast(nextSub ? 'チャンネル登録しました' : '登録を解除しました');
  };

  return (
    <div className="mx-auto grid max-w-[1720px] grid-cols-1 gap-6 px-3 pb-16 pt-3 sm:px-6 lg:grid-cols-[minmax(0,1fr)_402px]">
      {/* Primary Column */}
      <div className="min-w-0">
        <EvolvedVideoPlayer
          key={videoId}
          videoId={videoId}
          title={title}
          streamInfo={streamInfo}
          loading={streamLoading}
          onReload={() => setReloadNonce((n) => n + 1)}
        />

        <h1 className="mt-4 text-[19px] font-bold leading-[1.35] text-[var(--yt-text)] sm:text-[21px]">
          {title}
        </h1>

        {/* Authentic YouTube Channel & Actions Row */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => authorChannelId && onOpenChannel(authorChannelId)}
              className="h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[var(--yt-bg-elevated)] cursor-pointer"
            >
              {meta?.authorAvatar && !avErr ? (
                <img
                  src={meta.authorAvatar}
                  alt={author}
                  referrerPolicy="no-referrer"
                  onError={() => setAvErr(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-sm font-bold text-[var(--yt-text-secondary)]">
                  {author.slice(0, 1).toUpperCase()}
                </span>
              )}
            </button>

            <div className="min-w-0">
              <button
                type="button"
                onClick={() => authorChannelId && onOpenChannel(authorChannelId)}
                className="block max-w-[200px] truncate text-[15px] font-bold text-[var(--yt-text)] hover:underline cursor-pointer"
              >
                {author}
              </button>
              {meta?.subscriberCount && (
                <div className="text-[12px] text-[var(--yt-text-secondary)]">{meta.subscriberCount}</div>
              )}
            </div>

            {authorChannelId && (
              <button
                type="button"
                onClick={handleSubscribe}
                className={`ml-2 h-9 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold transition-colors cursor-pointer ${
                  subscribed
                    ? 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                    : 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)] hover:opacity-90'
                }`}
              >
                {subscribed ? '登録済み' : 'チャンネル登録'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLike}
              className={`inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold transition-colors cursor-pointer ${
                liked
                  ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                  : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
              }`}
            >
              <ThumbsUp className="h-4 w-4" />
              <span className="tabular-nums">{meta?.likeCount || (liked ? '評価済み' : '高評価')}</span>
            </button>

            <button
              type="button"
              onClick={handleShare}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--yt-chip-bg)] px-4 text-[13px] font-semibold text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] cursor-pointer"
            >
              <Share2 className="h-4 w-4" />
              <span>共有</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenInSee(`https://www.youtube.com/watch?v=${videoId}`)}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--yt-chip-bg)] px-4 text-[13px] font-semibold text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] cursor-pointer"
            >
              <Globe className="h-4 w-4" />
              <span className="font-see-sm text-[13px]">see</span>
              <span>で開く</span>
            </button>
          </div>
        </div>

        {/* Authentic Rounded Expandable Description Box */}
        <div
          onClick={() => !descExpanded && setDescExpanded(true)}
          className={`mt-4 rounded-xl bg-[var(--yt-bg-elevated)] p-3.5 text-[14px] text-[var(--yt-text)] transition-colors ${
            !descExpanded ? 'cursor-pointer hover:bg-[var(--yt-bg-hover)]' : ''
          }`}
        >
          <div className="mb-1 flex flex-wrap gap-2 text-[13px] font-semibold tabular-nums">
            {views && <span>{views}</span>}
            {meta?.dateText && <span>{meta.dateText}</span>}
          </div>
          <p
            className={`whitespace-pre-wrap break-words leading-[1.55] text-[var(--yt-text)]/90 ${
              descExpanded ? '' : 'line-clamp-3'
            }`}
          >
            {description || '概要はありません。'}
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setDescExpanded((v) => !v);
            }}
            className="mt-1.5 text-[13px] font-semibold text-[var(--yt-text)] cursor-pointer"
          >
            {descExpanded ? '一部を表示' : '...もっと見る'}
          </button>
        </div>

        <CommentSection
          comments={comments}
          loading={commentsLoading}
          hasMore={Boolean(commentsNext)}
          loadingMore={commentsMoreLoading}
          regionKey={regionKey}
          onLoadMore={handleLoadMoreComments}
          onOpenChannel={onOpenChannel}
        />
      </div>

      {/* Secondary Related Column */}
      <aside className="space-y-3">
        {related.length === 0 && commentsLoading ? (
          <div className="space-y-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="flex gap-2 yt-skeleton">
                <div className="h-[94px] w-[168px] shrink-0 rounded-lg bg-[var(--yt-bg-elevated)]" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-3 w-full rounded bg-[var(--yt-bg-elevated)]" />
                  <div className="h-3 w-3/5 rounded bg-[var(--yt-bg-elevated)]" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            {related.map((v) => (
              <VideoCardItem
                key={v.videoId}
                video={v}
                layout="row"
                regionKey={regionKey}
                onOpenVideo={onOpenVideo}
                onOpenChannel={onOpenChannel}
              />
            ))}
            {relatedNext && (
              <button
                type="button"
                disabled={relatedMoreLoading}
                onClick={handleLoadMoreRelated}
                className="w-full rounded-full border border-[var(--yt-border)] py-2 text-xs font-semibold text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-bg)] disabled:opacity-50 cursor-pointer"
              >
                {relatedMoreLoading ? '読み込み中...' : '関連動画をさらに表示'}
              </button>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
