import React from 'react';
import {
  Cpu,
  Flame,
  Gamepad2,
  Globe,
  History,
  Home,
  Image as ImageIcon,
  Music2,
  Newspaper,
  Podcast,
  Radio,
  ThumbsUp,
  Trophy,
  Tv,
  Zap,
} from 'lucide-react';
import { AppRoute } from '../types/yt';

interface YouTubeSidebarProps {
  expanded: boolean;
  mobileOpen: boolean;
  route: AppRoute;
  category: string;
  onCloseMobile: () => void;
  onSelectHome: (cat?: string) => void;
  onSelectRoute: (r: AppRoute) => void;
}

const EXPLORE_ITEMS: { id: string; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'trend', label: '急上昇', icon: Flame },
  { id: 'music', label: '音楽', icon: Music2 },
  { id: 'gaming', label: 'ゲーム', icon: Gamepad2 },
  { id: 'anime', label: 'アニメ', icon: Tv },
  { id: 'live', label: 'ライブ', icon: Radio },
  { id: 'tech', label: 'テクノロジー', icon: Cpu },
  { id: 'sports', label: 'スポーツ', icon: Trophy },
  { id: 'news', label: 'ニュース', icon: Newspaper },
  { id: 'podcasts', label: 'ポッドキャスト', icon: Podcast },
];

