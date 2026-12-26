import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  MessageSquare,
  Share2,
  ThumbsUp,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { CommentItem, RegionKey, StreamInfo, VideoCard } from '../types/yt';
import {
  fetchShortsCommentsOnly,
  fetchShortsFeed,
  fetchStreamInfo,
} from '../lib/ytClient';
import { isVideoLiked, toggleLikedVideo } from '../lib/storage';
import EvolvedVideoPlayer from './EvolvedVideoPlayer';

interface ShortsViewProps {
  regionKey: RegionKey;
  onOpenWatch: (videoId: string) => void;
  onOpenChannel: (channelId: string) => void;
  onToast: (msg: string) => void;
}

export default function ShortsView({
  regionKey,
  onOpenWatch,
  onOpenChannel,
  onToast,
}: ShortsViewProps) {
  const [shorts, setShorts] = useState<VideoCard[]>([]);
  const [nextToken, setNextToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [activeIdx, setActiveIdx] = useState(0);
  const [muted, setMuted] = useState(false);

  const [streamMap, setStreamMap] = useState<Record<string, StreamInfo>>({});
  const [streamLoadingId, setStreamLoadingId] = useState<string>('');
  const [streamErrorId, setStreamErrorId] = useState<string>('');

  // Comments-only drawer ("コメンだけ取得")
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsNext, setCommentsNext] = useState('');
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());

  const currentShort = shorts[activeIdx] || null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const wheelLockRef = useRef<boolean>(false);
  const wheelTimerRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchShortsFeed(regionKey)
      .then((res) => {
        if (!active) return;
        setShorts(res.shorts);
        setNextToken(res.nextToken);
        setActiveIdx(0);
        setLoading(false);
        // Kick off immediate parallel stream resolution + manifest warm for the first 3 Shorts
        res.shorts.slice(0, 3).forEach((sh) => {
          fetchStreamInfo(sh.videoId, regionKey)
            .then((info) => {
              if (!active) return;
              setStreamMap((prev) => (prev[sh.videoId] ? prev : { ...prev, [sh.videoId]: info }));
              const warmUrl = info.fastHlsManifestUrl || info.proxiedHlsManifestUrl || '';
              if (warmUrl.startsWith('/')) {
                fetch(warmUrl, { priority: 'low' as RequestPriority }).catch(() => {});
              }
            })
            .catch(() => {});
        });
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [regionKey]);

  // Pre-load current Short stream AND next 2 Shorts streams + warm HLS manifests for instant swipe playback
  useEffect(() => {
    if (!currentShort) return;
    const vid = currentShort.videoId;
    if (!streamMap[vid]) {
      setStreamLoadingId(vid);
      setStreamErrorId((cur) => (cur === vid ? '' : cur));
      fetchStreamInfo(vid, regionKey)
        .then((info) => {
          setStreamMap((prev) => ({ ...prev, [vid]: info }));
          setStreamLoadingId((cur) => (cur === vid ? '' : cur));
        })
        .catch(() => {
          setStreamLoadingId((cur) => (cur === vid ? '' : cur));
          setStreamErrorId(vid);
        });
    }
    // Prefetch next 2 Shorts + warm their fast HLS manifests into RAM/HTTP cache
    [shorts[activeIdx + 1], shorts[activeIdx + 2]].forEach((nextShort) => {
      if (!nextShort) return;
      if (!streamMap[nextShort.videoId]) {
        fetchStreamInfo(nextShort.videoId, regionKey)
          .then((info) => {
            setStreamMap((prev) => (prev[nextShort.videoId] ? prev : { ...prev, [nextShort.videoId]: info }));
            const warmUrl = info.fastHlsManifestUrl || info.proxiedHlsManifestUrl || '';
            if (warmUrl.startsWith('/')) {
              fetch(warmUrl, { priority: 'low' as RequestPriority }).catch(() => {});
            }
          })
          .catch(() => {});
      }
    });
    // Load more shorts when nearing end
    if (activeIdx >= shorts.length - 3 && nextToken) {
      const tok = nextToken;
      setNextToken('');
      fetchShortsFeed(regionKey, { continuation: tok })
        .then((res) => {
          setShorts((prev) => {
            const seen = new Set(prev.map((s) => s.videoId));
            return [...prev, ...res.shorts.filter((s) => !seen.has(s.videoId))];
          });
          setNextToken(res.nextToken);
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, currentShort?.videoId, regionKey]);

  // Dedicated comments-only fetch when active Short changes and drawer is open
  const loadCommentsOnly = useCallback(
    async (videoId: string, continuation = '') => {
      setCommentsLoading(true);
      try {
        const res = await fetchShortsCommentsOnly(videoId, regionKey, continuation);
        setComments((prev) => {
          if (!continuation) return res.items;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
        setCommentsNext(res.nextToken);
      } catch {
        if (!continuation) setComments([]);
      } finally {
        setCommentsLoading(false);
      }
    },
    [regionKey],
  );

  useEffect(() => {
    if (commentsOpen && currentShort) {
      setComments([]);
      setCommentsNext('');
      loadCommentsOnly(currentShort.videoId);
    }
  }, [commentsOpen, currentShort?.videoId, loadCommentsOnly]);

  const goPrev = useCallback(() => {
    setActiveIdx((i) => Math.max(0, i - 1));
  }, []);

  const goNext = useCallback(() => {
    setActiveIdx((i) => Math.min(shorts.length - 1, i + 1));
  }, [shorts.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'm') {
        setMuted((m) => !m);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev]);

  if (loading) {
    return (
      <div className="flex h-[calc(100vh-3.5rem)] items-center justify-center">
        <div className="h-[calc(100vh-6rem)] max-h-[820px] aspect-[9/16] rounded-2xl bg-[var(--yt-bg-elevated)] yt-skeleton" />
      </div>
    );
  }

  if (!currentShort) {
    return (
      <div className="flex h-[calc(100vh-3.5rem)] flex-col items-center justify-center gap-3 text-sm text-[var(--yt-text-secondary)]">
        <p>ショート動画が見つかりませんでした。</p>
      </div>
    );
  }

  const isLiked = likedIds.has(currentShort.videoId) || isVideoLiked(currentShort.videoId);

  const handleWheelNav = (e: React.WheelEvent) => {
    if (commentsOpen) return;
    if (Math.abs(e.deltaY) < 24) return;
    if (wheelLockRef.current) return;
    wheelLockRef.current = true;
    if (e.deltaY > 0) goNext();
    else goPrev();
    if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
    wheelTimerRef.current = window.setTimeout(() => {
      wheelLockRef.current = false;
    }, 420);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (commentsOpen) return;
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (commentsOpen || touchStartYRef.current === null) return;
    const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
    const diff = touchStartYRef.current - endY;
    touchStartYRef.current = null;
    if (Math.abs(diff) < 50) return;
    if (diff > 0) goNext();
    else goPrev();
  };

  return (
    <div
      ref={scrollRef}
      className="relative flex h-[calc(100vh-3.5rem)] w-full items-center justify-center overflow-hidden bg-[var(--yt-bg)] px-2 sm:px-6 select-none"
      onWheel={handleWheelNav}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div className="flex h-[calc(100vh-5rem)] max-h-[840px] w-full max-w-[960px] items-center justify-center gap-4">
        {/* Vertical 9:16 Player Frame */}
        <div className="relative flex h-full items-end gap-3">
          <div className="relative h-full aspect-[9/16] max-w-[calc(100vw-88px)] overflow-hidden rounded-2xl bg-black shadow-2xl">
            <EvolvedVideoPlayer
              key={currentShort.videoId}
              videoId={currentShort.videoId}
              title={currentShort.title}
              streamInfo={streamMap[currentShort.videoId] || null}
              loading={!streamMap[currentShort.videoId] && streamErrorId !== currentShort.videoId}
              onReload={() => {
                const vid = currentShort.videoId;
                setStreamLoadingId(vid);
                setStreamErrorId('');
                fetchStreamInfo(vid, regionKey, true)
                  .then((info) => {
                    setStreamMap((prev) => ({ ...prev, [vid]: info }));
                    setStreamLoadingId((cur) => (cur === vid ? '' : cur));
                  })
                  .catch(() => {
                    setStreamLoadingId((cur) => (cur === vid ? '' : cur));
                    setStreamErrorId(vid);
                  });
              }}
              compact
              loop
              muted={muted}
              className="h-full w-full"
            />

            {streamErrorId === currentShort.videoId && !streamMap[currentShort.videoId] && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/80 px-4 text-center text-white">
                <p className="text-xs text-white/85">ショートの取得に失敗しました。</p>
                <button
                  type="button"
                  onClick={() => {
                    const vid = currentShort.videoId;
                    setStreamLoadingId(vid);
                    setStreamErrorId('');
                    fetchStreamInfo(vid, regionKey, true)
                      .then((info) => {
                        setStreamMap((prev) => ({ ...prev, [vid]: info }));
                        setStreamLoadingId((cur) => (cur === vid ? '' : cur));
                      })
                      .catch(() => {
                        setStreamLoadingId((cur) => (cur === vid ? '' : cur));
                        setStreamErrorId(vid);
                      });
                  }}
                  className="rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-black hover:bg-white/90 cursor-pointer"
                >
                  再取得
                </button>
              </div>
            )}

            {/* Top subtle controls */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent p-3">
              <span className="rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur">
                標準HLS
              </span>

              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'ミュート解除' : 'ミュート'}
                className="pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur hover:bg-black/75 cursor-pointer"
              >
                {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
            </div>

            {/* Bottom info scrim */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-4 pt-16 text-white">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => currentShort.channelId && onOpenChannel(currentShort.channelId)}
                  className="pointer-events-auto hover:underline cursor-pointer"
                >
                  {currentShort.channelName || 'Shorts'}
                </button>
                {currentShort.views && (
                  <span className="font-normal text-white/75 tabular-nums">{currentShort.views}</span>
                )}
              </div>
              <p className="mt-1 line-clamp-2 text-[14px] font-semibold leading-snug">
                {currentShort.title}
              </p>
            </div>
          </div>

          {/* Right Vertical Action Rail (Authentic YouTube Shorts) */}
          <div className="flex flex-col items-center gap-4 pb-2">
            <button
              type="button"
              onClick={() => {
                const likedNow = toggleLikedVideo(currentShort);
                setLikedIds((prev) => {
                  const next = new Set(prev);
                  if (likedNow) next.add(currentShort.videoId);
                  else next.delete(currentShort.videoId);
                  return next;
                });
              }}
              className="flex flex-col items-center gap-1 cursor-pointer"
              aria-label="高評価"
            >
              <span
                className={`flex h-12 w-12 items-center justify-center rounded-full transition-colors ${
                  isLiked
                    ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                    : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                }`}
              >
                <ThumbsUp className="h-5 w-5" />
              </span>
              <span className="text-[11px] font-medium text-[var(--yt-text)]">高評価</span>
            </button>

            <button
              type="button"
              onClick={() => setCommentsOpen((o) => !o)}
              className="flex flex-col items-center gap-1 cursor-pointer"
              aria-label="コメントのみ取得"
            >
              <span
                className={`flex h-12 w-12 items-center justify-center rounded-full transition-colors ${
                  commentsOpen
                    ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                    : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                }`}
              >
                <MessageSquare className="h-5 w-5" />
              </span>
              <span className="text-[11px] font-medium text-[var(--yt-text)]">コメント</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                const url = `https://www.youtube.com/shorts/${currentShort.videoId}`;
                try {
                  await navigator.clipboard.writeText(url);
                  onToast('ショートURLをコピーしました');
                } catch {
                  onToast(url);
                }
              }}
              className="flex flex-col items-center gap-1 cursor-pointer"
              aria-label="共有"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]">
                <Share2 className="h-5 w-5" />
              </span>
              <span className="text-[11px] font-medium text-[var(--yt-text)]">共有</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenWatch(currentShort.videoId)}
              className="flex flex-col items-center gap-1 cursor-pointer"
              aria-label="通常プレイヤーで開く"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]">
                <ExternalLink className="h-5 w-5" />
              </span>
              <span className="text-[11px] font-medium text-[var(--yt-text)]">詳細</span>
            </button>
          </div>
        </div>

        {/* Side Comments-Only Drawer */}
        {commentsOpen && (
          <aside className="fixed inset-x-0 bottom-0 z-40 flex h-[62vh] flex-col overflow-hidden rounded-t-2xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] shadow-2xl md:static md:h-full md:w-[360px] md:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--yt-border)] px-4 py-3">
              <div>
                <h3 className="text-[15px] font-bold text-[var(--yt-text)]">コメント</h3>
                <p className="text-[11px] text-[var(--yt-text-secondary)]">コメントのみ高速取得</p>
              </div>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--yt-text-secondary)] hover:bg-[var(--yt-bg-hover)] hover:text-[var(--yt-text)] cursor-pointer"
                aria-label="閉じる"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="yt-scrollbar flex-1 space-y-3 overflow-y-auto p-4">
              {commentsLoading && comments.length === 0 ? (
                <div className="space-y-3">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="flex gap-2.5 yt-skeleton">
                      <div className="h-8 w-8 shrink-0 rounded-full bg-[var(--yt-bg-hover)]" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3 w-24 rounded bg-[var(--yt-bg-hover)]" />
                        <div className="h-3 w-full rounded bg-[var(--yt-bg-hover)]" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : comments.length === 0 ? (
                <p className="py-8 text-center text-xs text-[var(--yt-text-secondary)]">
                  コメントはありません。
                </p>
              ) : (
                <>
                  {comments.map((c) => (
                    <div key={c.id} className="flex gap-2.5 text-[13px]">
                      <div className="h-8 w-8 shrink-0 overflow-hidden rounded-full bg-[var(--yt-bg-hover)]">
                        {c.authorAvatar ? (
                          <img
                            src={c.authorAvatar}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center text-[11px] font-bold text-[var(--yt-text-secondary)]">
                            {c.author.replace(/^@/, '').slice(0, 1)}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                          <span className="font-semibold text-[var(--yt-text)]">{c.author}</span>
                          {c.published && (
                            <span className="text-[11px] text-[var(--yt-text-secondary)]">{c.published}</span>
                          )}
                        </div>
                        <p className="mt-0.5 whitespace-pre-wrap break-words leading-snug text-[var(--yt-text)]">
                          {c.text}
                        </p>
                      </div>
                    </div>
                  ))}

                  {commentsNext && (
                    <button
                      type="button"
                      disabled={commentsLoading}
                      onClick={() => loadCommentsOnly(currentShort.videoId, commentsNext)}
                      className="w-full rounded-full bg-[var(--yt-chip-bg)] py-2 text-xs font-semibold text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {commentsLoading ? '読み込み中...' : 'さらに表示'}
                    </button>
                  )}
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Floating Up / Down Navigation Buttons (always accessible on desktop & mobile) */}
      <div className="fixed right-2.5 top-1/2 z-30 flex -translate-y-1/2 flex-col gap-2.5 sm:right-5 sm:gap-3">
        <button
          type="button"
          onClick={goPrev}
          disabled={activeIdx === 0}
          aria-label="前のショート"
          title="前のショート (↑)"
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--yt-border)] bg-[var(--yt-chip-bg)]/90 text-[var(--yt-text)] shadow-lg backdrop-blur transition-all hover:scale-105 hover:bg-[var(--yt-chip-hover)] disabled:opacity-25 sm:h-12 sm:w-12 cursor-pointer"
        >
          <ChevronUp className="h-5 w-5 sm:h-6 sm:w-6" />
        </button>
        <button
          type="button"
          onClick={goNext}
          disabled={activeIdx >= shorts.length - 1}
          aria-label="次のショート"
          title="次のショート (↓)"
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--yt-border)] bg-[var(--yt-chip-bg)]/90 text-[var(--yt-text)] shadow-lg backdrop-blur transition-all hover:scale-105 hover:bg-[var(--yt-chip-hover)] disabled:opacity-25 sm:h-12 sm:w-12 cursor-pointer"
        >
          <ChevronDown className="h-5 w-5 sm:h-6 sm:w-6" />
        </button>
      </div>
    </div>
  );
}
