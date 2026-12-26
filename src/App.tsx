/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { AppRoute, RegionKey, VideoCard } from './types/yt';
import {
  extractVideoIdFromInput,
  fetchFeed,
  fetchSearch,
} from './lib/ytClient';
import {
  clearHistory,
  getHistory,
  getLikedVideos,
  getPreferredTheme,
  setPreferredTheme,
} from './lib/storage';
import YouTubeHeader from './components/YouTubeHeader';
import YouTubeSidebar from './components/YouTubeSidebar';
import VideoCardItem from './components/VideoCardItem';
import WatchView from './components/WatchView';
import ShortsView from './components/ShortsView';
import ChannelView from './components/ChannelView';
import SeeProxyView from './components/SeeProxyView';
import NicoView from './components/NicoView';
import PixivView from './components/PixivView';

const HOME_CHIPS: { id: string; label: string }[] = [
  { id: 'trend', label: 'すべて' },
  { id: 'music', label: '音楽' },
  { id: 'gaming', label: 'ゲーム' },
  { id: 'anime', label: 'アニメ' },
  { id: 'live', label: 'ライブ' },
  { id: 'tech', label: 'テクノロジー' },
  { id: 'sports', label: 'スポーツ' },
  { id: 'news', label: 'ニュース' },
  { id: 'podcasts', label: 'ポッドキャスト' },
];

