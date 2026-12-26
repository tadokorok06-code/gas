import React, { useEffect, useRef, useState } from 'react';
import { Globe, Menu, Moon, Search, Sun, X } from 'lucide-react';
import { AppRoute, RegionKey } from '../types/yt';
import { fetchSuggestions } from '../lib/ytClient';

interface YouTubeHeaderProps {
  route: AppRoute;
  regionKey: RegionKey;
  theme: 'dark' | 'light';
  searchQuery: string;
  onToggleSidebar: () => void;
  onGoHome: () => void;
  onSearch: (q: string) => void;
  onOpenSee: () => void;
  onOpenNico: () => void;
  onOpenPixiv: () => void;
  onToggleTheme: () => void;
  onRegionChange: (r: RegionKey) => void;
}

const REGIONS: { key: RegionKey; code: string; label: string }[] = [
  { key: 'JP|ja', code: 'JP', label: '日本' },
  { key: 'US|en', code: 'US', label: 'アメリカ' },
  { key: 'KR|ko', code: 'KR', label: '韓国' },
  { key: 'GB|en', code: 'GB', label: 'イギリス' },
  { key: 'TW|zh-TW', code: 'TW', label: '台湾' },
];

export default function YouTubeHeader({
  route,
  regionKey,
  theme,
  searchQuery,
  onToggleSidebar,
  onGoHome,
  onSearch,
  onOpenSee,
  onOpenNico,
  onOpenPixiv,
  onToggleTheme,
  onRegionChange,
}: YouTubeHeaderProps) {
  const [input, setInput] = useState(searchQuery);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSug, setShowSug] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInput(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    const trimmed = input.trim();
    if (!trimmed || !showSug) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      const list = await fetchSuggestions(trimmed, regionKey);
      setSuggestions(list);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [input, regionKey, showSug]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setShowSug(false);
      }
      if (regionRef.current && !regionRef.current.contains(e.target as Node)) {
        setRegionOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentRegion = REGIONS.find((r) => r.key === regionKey) || REGIONS[0];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (!q) return;
    setShowSug(false);
    onSearch(q);
  };

  return (
    <header className="sticky top-0 z-40 flex h-14 w-full items-center justify-between gap-2 bg-[var(--yt-bg)] px-2 sm:gap-4 sm:px-4">
      {/* Left: Hamburger + Authentic YouTube Logo */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label="メニュー"
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-bg)] cursor-pointer"
        >
          <Menu className="h-5 w-5" strokeWidth={1.9} />
        </button>

        <button
          type="button"
          onClick={onGoHome}
          className="flex items-center gap-1.5 whitespace-nowrap py-1 pr-1 cursor-pointer"
          aria-label="ホーム"
        >
          <svg
            width="29"
            height="20"
            viewBox="0 0 29 20"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="shrink-0"
          >
            <path
              d="M27.97 3.12A3.51 3.51 0 0 0 25.5.64C23.31.05 14.5.05 14.5.05S5.69.05 3.5.64A3.51 3.51 0 0 0 1.03 3.12C.44 5.31.44 9.88.44 9.88s0 4.57.59 6.76a3.51 3.51 0 0 0 2.47 2.48c2.19.59 11 .59 11 .59s8.81 0 11-.59a3.51 3.51 0 0 0 2.47-2.48c.59-2.19.59-6.76.59-6.76s0-4.57-.59-6.76Z"
              fill="#FF0000"
            />
            <path d="M11.65 14.02V5.74L18.92 9.88l-7.27 4.14Z" fill="#FFFFFF" />
          </svg>
          <span className="hidden text-[19px] font-bold tracking-[-0.04em] text-[var(--yt-text)] sm:inline">
            YouTube
          </span>
          <span className="hidden -mt-2.5 text-[10px] font-normal text-[var(--yt-text-secondary)] sm:inline">
            {currentRegion.code}
          </span>
        </button>
      </div>

      {/* Center: Authentic YouTube Rounded Search Bar */}
      <div ref={searchBoxRef} className="relative mx-auto flex min-w-0 flex-1 max-w-[640px] items-center">
        <form onSubmit={handleSubmit} className="flex w-full items-center">
          <div className="flex h-10 flex-1 items-center rounded-l-full border border-[var(--yt-search-border)] bg-[var(--yt-search-bg)] pl-4 pr-2 focus-within:border-[#1c62b9]">
            <input
              type="text"
              value={input}
              onFocus={() => setShowSug(true)}
              onChange={(e) => {
                setInput(e.target.value);
                setShowSug(true);
              }}
              placeholder="検索"
              className="w-full min-w-0 bg-transparent text-[15px] text-[var(--yt-text)] placeholder-[var(--yt-text-muted)] outline-none"
              autoComplete="off"
              spellCheck={false}
            />
            {input && (
              <button
                type="button"
                onClick={() => {
                  setInput('');
                  setSuggestions([]);
                }}
                aria-label="クリア"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--yt-text-secondary)] hover:bg-[var(--yt-chip-bg)] hover:text-[var(--yt-text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            aria-label="検索"
            className="flex h-10 w-14 shrink-0 items-center justify-center rounded-r-full border border-l-0 border-[var(--yt-search-border)] bg-[var(--yt-search-btn)] text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] sm:w-16 cursor-pointer"
          >
            <Search className="h-5 w-5" strokeWidth={1.8} />
          </button>
        </form>

        {/* Live Suggestions Dropdown */}
        {showSug && suggestions.length > 0 && (
          <div className="absolute left-0 right-14 top-11 z-50 overflow-hidden rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] py-2 shadow-2xl sm:right-16">
            {suggestions.map((sug) => (
              <button
                key={sug}
                type="button"
                onClick={() => {
                  setInput(sug);
                  setShowSug(false);
                  onSearch(sug);
                }}
                className="flex w-full items-center gap-3 px-4 py-1.5 text-left text-sm text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-bg-hover)] cursor-pointer"
              >
                <Search className="h-4 w-4 shrink-0 text-[var(--yt-text-secondary)]" />
                <span className="truncate font-medium">{sug}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right: `see` Proxy button, GAS export, Theme & Region */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        <button
          type="button"
          onClick={onOpenNico}
          className={`hidden h-9 items-center justify-center rounded-full px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 sm:inline-flex cursor-pointer ${
            route === 'nico'
              ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
              : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
          }`}
          title="ニコニコ動画 (HLS + 独自API) を開く"
        >
          <span>ニコニコ</span>
        </button>

        <button
          type="button"
          onClick={onOpenPixiv}
          className={`hidden h-9 items-center justify-center rounded-full px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 md:inline-flex cursor-pointer ${
            route === 'pixiv'
              ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
              : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
          }`}
          title="pixiv イラストビューア (全年齢) を開く"
        >
          <span>pixiv</span>
        </button>

        <button
          type="button"
          onClick={onOpenSee}
          className={`inline-flex h-9 items-center justify-center rounded-full px-3.5 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            route === 'see'
              ? 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)]'
              : 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
          }`}
          title="Webビューア see を開く"
        >
          <span className="font-see-sm text-[15px] leading-none">see</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="テーマ切替"
          title={theme === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替'}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-bg)] cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
        </button>

        <div ref={regionRef} className="relative hidden sm:block">
          <button
            type="button"
            onClick={() => setRegionOpen((o) => !o)}
            aria-label="地域を選択"
            className="flex h-9 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-bg)] cursor-pointer"
          >
            <Globe className="h-4 w-4" />
            <span>{currentRegion.code}</span>
          </button>
          {regionOpen && (
            <div className="absolute right-0 top-11 z-50 w-36 overflow-hidden rounded-xl border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] py-1 shadow-xl">
              {REGIONS.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => {
                    onRegionChange(r.key);
                    setRegionOpen(false);
                  }}
                  className={`flex w-full items-center justify-between px-3.5 py-2 text-left text-xs transition-colors hover:bg-[var(--yt-bg-hover)] cursor-pointer ${
                    r.key === regionKey ? 'font-bold text-[var(--yt-text)]' : 'text-[var(--yt-text-secondary)]'
                  }`}
                >
                  <span>{r.label}</span>
                  <span className="font-mono-url text-[10px] opacity-70">{r.code}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
