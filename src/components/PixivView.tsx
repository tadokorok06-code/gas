import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Eye,
  Heart,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { PixivArtwork, PixivDetail } from '../types/yt';

interface PixivViewProps {
  onBackHome: () => void;
  onToast: (msg: string) => void;
}

type CdnMode = 'auto' | 'wsrv' | 'wp0' | 'wp2' | 'server';

const RANKING_MODES: { id: string; label: string }[] = [
  { id: 'daily', label: 'デイリー' },
  { id: 'weekly', label: 'ウィークリー' },
  { id: 'monthly', label: 'マンスリー' },
  { id: 'rookie', label: 'ルーキー' },
];

const CDN_OPTIONS: { id: CdnMode; label: string }[] = [
  { id: 'auto', label: 'CDN自動' },
  { id: 'wsrv', label: 'wsrv.nl' },
  { id: 'wp0', label: 'i0.wp.com' },
  { id: 'wp2', label: 'i2.wp.com' },
  { id: 'server', label: '中継API' },
];

function stripHost(rawUrl: string): string {
  return rawUrl.replace(/^https?:\/\//i, '');
}

function buildCdnCandidates(rawUrl: string, mode: CdnMode): string[] {
  if (!rawUrl) return [];
  if (rawUrl.startsWith('/')) return [rawUrl];
  const hostPath = stripHost(rawUrl);
  const wsrv = `https://wsrv.nl/?url=${encodeURIComponent(rawUrl)}&n=-1`;
  const wp0 = `https://i0.wp.com/${hostPath}`;
  const wp2 = `https://i2.wp.com/${hostPath}`;
  const server = `/api/pixiv/img?url=${encodeURIComponent(rawUrl)}`;

  if (mode === 'wsrv') return [wsrv, wp0, wp2, server];
  if (mode === 'wp0') return [wp0, wp2, wsrv, server];
  if (mode === 'wp2') return [wp2, wp0, wsrv, server];
  if (mode === 'server') return [server, wsrv, wp0, wp2];
  return [wsrv, wp0, wp2, server];
}

function ProxiedPixivImage({
  url,
  alt,
  cdnMode,
  className = '',
}: {
  url: string;
  alt: string;
  cdnMode: CdnMode;
  className?: string;
}) {
  const candidates = buildCdnCandidates(url, cdnMode);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [url, cdnMode]);

  const src = candidates[idx] || '';
  if (!src) {
    return (
      <div className={`flex items-center justify-center bg-[var(--yt-bg-elevated)] text-[var(--yt-text-muted)] ${className}`}>
        <ImageIcon className="h-6 w-6" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => {
        if (idx + 1 < candidates.length) {
          setIdx((n) => n + 1);
        }
      }}
      className={className}
    />
  );
}

