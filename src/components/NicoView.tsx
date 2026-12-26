import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ArrowLeft,
  Eye,
  Heart,
  MessageSquare,
  RefreshCw,
  Search,
  Share2,
  Star,
  Tv,
  X,
} from 'lucide-react';
import { NicoComment, NicoStreamInfo, NicoVideo, NicoWatchData } from '../types/yt';

interface NicoViewProps {
  onBackHome?: () => void;
  onToast: (msg: string) => void;
}

const CATEGORIES: { id: string; label: string }[] = [
  { id: 'ranking', label: '総合人気' },
  { id: 'vocaloid', label: 'ボカロ' },
  { id: 'game', label: 'ゲーム' },
  { id: 'anime', label: 'アニメ' },
  { id: 'music', label: '音楽' },
  { id: 'entame', label: 'エンタメ' },
  { id: 'tech', label: '技術' },
];

const SORTS: { id: string; label: string }[] = [
  { id: 'view', label: '再生数順' },
  { id: 'comment', label: 'コメント数順' },
  { id: 'mylist', label: 'マイリスト順' },
  { id: 'new', label: '新着順' },
];

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万`;
  return n.toLocaleString('ja-JP');
}

function extractNicoId(raw: string): string {
  const s = raw.trim();
  if (/^(sm|so|nm|nl)\d{1,12}$/i.test(s)) return s.toLowerCase();
  const m = s.match(/nicovideo\.jp\/watch\/((?:sm|so|nm|nl)?\d{1,12})/i);
  return m ? m[1].toLowerCase() : '';
}

interface ActiveDanmaku {
  key: string;
  comment: NicoComment;
  lane: number;
}

export default function NicoView({ onBackHome, onToast }: NicoViewProps) {
  const [category, setCategory] = useState('ranking');
  const [sort, setSort] = useState('view');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [videos, setVideos] = useState<NicoVideo[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState('');

  // Watch state
  const [watchId, setWatchId] = useState('');
  const [watchData, setWatchData] = useState<NicoWatchData | null>(null);
  const [watchLoading, setWatchLoading] = useState(false);
  const [streamInfo, setStreamInfo] = useState<NicoStreamInfo | null>(null);
  const [streamError, setStreamError] = useState('');
  const [selectedVideoQ, setSelectedVideoQ] = useState('');
  const [comments, setComments] = useState<NicoComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [danmakuOn, setDanmakuOn] = useState(true);
  const [descExpanded, setDescExpanded] = useState(false);
  const [activeDanmaku, setActiveDanmaku] = useState<ActiveDanmaku[]>([]);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const shownCommentIdsRef = useRef<Set<string>>(new Set());
  const lastTimeMsRef = useRef<number>(0);

  // Load feed / search list
  useEffect(() => {
    if (watchId) return;
    const controller = new AbortController();
    let mounted = true;
    setFeedLoading(true);
    setFeedError('');

    const url = activeQuery
      ? `/api/nico/search?q=${encodeURIComponent(activeQuery)}&sort=${encodeURIComponent(sort)}`
      : `/api/nico/feed?category=${encodeURIComponent(category)}&sort=${encodeURIComponent(sort)}`;

    fetch(url, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (!mounted) return;
        setVideos(Array.isArray(data?.videos) ? data.videos : []);
      })
      .catch((err) => {
        if (!mounted || err?.name === 'AbortError') return;
        setFeedError('ニコニコ動画の一覧取得に失敗しました。');
      })
      .finally(() => {
        if (mounted) setFeedLoading(false);
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, [watchId, category, sort, activeQuery]);

  // Load custom Watch overview + Comments in parallel when opening a video
  useEffect(() => {
    if (!watchId) return;
    const controller = new AbortController();
    let mounted = true;

    setWatchData(null);
    setWatchLoading(true);
    setStreamInfo(null);
    setStreamError('');
    setSelectedVideoQ('');
    setComments([]);
    setCommentsLoading(true);
    setDescExpanded(false);
    setActiveDanmaku([]);
    shownCommentIdsRef.current.clear();
    lastTimeMsRef.current = 0;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    fetch(`/api/nico/watch?id=${encodeURIComponent(watchId)}`, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()) as NicoWatchData;
      })
      .then((d) => {
        if (!mounted) return;
        setWatchData(d);
      })
      .catch(() => {
        if (!mounted) return;
        setStreamError('動画情報の取得に失敗しました。');
      })
      .finally(() => {
        if (mounted) setWatchLoading(false);
      });

    fetch(`/api/nico/comments?id=${encodeURIComponent(watchId)}`, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        if (!mounted) return;
        setComments(Array.isArray(d?.comments) ? d.comments : []);
      })
      .catch(() => {
        if (!mounted) return;
        setComments([]);
      })
      .finally(() => {
        if (mounted) setCommentsLoading(false);
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, [watchId]);

  // Acquire custom Domand HLS stream session
  const loadStream = (id: string, qualityId = '') => {
    if (!id) return;
    setStreamError('');
    const qs = new URLSearchParams({ id });
    if (qualityId) qs.set('videoQuality', qualityId);
    fetch(`/api/nico/stream?${qs.toString()}`)
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
        return json as NicoStreamInfo;
      })
      .then((info) => {
        setStreamInfo(info);
        setSelectedVideoQ(info.activeVideoId);
      })
      .catch((err) => {
        setStreamError(err?.message || 'HLSストリームの取得に失敗しました。');
      });
  };

  useEffect(() => {
    if (!watchId) return;
    loadStream(watchId);
  }, [watchId]);

  // Attach hls.js to video element for real Niconico Domand HLS playback
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !streamInfo?.hlsManifestUrl) return;

    const resumeAt = videoEl.currentTime || 0;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        maxBufferLength: 15,
        maxMaxBufferLength: 30,
        fragLoadingMaxRetry: 6,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (resumeAt > 1) {
          try {
            videoEl.currentTime = resumeAt;
          } catch {
            // ignore
          }
        }
        videoEl.play().catch(() => {});
      });

      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
          return;
        }
        setStreamError('HLS再生エラーが発生しました。再取得をお試しください。');
      });

      hls.loadSource(streamInfo.hlsManifestUrl);
      hls.attachMedia(videoEl);
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = streamInfo.hlsManifestUrl;
      videoEl.play().catch(() => {});
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [streamInfo?.hlsManifestUrl]);

  // Live Danmaku comment launcher synced to video.currentTime
  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const nowMs = Math.floor(v.currentTime * 1000);
    setCurrentTimeMs(nowMs);

    if (!danmakuOn || comments.length === 0) return;

    // Reset tracking on seek
    if (nowMs < lastTimeMsRef.current - 1200 || nowMs > lastTimeMsRef.current + 3000) {
      shownCommentIdsRef.current.clear();
      setActiveDanmaku([]);
    }
    const fromMs = lastTimeMsRef.current;
    lastTimeMsRef.current = nowMs;

    const fresh: ActiveDanmaku[] = [];
    for (const c of comments) {
      if (c.vposMs > nowMs) break;
      if (c.vposMs >= fromMs - 150 && !shownCommentIdsRef.current.has(c.id)) {
        shownCommentIdsRef.current.add(c.id);
        fresh.push({
          key: `${c.id}-${nowMs}`,
          comment: c,
          lane: Math.floor(Math.random() * 10),
        });
        if (fresh.length >= 6) break;
      }
    }

    if (fresh.length > 0) {
      setActiveDanmaku((prev) => [...prev.slice(-36), ...fresh]);
      window.setTimeout(() => {
        const dropKeys = new Set(fresh.map((f) => f.key));
        setActiveDanmaku((prev) => prev.filter((item) => !dropKeys.has(item.key)));
      }, 5200);
    }
  };

  const recentComments = useMemo(() => {
    if (comments.length === 0) return [];
    return comments.slice(0, 250);
  }, [comments]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = searchInput.trim();
    const directId = extractNicoId(raw);
    if (directId) {
      setWatchId(directId);
      return;
    }
    setWatchId('');
    setActiveQuery(raw);
  };

  const seekTo = (ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    shownCommentIdsRef.current.clear();
    setActiveDanmaku([]);
    v.play().catch(() => {});
  };

  return (
    <div className="mx-auto max-w-[1640px] px-3 pb-16 pt-3 sm:px-6">
      {/* Top Niconico Header Strip */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--yt-border)] pb-3">
        <div className="flex items-center gap-2.5">
          {watchId && (
            <button
              type="button"
              onClick={() => setWatchId('')}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] cursor-pointer"
              aria-label="一覧に戻る"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white dark:bg-white dark:text-zinc-950">
              <Tv className="h-4 w-4" />
            </span>
            <h1 className="text-lg font-bold tracking-tight text-[var(--yt-text)]">ニコニコ動画</h1>
            <span className="rounded bg-[var(--yt-chip-bg)] px-2 py-0.5 font-mono-url text-[10px] font-semibold text-[var(--yt-text-secondary)]">
              HLS + 独自API
            </span>
          </div>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex w-full max-w-[460px] items-center gap-2">
          <div className="flex h-9 flex-1 items-center rounded-full border border-[var(--yt-search-border)] bg-[var(--yt-search-bg)] px-3.5 focus-within:border-[var(--yt-text)]">
            <Search className="mr-2 h-4 w-4 shrink-0 text-[var(--yt-text-secondary)]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="キーワード検索 または sm番号 / URL..."
              className="w-full min-w-0 bg-transparent text-sm text-[var(--yt-text)] placeholder-[var(--yt-text-muted)] outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setActiveQuery('');
                }}
                className="text-[var(--yt-text-secondary)] hover:text-[var(--yt-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="h-9 shrink-0 rounded-full bg-[var(--yt-bg-active)] px-4 text-xs font-semibold text-[var(--yt-bg-active-text)] cursor-pointer"
          >
            検索
          </button>
          {onBackHome && (
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-[var(--yt-chip-bg)] px-3 text-xs font-medium text-[var(--yt-text-secondary)] transition-colors hover:bg-[var(--yt-chip-hover)] hover:text-[var(--yt-text)] whitespace-nowrap cursor-pointer"
              title="YouTubeに戻る"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>YouTube</span>
            </button>
          )}
        </form>
      </div>

      {/* Watch View */}
      {watchId ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0">
            {/* HLS Player + Scrolling Danmaku Overlay */}
            <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
              <video
                ref={videoRef}
                poster={watchData?.thumbnail}
                controls
                playsInline
                onTimeUpdate={handleTimeUpdate}
                className="h-full w-full bg-black object-contain"
              />

              {/* Danmaku Layer */}
              {danmakuOn && activeDanmaku.length > 0 && (
                <div className="pointer-events-none absolute inset-0 overflow-hidden">
                  {activeDanmaku.map(({ key, comment, lane }) => {
                    const sizeCls =
                      comment.size === 'big'
                        ? 'text-xl sm:text-2xl font-bold'
                        : comment.size === 'small'
                          ? 'text-xs sm:text-sm font-medium'
                          : 'text-base sm:text-lg font-semibold';
                    const shadowStyle = {
                      color: comment.color || '#ffffff',
                      textShadow:
                        '1px 1px 2px rgba(0,0,0,0.95), -1px -1px 2px rgba(0,0,0,0.85), 0 0 4px rgba(0,0,0,0.9)',
                    };
                    if (comment.pos === 'ue' || comment.pos === 'shita') {
                      const posStyle =
                        comment.pos === 'ue'
                          ? { top: `${6 + (lane % 4) * 9}%` }
                          : { bottom: `${12 + (lane % 4) * 9}%` };
                      return (
                        <div
                          key={key}
                          className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap ${sizeCls}`}
                          style={{ ...shadowStyle, ...posStyle }}
                        >
                          {comment.body}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={key}
                        className={`nico-danmaku-flow absolute whitespace-nowrap ${sizeCls}`}
                        style={{
                          ...shadowStyle,
                          top: `${6 + lane * 8.5}%`,
                          animationDuration: '5s',
                        }}
                      >
                        {comment.body}
                      </div>
                    );
                  })}
                </div>
              )}

              {!streamInfo && !streamError && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black/70 text-white">
                  <div className="h-9 w-9 animate-spin rounded-full border-2 border-white/25 border-t-white" />
                  <span className="mt-2 text-xs font-medium text-white/85">Domand HLS 接続中...</span>
                </div>
              )}

              {streamError && (
                <div className="absolute inset-x-3 bottom-3 flex items-center justify-between gap-3 rounded-lg bg-black/85 px-3 py-2 text-xs text-red-300 backdrop-blur">
                  <span className="truncate">{streamError}</span>
                  <button
                    type="button"
                    onClick={() => loadStream(watchId, selectedVideoQ)}
                    className="shrink-0 rounded-md bg-white/15 px-2.5 py-1 font-medium text-white hover:bg-white/25 cursor-pointer"
                  >
                    再試行
                  </button>
                </div>
              )}
            </div>

            {/* Player Controls Row */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDanmakuOn((v) => !v);
                    setActiveDanmaku([]);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold cursor-pointer ${
                    danmakuOn
                      ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                      : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)]'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>弾幕 {danmakuOn ? 'ON' : 'OFF'}</span>
                </button>

                {streamInfo && streamInfo.videoQualities.length > 0 && (
                  <select
                    value={selectedVideoQ}
                    onChange={(e) => loadStream(watchId, e.target.value)}
                    className="h-8 rounded-lg border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] px-2 text-xs text-[var(--yt-text)] outline-none"
                  >
                    {streamInfo.videoQualities.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.label}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => loadStream(watchId, selectedVideoQ)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--yt-chip-bg)] px-2.5 text-xs font-medium text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>再取得</span>
                </button>
              </div>

              <button
                type="button"
                onClick={async () => {
                  const u = `https://www.nicovideo.jp/watch/${watchId}`;
                  try {
                    await navigator.clipboard.writeText(u);
                    onToast('ニコニコURLをコピーしました');
                  } catch {
                    onToast(u);
                  }
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--yt-chip-bg)] px-2.5 text-xs font-medium text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] cursor-pointer"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>共有</span>
              </button>
            </div>

            {/* Title, Owner & Overview */}
            {watchLoading && !watchData ? (
              <div className="mt-4 space-y-2 yt-skeleton">
                <div className="h-6 w-3/4 rounded bg-[var(--yt-bg-elevated)]" />
                <div className="h-4 w-1/2 rounded bg-[var(--yt-bg-elevated)]" />
              </div>
            ) : watchData ? (
              <div className="mt-4">
                <h2 className="text-[19px] font-bold leading-snug text-[var(--yt-text)] sm:text-[21px]">
                  {watchData.title}
                </h2>
                <div className="mt-2.5 flex flex-wrap items-center gap-4 text-xs text-[var(--yt-text-secondary)]">
                  <div className="flex items-center gap-2">
                    {watchData.owner.iconUrl && (
                      <img
                        src={watchData.owner.iconUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-7 w-7 rounded-full object-cover bg-[var(--yt-bg-elevated)]"
                      />
                    )}
                    <span className="font-semibold text-[var(--yt-text)]">{watchData.owner.name}</span>
                  </div>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Eye className="h-3.5 w-3.5" />
                    {formatCount(watchData.views)}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <MessageSquare className="h-3.5 w-3.5" />
                    {formatCount(watchData.comments)}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Star className="h-3.5 w-3.5" />
                    {formatCount(watchData.mylists)}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Heart className="h-3.5 w-3.5" />
                    {formatCount(watchData.likes)}
                  </span>
                  <span className="font-mono-url text-[11px]">{watchData.id}</span>
                </div>

                {/* Clickable Tags */}
                {watchData.tags.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {watchData.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          setSearchInput(tag);
                          setActiveQuery(tag);
                          setWatchId('');
                        }}
                        className="rounded-lg bg-[var(--yt-chip-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] cursor-pointer"
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}

                {/* Overview Box */}
                <div
                  onClick={() => !descExpanded && setDescExpanded(true)}
                  className={`mt-4 rounded-xl bg-[var(--yt-bg-elevated)] p-3.5 text-[13.5px] leading-relaxed text-[var(--yt-text)] ${
                    !descExpanded ? 'cursor-pointer hover:bg-[var(--yt-bg-hover)]' : ''
                  }`}
                >
                  <div className="mb-1 text-xs font-semibold text-[var(--yt-text-secondary)]">
                    概要 · {watchData.publishedAt ? new Date(watchData.publishedAt).toLocaleDateString('ja-JP') : ''}
                  </div>
                  <p className={`whitespace-pre-wrap break-words ${descExpanded ? '' : 'line-clamp-4'}`}>
                    {watchData.description || '概要はありません。'}
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDescExpanded((v) => !v);
                    }}
                    className="mt-1.5 text-xs font-semibold text-[var(--yt-text)] cursor-pointer"
                  >
                    {descExpanded ? '一部を表示' : '...もっと見る'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Right Comment List Panel (独自コメントAPI) */}
          <aside className="flex max-h-[680px] flex-col overflow-hidden rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)]">
            <div className="flex items-center justify-between border-b border-[var(--yt-border)] px-3.5 py-2.5">
              <span className="text-xs font-bold text-[var(--yt-text)]">
                コメント ({comments.length.toLocaleString('ja-JP')})
              </span>
              <span className="font-mono-url text-[10.5px] tabular-nums text-[var(--yt-text-secondary)]">
                {formatDuration(currentTimeMs / 1000)}
              </span>
            </div>
            <div className="yt-scrollbar flex-1 divide-y divide-[var(--yt-border)] overflow-y-auto">
              {commentsLoading ? (
                <div className="space-y-3 p-3.5 yt-skeleton">
                  {[1, 2, 3, 4, 5, 6].map((i) => (
                    <div key={i} className="h-4 w-full rounded bg-[var(--yt-bg-hover)]" />
                  ))}
                </div>
              ) : recentComments.length === 0 ? (
                <p className="p-6 text-center text-xs text-[var(--yt-text-secondary)]">
                  コメントはまだありません。
                </p>
              ) : (
                recentComments.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => seekTo(c.vposMs)}
                    className="flex w-full items-start gap-2.5 px-3.5 py-2 text-left text-xs transition-colors hover:bg-[var(--yt-bg-hover)] cursor-pointer"
                  >
                    <span className="shrink-0 pt-0.5 font-mono-url text-[10.5px] tabular-nums text-[var(--yt-text-secondary)]">
                      {formatDuration(c.vposMs / 1000)}
                    </span>
                    <span className="min-w-0 flex-1 break-words text-[var(--yt-text)]">{c.body}</span>
                    {c.nicoruCount > 0 && (
                      <span className="shrink-0 text-[10px] tabular-nums text-[var(--yt-text-muted)]">
                        {c.nicoruCount}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </aside>
        </div>
      ) : (
        /* Feed / Search Grid */
        <div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
              {CATEGORIES.map((cat) => {
                const active = !activeQuery && category === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setActiveQuery('');
                      setCategory(cat.id);
                    }}
                    className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                        : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="h-8 rounded-lg border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] px-2.5 text-xs font-medium text-[var(--yt-text)] outline-none"
            >
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          {activeQuery && (
            <div className="mb-3 text-xs text-[var(--yt-text-secondary)]">
              「<span className="font-semibold text-[var(--yt-text)]">{activeQuery}</span>」の検索結果
            </div>
          )}

          {feedLoading ? (
            <div className="grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="yt-skeleton">
                  <div className="aspect-video w-full rounded-xl bg-[var(--yt-bg-elevated)]" />
                  <div className="mt-2.5 h-4 w-11/12 rounded bg-[var(--yt-bg-elevated)]" />
                  <div className="mt-1.5 h-3 w-2/3 rounded bg-[var(--yt-bg-elevated)]" />
                </div>
              ))}
            </div>
          ) : feedError ? (
            <div className="my-12 rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] p-6 text-center text-sm text-[var(--yt-text)]">
              {feedError}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {videos.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setWatchId(v.id)}
                  className="group text-left cursor-pointer"
                >
                  <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[var(--yt-bg-elevated)]">
                    <img
                      src={v.thumbnail}
                      alt={v.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                    {v.durationSeconds > 0 && (
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                        {formatDuration(v.durationSeconds)}
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--yt-text)]">
                    {v.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5 text-[11.5px] tabular-nums text-[var(--yt-text-secondary)]">
                    <span>再生 {formatCount(v.views)}</span>
                    <span>コメ {formatCount(v.comments)}</span>
                    <span>マイ {formatCount(v.mylists)}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