export default function App() {
  const [route, setRoute] = useState<AppRoute>('home');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => getPreferredTheme());
  const [regionKey, setRegionKey] = useState<RegionKey>('JP|ja');
  const [category, setCategory] = useState<string>('trend');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeVideoId, setActiveVideoId] = useState<string>('');
  const [activeChannelId, setActiveChannelId] = useState<string>('');
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  const [feedVideos, setFeedVideos] = useState<VideoCard[]>([]);
  const [feedNext, setFeedNext] = useState<string>('');
  const [feedLoading, setFeedLoading] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string>('');
  const [moreLoading, setMoreLoading] = useState<boolean>(false);

  const [seeInitialUrl, setSeeInitialUrl] = useState<string>('');
  const [toast, setToast] = useState<string>('');
  const [, setLibraryTick] = useState(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync Tailwind v4 `.dark` class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    setPreferredTheme(theme);
  }, [theme]);

  // Load home feed or search results
  useEffect(() => {
    if (route !== 'home' && route !== 'search') return;
    const controller = new AbortController();
    let active = true;

    setFeedLoading(true);
    setFeedError('');

    const run = async () => {
      try {
        const res =
          route === 'search'
            ? await fetchSearch(searchQuery, regionKey, { filter: 'video' }, controller.signal)
            : await fetchFeed(category, regionKey, controller.signal);
        if (!active) return;
        setFeedVideos(res.videos || []);
        setFeedNext(res.nextToken || '');
      } catch (err: any) {
        if (!active || err?.name === 'AbortError') return;
        setFeedError('動画一覧の取得に失敗しました。再読み込みをお試しください。');
      } finally {
        if (active) setFeedLoading(false);
      }
    };

    run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [route, category, searchQuery, regionKey]);

  const handleLoadMoreSearch = async () => {
    if (!feedNext || moreLoading) return;
    setMoreLoading(true);
    try {
      const res = await fetchSearch(searchQuery, regionKey, { continuation: feedNext });
      setFeedVideos((prev) => {
        const seen = new Set(prev.map((v) => v.videoId));
        return [...prev, ...res.videos.filter((v) => !seen.has(v.videoId))];
      });
      setFeedNext(res.nextToken && res.nextToken !== feedNext ? res.nextToken : '');
    } finally {
      setMoreLoading(false);
    }
  };

  const handleGoHome = (cat = 'trend') => {
    setCategory(cat);
    setSearchQuery('');
    setRoute('home');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const handleSearch = (q: string) => {
    const directId = extractVideoIdFromInput(q);
    if (directId) {
      setActiveVideoId(directId);
      setRoute('watch');
      return;
    }
    setSearchQuery(q);
    setRoute('search');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const handleOpenVideo = (videoId: string) => {
    setActiveVideoId(videoId);
    setRoute('watch');
  };

  const handleOpenChannel = (channelId: string) => {
    if (!channelId) return;
    setActiveChannelId(channelId);
    setRoute('channel');
  };

  const handleOpenInSee = (url: string) => {
    setSeeInitialUrl(url);
    setRoute('see');
  };

  const handleToggleSidebar = () => {
    if (window.innerWidth < 1024 || route === 'watch') {
      setMobileMenuOpen((o) => !o);
    } else {
      setSidebarExpanded((e) => !e);
    }
  };

  const historyItems = route === 'history' ? getHistory() : [];
  const likedItems = route === 'liked' ? getLikedVideos() : [];

  const isStandalone = route === 'see' || route === 'nico' || route === 'pixiv';

  return (
    <div className="min-h-screen bg-[var(--yt-bg)] text-[var(--yt-text)]">
      {!isStandalone && (
        <YouTubeHeader
          route={route}
          regionKey={regionKey}
          theme={theme}
          searchQuery={route === 'search' ? searchQuery : ''}
          onToggleSidebar={handleToggleSidebar}
          onGoHome={() => handleGoHome('trend')}
          onSearch={handleSearch}
          onOpenSee={() => setRoute('see')}
          onOpenNico={() => setRoute('nico')}
          onOpenPixiv={() => setRoute('pixiv')}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onRegionChange={(r) => setRegionKey(r)}
        />
      )}

      <div className={isStandalone ? 'min-h-screen w-full' : 'flex min-h-[calc(100vh-3.5rem)] w-full'}>
        {!isStandalone && (
          <YouTubeSidebar
            expanded={sidebarExpanded}
            mobileOpen={mobileMenuOpen}
            route={route}
            category={category}
            onCloseMobile={() => setMobileMenuOpen(false)}
            onSelectHome={handleGoHome}
            onSelectRoute={(r) => setRoute(r)}
          />
        )}

        <main className="min-w-0 flex-1">
          {/* Home & Search Feed */}
          {(route === 'home' || route === 'search') && (
            <div className="pb-16">
              {/* Sticky YouTube Category Chips Bar */}
              {route === 'home' && (
                <div className="no-scrollbar sticky top-14 z-30 flex items-center gap-3 overflow-x-auto bg-[var(--yt-bg)]/95 px-4 py-3 backdrop-blur sm:px-6">
                  {HOME_CHIPS.map((chip) => {
                    const active = category === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setCategory(chip.id)}
                        className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
                            : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setRoute('shorts')}
                    className="h-8 shrink-0 whitespace-nowrap rounded-lg bg-[var(--yt-chip-bg)] px-3 text-[13px] font-medium text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] cursor-pointer"
                  >
                    ショート
                  </button>
                </div>
              )}

              {route === 'search' && (
                <div className="px-4 pb-2 pt-4 text-sm text-[var(--yt-text-secondary)] sm:px-6">
                  「<span className="font-semibold text-[var(--yt-text)]">{searchQuery}</span>」の検索結果
                </div>
              )}

              <div className="px-4 pt-3 sm:px-6">
                {feedLoading ? (
                  <div className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {Array.from({ length: 12 }).map((_, i) => (
                      <div key={i} className="yt-skeleton">
                        <div className="aspect-video w-full rounded-xl bg-[var(--yt-bg-elevated)]" />
                        <div className="mt-3 flex gap-3">
                          <div className="h-9 w-9 shrink-0 rounded-full bg-[var(--yt-bg-elevated)]" />
                          <div className="flex-1 space-y-2 py-0.5">
                            <div className="h-4 w-11/12 rounded bg-[var(--yt-bg-elevated)]" />
                            <div className="h-3 w-2/3 rounded bg-[var(--yt-bg-elevated)]" />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : feedError ? (
                  <div className="mx-auto my-12 max-w-md rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] p-6 text-center">
                    <p className="text-sm font-medium text-[var(--yt-text)]">{feedError}</p>
                    <button
                      type="button"
                      onClick={() => setRoute((r) => (r === 'home' ? 'home' : 'search'))}
                      className="mt-4 rounded-full bg-[var(--yt-bg-active)] px-5 py-2 text-xs font-semibold text-[var(--yt-bg-active-text)] cursor-pointer"
                    >
                      再試行
                    </button>
                  </div>
                ) : feedVideos.length === 0 ? (
                  <p className="py-16 text-center text-sm text-[var(--yt-text-secondary)]">
                    動画が見つかりませんでした。
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {feedVideos.map((video) => (
                        <VideoCardItem
                          key={video.videoId}
                          video={video}
                          regionKey={regionKey}
                          onOpenVideo={handleOpenVideo}
                          onOpenChannel={handleOpenChannel}
                        />
                      ))}
                    </div>

                    {route === 'search' && feedNext && (
                      <div className="mt-10 flex justify-center">
                        <button
                          type="button"
                          disabled={moreLoading}
                          onClick={handleLoadMoreSearch}
                          className="rounded-full bg-[var(--yt-chip-bg)] px-6 py-2.5 text-sm font-semibold text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          {moreLoading ? '読み込み中...' : 'さらに表示'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Shorts Vertical Player (with Comments-Only Fast Fetch) */}
          {route === 'shorts' && (
            <ShortsView
              regionKey={regionKey}
              onOpenWatch={handleOpenVideo}
              onOpenChannel={handleOpenChannel}
              onToast={showToast}
            />
          )}

          {/* Watch Page */}
          {route === 'watch' && activeVideoId && (
            <WatchView
              videoId={activeVideoId}
              regionKey={regionKey}
              onOpenVideo={handleOpenVideo}
              onOpenChannel={handleOpenChannel}
              onOpenInSee={handleOpenInSee}
              onToast={showToast}
            />
          )}

          {/* Channel Page */}
          {route === 'channel' && activeChannelId && (
            <ChannelView
              channelId={activeChannelId}
              regionKey={regionKey}
              onOpenVideo={handleOpenVideo}
              onOpenChannel={handleOpenChannel}
              onToast={showToast}
            />
          )}

          {/* `see` Web Proxy Browser */}
          {route === 'see' && (
            <SeeProxyView
              initialUrl={seeInitialUrl}
              onConsumeInitialUrl={() => setSeeInitialUrl('')}
              onOpenYouTubeHome={() => handleGoHome('trend')}
              onToast={showToast}
            />
          )}

          {/* Niconico Video (Full-screen, Custom API + Domand HLS + Danmaku Comments) */}
          {route === 'nico' && (
            <NicoView onBackHome={() => handleGoHome('trend')} onToast={showToast} />
          )}

          {/* Pixiv Artwork Viewer (Full-screen, Safe/All-Ages + CDN Proxy Fallback) */}
          {route === 'pixiv' && (
            <PixivView onBackHome={() => handleGoHome('trend')} onToast={showToast} />
          )}

          {/* Watch History */}
          {route === 'history' && (
            <div className="mx-auto max-w-[1284px] px-4 pb-16 pt-6 sm:px-6">
              <div className="mb-6 flex items-center justify-between gap-4 border-b border-[var(--yt-border)] pb-4">
                <h1 className="text-2xl font-bold text-[var(--yt-text)]">視聴履歴</h1>
                {historyItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      clearHistory();
                      setLibraryTick((t) => t + 1);
                      showToast('視聴履歴を削除しました');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--yt-chip-bg)] px-4 py-2 text-xs font-semibold text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>履歴をすべて削除</span>
                  </button>
                )}
              </div>
              {historyItems.length === 0 ? (
                <p className="py-12 text-center text-sm text-[var(--yt-text-secondary)]">
                  視聴履歴はまだありません。
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {historyItems.map((h) => (
                    <VideoCardItem
                      key={`${h.videoId}-${h.watchedAt}`}
                      video={{
                        videoId: h.videoId,
                        title: h.title,
                        channelName: h.channelName,
                        channelId: h.channelId,
                        channelAvatar: '',
                        views: '',
                        published: new Date(h.watchedAt).toLocaleDateString('ja-JP'),
                        duration: h.duration,
                        isLive: false,
                        thumbnail: h.thumbnail,
                      }}
                      onOpenVideo={handleOpenVideo}
                      onOpenChannel={handleOpenChannel}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Liked Videos */}
          {route === 'liked' && (
            <div className="mx-auto max-w-[1284px] px-4 pb-16 pt-6 sm:px-6">
              <h1 className="mb-6 border-b border-[var(--yt-border)] pb-4 text-2xl font-bold text-[var(--yt-text)]">
                高く評価した動画
              </h1>
              {likedItems.length === 0 ? (
                <p className="py-12 text-center text-sm text-[var(--yt-text-secondary)]">
                  高く評価した動画はまだありません。
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {likedItems.map((v) => (
                    <VideoCardItem
                      key={v.videoId}
                      video={v}
                      onOpenVideo={handleOpenVideo}
                      onOpenChannel={handleOpenChannel}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Subtle Toast */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-[var(--yt-bg-active)] px-4 py-2.5 text-xs font-semibold text-[var(--yt-bg-active-text)] shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