export default function PixivView({ onBackHome, onToast }: PixivViewProps) {
  const [rankMode, setRankMode] = useState('daily');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [cdnMode, setCdnMode] = useState<CdnMode>('auto');

  const [artworks, setArtworks] = useState<PixivArtwork[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // Detail modal
  const [activeId, setActiveId] = useState('');
  const [detail, setDetail] = useState<PixivDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [pageIdx, setPageIdx] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;
    setLoading(true);
    setErrorMsg('');

    const url = activeQuery
      ? `/api/pixiv/search?q=${encodeURIComponent(activeQuery)}&p=${page}`
      : `/api/pixiv/ranking?mode=${encodeURIComponent(rankMode)}&p=${page}`;

    fetch(url, { signal: controller.signal })
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
        return json;
      })
      .then((data) => {
        if (!mounted) return;
        setArtworks(Array.isArray(data?.artworks) ? data.artworks : []);
      })
      .catch((err) => {
        if (!mounted || err?.name === 'AbortError') return;
        setErrorMsg(err?.message || 'pixiv作品の取得に失敗しました。');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, [rankMode, activeQuery, page]);

  const openDetail = (id: string) => {
    setActiveId(id);
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setPageIdx(0);
    fetch(`/api/pixiv/illust?id=${encodeURIComponent(id)}`)
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
        return json as PixivDetail;
      })
      .then((d) => setDetail(d))
      .catch((err) => {
        setDetailError(err?.message || '作品詳細の取得に失敗しました。');
        onToast('作品詳細を取得できませんでした');
      })
      .finally(() => setDetailLoading(false));
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setActiveQuery(searchInput.trim());
  };

  const jumpTag = (tag: string) => {
    setActiveId('');
    setSearchInput(tag);
    setActiveQuery(tag);
    setPage(1);
  };

  return (
    <div className="min-h-screen w-full bg-[var(--yt-bg)] text-[var(--yt-text)]">
      {/* Standalone Pixiv Header (YouTube header/sidebar hidden) */}
      <header className="sticky top-0 z-30 border-b border-[var(--yt-border)] bg-[var(--yt-bg)]/95 px-3 py-2.5 backdrop-blur sm:px-6">
        <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0096FA] text-white">
              <ImageIcon className="h-4 w-4" />
            </span>
            <h1 className="text-lg font-bold tracking-tight">pixiv</h1>
            <span className="rounded bg-[var(--yt-chip-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--yt-text-secondary)]">
              全年齢
            </span>
          </div>

          <form onSubmit={handleSearch} className="flex w-full max-w-[460px] flex-1 items-center gap-2">
            <div className="flex h-9 flex-1 items-center rounded-full border border-[var(--yt-search-border)] bg-[var(--yt-search-bg)] px-3.5 focus-within:border-[#0096FA]">
              <Search className="mr-2 h-4 w-4 shrink-0 text-[var(--yt-text-secondary)]" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="タグ・キーワード検索 (全年齢)..."
                className="w-full min-w-0 bg-transparent text-sm outline-none placeholder-[var(--yt-text-muted)]"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setActiveQuery('');
                    setPage(1);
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
          </form>

          <div className="flex items-center gap-2">
            <select
              value={cdnMode}
              onChange={(e) => setCdnMode(e.target.value as CdnMode)}
              className="h-9 rounded-full border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] px-3 text-xs font-medium text-[var(--yt-text)] outline-none cursor-pointer"
              aria-label="画像CDNプロキシ"
            >
              {CDN_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-[var(--yt-chip-bg)] px-3 text-xs font-medium text-[var(--yt-text-secondary)] transition-colors hover:bg-[var(--yt-chip-hover)] hover:text-[var(--yt-text)] whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>YouTube</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="mx-auto max-w-[1640px] px-3 pb-16 pt-4 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
            {RANKING_MODES.map((m) => {
              const active = !activeQuery && rankMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setActiveQuery('');
                    setRankMode(m.id);
                    setPage(1);
                  }}
                  className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                      : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--yt-chip-bg)] hover:bg-[var(--yt-chip-hover)] disabled:opacity-30 cursor-pointer"
              aria-label="前のページ"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="min-w-[3.5rem] text-center font-mono-url tabular-nums text-[var(--yt-text-secondary)]">
              P.{page}
            </span>
            <button
              type="button"
              disabled={loading || artworks.length === 0}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--yt-chip-bg)] hover:bg-[var(--yt-chip-hover)] disabled:opacity-30 cursor-pointer"
              aria-label="次のページ"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {activeQuery && (
          <div className="mb-3 text-xs text-[var(--yt-text-secondary)]">
            「<span className="font-semibold text-[var(--yt-text)]">{activeQuery}</span>」の検索結果（全年齢）
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {Array.from({ length: 18 }).map((_, i) => (
              <div key={i} className="yt-skeleton">
                <div className="aspect-[3/4] w-full rounded-xl bg-[var(--yt-bg-elevated)]" />
                <div className="mt-2 h-3.5 w-4/5 rounded bg-[var(--yt-bg-elevated)]" />
                <div className="mt-1 h-3 w-1/2 rounded bg-[var(--yt-bg-elevated)]" />
              </div>
            ))}
          </div>
        ) : errorMsg ? (
          <div className="mx-auto my-12 max-w-md rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] p-6 text-center">
            <p className="text-sm font-medium">{errorMsg}</p>
            <button
              type="button"
              onClick={() => setPage((p) => p)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--yt-bg-active)] px-4 py-2 text-xs font-semibold text-[var(--yt-bg-active-text)] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>再試行</span>
            </button>
          </div>
        ) : artworks.length === 0 ? (
          <p className="py-16 text-center text-sm text-[var(--yt-text-secondary)]">
            作品が見つかりませんでした。
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {artworks.map((art) => (
              <button
                key={art.id}
                type="button"
                onClick={() => openDetail(art.id)}
                className="group text-left cursor-pointer"
              >
                <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-[var(--yt-bg-elevated)]">
                  <ProxiedPixivImage
                    url={art.thumbnail}
                    alt={art.title}
                    cdnMode={cdnMode}
                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  {art.rank ? (
                    <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono-url text-[10.5px] font-bold tabular-nums text-white backdrop-blur">
                      #{art.rank}
                    </span>
                  ) : null}
                  {art.pageCount > 1 && (
                    <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-white backdrop-blur">
                      <Layers className="h-3 w-3" />
                      {art.pageCount}
                    </span>
                  )}
                </div>
                <div className="mt-2 truncate text-[13px] font-semibold text-[var(--yt-text)]">
                  {art.title}
                </div>
                <div className="truncate text-[11.5px] text-[var(--yt-text-secondary)]">
                  {art.userName}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Artwork Detail Modal */}
      {activeId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-6"
          onClick={() => setActiveId('')}
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--yt-border)] bg-[var(--yt-bg)] shadow-2xl md:flex-row"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setActiveId('')}
              aria-label="閉じる"
              className="absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="relative flex min-h-[300px] flex-1 items-center justify-center bg-black/95 p-2 sm:min-h-[480px]">
              {detailLoading ? (
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-white" />
              ) : detailError ? (
                <p className="text-xs text-red-300">{detailError}</p>
              ) : detail && detail.pages.length > 0 ? (
                <>
                  <ProxiedPixivImage
                    url={detail.pages[pageIdx] || detail.pages[0]}
                    alt={detail.title}
                    cdnMode={cdnMode}
                    className="max-h-[78vh] w-auto max-w-full rounded object-contain"
                  />
                  {detail.pages.length > 1 && (
                    <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white backdrop-blur">
                      <button
                        type="button"
                        disabled={pageIdx <= 0}
                        onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
                        className="disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <span className="font-mono-url tabular-nums">
                        {pageIdx + 1} / {detail.pages.length}
                      </span>
                      <button
                        type="button"
                        disabled={pageIdx >= detail.pages.length - 1}
                        onClick={() => setPageIdx((i) => Math.min(detail.pages.length - 1, i + 1))}
                        className="disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className="yt-scrollbar w-full shrink-0 overflow-y-auto border-t border-[var(--yt-border)] p-4 md:w-[320px] md:border-l md:border-t-0">
              {detail ? (
                <div className="space-y-3">
                  <div>
                    <h2 className="pr-8 text-base font-bold leading-snug">{detail.title}</h2>
                    <p className="mt-1 text-xs font-medium text-[var(--yt-text-secondary)]">
                      {detail.userName}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-3 text-xs tabular-nums text-[var(--yt-text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <Heart className="h-3.5 w-3.5" />
                      {detail.likeCount.toLocaleString('ja-JP')}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Bookmark className="h-3.5 w-3.5" />
                      {detail.bookmarkCount.toLocaleString('ja-JP')}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5" />
                      {detail.viewCount.toLocaleString('ja-JP')}
                    </span>
                  </div>

                  {detail.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {detail.tags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => jumpTag(t)}
                          className="rounded-md bg-[var(--yt-chip-bg)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--yt-chip-hover)] cursor-pointer"
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}

                  {detail.description && (
                    <p className="whitespace-pre-wrap break-words rounded-xl bg-[var(--yt-bg-elevated)] p-3 text-xs leading-relaxed text-[var(--yt-text-secondary)]">
                      {detail.description}
                    </p>
                  )}
                </div>
              ) : !detailLoading ? (
                <p className="text-xs text-[var(--yt-text-secondary)]">情報を表示できません。</p>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