export default function YouTubeSidebar({
  expanded,
  mobileOpen,
  route,
  category,
  onCloseMobile,
  onSelectHome,
  onSelectRoute,
}: YouTubeSidebarProps) {
  const rowCls = (active: boolean) =>
    `flex w-full items-center gap-5 rounded-xl px-3 py-2.5 text-[14px] transition-colors whitespace-nowrap cursor-pointer ${
      active
        ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
        : 'font-normal text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
    }`;

  const renderExpanded = () => (
    <div className="yt-scrollbar flex h-full flex-col overflow-y-auto px-3 pb-6 pt-2">
      {/* Primary */}
      <div className="space-y-0.5 border-b border-[var(--yt-border)] pb-3">
        <button
          type="button"
          onClick={() => {
            onSelectHome('trend');
            onCloseMobile();
          }}
          className={rowCls(route === 'home' && category === 'trend')}
        >
          <Home className="h-5 w-5 shrink-0" strokeWidth={route === 'home' && category === 'trend' ? 2.4 : 1.8} />
          <span>ホーム</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectRoute('shorts');
            onCloseMobile();
          }}
          className={rowCls(route === 'shorts')}
        >
          <Zap className="h-5 w-5 shrink-0" strokeWidth={route === 'shorts' ? 2.4 : 1.8} />
          <span>ショート</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectRoute('nico');
            onCloseMobile();
          }}
          className={rowCls(route === 'nico')}
        >
          <Tv className="h-5 w-5 shrink-0" strokeWidth={route === 'nico' ? 2.4 : 1.8} />
          <span>ニコニコ</span>
          <span className="ml-auto text-[11px] text-[var(--yt-text-muted)]">HLS</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectRoute('pixiv');
            onCloseMobile();
          }}
          className={rowCls(route === 'pixiv')}
        >
          <ImageIcon className="h-5 w-5 shrink-0" strokeWidth={route === 'pixiv' ? 2.4 : 1.8} />
          <span>pixiv</span>
          <span className="ml-auto text-[11px] text-[var(--yt-text-muted)]">全年齢</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectRoute('see');
            onCloseMobile();
          }}
          className={rowCls(route === 'see')}
        >
          <Globe className="h-5 w-5 shrink-0" strokeWidth={route === 'see' ? 2.4 : 1.8} />
          <span className="font-see-sm text-[16px] leading-none">see</span>
          <span className="ml-auto text-[11px] text-[var(--yt-text-muted)]">ビューア</span>
        </button>
      </div>

      {/* Library */}
      <div className="space-y-0.5 border-b border-[var(--yt-border)] py-3">
        <div className="px-3 pb-1 text-xs font-semibold text-[var(--yt-text-secondary)]">マイページ</div>
        <button
          type="button"
          onClick={() => {
            onSelectRoute('history');
            onCloseMobile();
          }}
          className={rowCls(route === 'history')}
        >
          <History className="h-5 w-5 shrink-0" strokeWidth={1.8} />
          <span>視聴履歴</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onSelectRoute('liked');
            onCloseMobile();
          }}
          className={rowCls(route === 'liked')}
        >
          <ThumbsUp className="h-5 w-5 shrink-0" strokeWidth={1.8} />
          <span>高く評価した動画</span>
        </button>
      </div>

      {/* Explore */}
      <div className="space-y-0.5 pt-3">
        <div className="px-3 pb-1 text-xs font-semibold text-[var(--yt-text-secondary)]">探索</div>
        {EXPLORE_ITEMS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              onSelectHome(id);
              onCloseMobile();
            }}
            className={rowCls(route === 'home' && category === id)}
          >
            <Icon className="h-5 w-5 shrink-0" />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );

  // Mini rail (when collapsed on desktop)
  const renderMini = () => (
    <div className="flex flex-col items-center gap-1 px-1 pt-2">
      <button
        type="button"
        onClick={() => onSelectHome('trend')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'home'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <Home className="h-5 w-5" />
        <span>ホーム</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectRoute('shorts')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'shorts'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <Zap className="h-5 w-5" />
        <span>ショート</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectRoute('nico')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'nico'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <Tv className="h-5 w-5" />
        <span>ニコニコ</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectRoute('pixiv')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'pixiv'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <ImageIcon className="h-5 w-5" />
        <span>pixiv</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectRoute('see')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'see'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <Globe className="h-5 w-5" />
        <span className="font-see-sm text-[10.5px]">see</span>
      </button>
      <button
        type="button"
        onClick={() => onSelectRoute('history')}
        className={`flex w-16 flex-col items-center gap-1.5 rounded-xl py-3 text-[10px] transition-colors cursor-pointer ${
          route === 'history'
            ? 'bg-[var(--yt-chip-bg)] font-semibold text-[var(--yt-text)]'
            : 'text-[var(--yt-text)] hover:bg-[var(--yt-chip-bg)]'
        }`}
      >
        <History className="h-5 w-5" />
        <span>履歴</span>
      </button>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      {route !== 'watch' && (
        <aside
          className={`sticky top-14 hidden h-[calc(100vh-3.5rem)] shrink-0 bg-[var(--yt-bg)] lg:block ${
            expanded ? 'w-[240px]' : 'w-[72px]'
          }`}
        >
          {expanded ? renderExpanded() : renderMini()}
        </aside>
      )}

      {/* Mobile / Watch Overlay Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex h-full w-[240px] flex-col bg-[var(--yt-bg)] shadow-2xl">
            <div className="flex h-14 shrink-0 items-center gap-2 px-4">
              <svg width="29" height="20" viewBox="0 0 29 20" fill="none">
                <path
                  d="M27.97 3.12A3.51 3.51 0 0 0 25.5.64C23.31.05 14.5.05 14.5.05S5.69.05 3.5.64A3.51 3.51 0 0 0 1.03 3.12C.44 5.31.44 9.88.44 9.88s0 4.57.59 6.76a3.51 3.51 0 0 0 2.47 2.48c2.19.59 11 .59 11 .59s8.81 0 11-.59a3.51 3.51 0 0 0 2.47-2.48c.59-2.19.59-6.76.59-6.76s0-4.57-.59-6.76Z"
                  fill="#FF0000"
                />
                <path d="M11.65 14.02V5.74L18.92 9.88l-7.27 4.14Z" fill="#FFFFFF" />
              </svg>
              <span className="text-[19px] font-bold tracking-[-0.04em] text-[var(--yt-text)]">
                YouTube
              </span>
            </div>
            <div className="min-h-0 flex-1">{renderExpanded()}</div>
          </aside>
        </div>
      )}
    </>
  );
}
