import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Copy,
  EyeOff,
  Globe,
  Home,
  Lock,
  Plus,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import { DdgSearchResponse } from '../types/yt';
import { buildProxyUrl } from '../lib/xorCodec';

type TabMode = 'home' | 'search' | 'web' | 'reader';

interface SeeTab {
  id: string;
  title: string;
  input: string;
  mode: TabMode;
  query: string;
  currentUrl: string;
  page: number;
  history: { mode: TabMode; query: string; url: string; label: string }[];
  historyIdx: number;
}

interface SeeProxyViewProps {
  initialUrl?: string;
  onConsumeInitialUrl?: () => void;
  onOpenYouTubeHome?: () => void;
  onToast: (msg: string) => void;
}

interface ReaderData {
  title: string;
  url: string;
  paragraphs: string[];
}

interface QuickSite {
  id: 'ddg' | 'youtube' | 'wikipedia' | 'yahoo';
  name: string;
  url: string;
  code: string;
  desc: string;
}

const QUICK_SITES: QuickSite[] = [
  { id: 'ddg', name: 'DuckDuckGo', url: 'https://duckduckgo.com/', code: 'DD', desc: 'プライバシー検索' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', code: 'YT', desc: '動画ホームを開く' },
  { id: 'wikipedia', name: 'Wikipedia', url: 'https://ja.wikipedia.org/', code: 'WK', desc: 'フリー百科事典' },
  { id: 'yahoo', name: 'Yahooニュース', url: 'https://news.yahoo.co.jp/', code: 'YN', desc: '最新ニュース・速報' },
];

const CLOAK_OPTIONS = [
  { id: 'default', label: '標準 (解除)', title: 'YouTube & see' },
  { id: 'docs', label: 'Google ドキュメント', title: '無題のドキュメント - Google ドキュメント' },
  { id: 'classroom', label: 'Google Classroom', title: 'ホーム - Classroom' },
  { id: 'drive', label: 'Google ドライブ', title: 'マイドライブ - Google ドライブ' },
  { id: 'calc', label: '電卓', title: '電卓' },
];

function isLikelyUrl(raw: string): boolean {
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) return true;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(s) && !s.includes(' ');
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function createEmptyTab(): SeeTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: '新しいタブ',
    input: '',
    mode: 'home',
    query: '',
    currentUrl: '',
    page: 1,
    history: [],
    historyIdx: -1,
  };
}

async function fetchJsonWithProgress<T>(
  url: string,
  signal: AbortSignal,
  onProgress: (pct: number) => void,
): Promise<T> {
  onProgress(12);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;

  if (!res.body) {
    onProgress(82);
    const data = (await res.json()) as T;
    onProgress(100);
    return data;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      if (totalBytes > 0) {
        const ratio = Math.min(0.95, received / totalBytes);
        onProgress(Math.max(15, Math.round(15 + ratio * 80)));
      } else {
        const est = 15 + 78 * (1 - Math.exp(-received / 24000));
        onProgress(Math.round(Math.min(93, est)));
      }
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder('utf-8').decode(merged);
  const parsed = JSON.parse(text) as T;
  onProgress(100);
  return parsed;
}

export default function SeeProxyView({
  initialUrl = '',
  onConsumeInitialUrl,
  onOpenYouTubeHome,
  onToast,
}: SeeProxyViewProps) {
  const [tabs, setTabs] = useState<SeeTab[]>([createEmptyTab()]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [cloakId, setCloakId] = useState('default');
  const [cloakOpen, setCloakOpen] = useState(false);

  const [searchData, setSearchData] = useState<DdgSearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchReloadNonce, setSearchReloadNonce] = useState(0);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);

  const [readerData, setReaderData] = useState<ReaderData | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState('');

  const [frameKey, setFrameKey] = useState(0);
  const [frameLoading, setFrameLoading] = useState(false);
  const frameLoadStartRef = useRef<number>(0);

  // Determinate loading progress bar state (0–100)
  const [loadProgress, setLoadProgress] = useState(0);
  const [progressVisible, setProgressVisible] = useState(false);
  const progressTimerRef = useRef<number | null>(null);
  const progressHideRef = useRef<number | null>(null);

  // Predictive search suggestions state
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestOpen, setSuggestOpen] = useState<'none' | 'home' | 'omni'>('none');
  const [suggestIdx, setSuggestIdx] = useState(-1);
  const suggestCacheRef = useRef<Map<string, string[]>>(new Map());
  const suggestAbortRef = useRef<AbortController | null>(null);
  const suggestTimerRef = useRef<number | null>(null);

  const omniboxRef = useRef<HTMLInputElement | null>(null);
  const homeSearchRef = useRef<HTMLInputElement | null>(null);
  const homeSuggestBoxRef = useRef<HTMLDivElement | null>(null);
  const omniSuggestBoxRef = useRef<HTMLDivElement | null>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const isBusy = frameLoading || searchLoading || readerLoading;

  const clearProgressTimers = useCallback(() => {
    if (progressTimerRef.current !== null) {
      window.clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    if (progressHideRef.current !== null) {
      window.clearTimeout(progressHideRef.current);
      progressHideRef.current = null;
    }
  }, []);

  const startProgressRamp = useCallback(
    (startValue = 10, maxBeforeDone = 92) => {
      clearProgressTimers();
      setProgressVisible(true);
      setLoadProgress(startValue);
      const t0 = performance.now();
      progressTimerRef.current = window.setInterval(() => {
        const elapsed = performance.now() - t0;
        const pct = Math.min(
          maxBeforeDone,
          Math.round(startValue + (maxBeforeDone - startValue) * (1 - Math.exp(-elapsed / 1100))),
        );
        setLoadProgress((prev) => (pct > prev ? pct : prev));
      }, 90);
    },
    [clearProgressTimers],
  );

  const finishProgress = useCallback(() => {
    if (progressTimerRef.current !== null) {
      window.clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    setProgressVisible(true);
    setLoadProgress(100);
    if (progressHideRef.current !== null) window.clearTimeout(progressHideRef.current);
    progressHideRef.current = window.setTimeout(() => {
      setProgressVisible(false);
      setLoadProgress(0);
    }, 360);
  }, []);

  useEffect(() => {
    return () => {
      clearProgressTimers();
      if (suggestTimerRef.current !== null) window.clearTimeout(suggestTimerRef.current);
      suggestAbortRef.current?.abort();
    };
  }, [clearProgressTimers]);

  useEffect(() => {
    if (!activeTabId && tabs[0]) setActiveTabId(tabs[0].id);
  }, [activeTabId, tabs]);

  useEffect(() => {
    const cloak = CLOAK_OPTIONS.find((c) => c.id === cloakId) || CLOAK_OPTIONS[0];
    document.title = cloak.title;
  }, [cloakId]);

  // Close suggestion dropdown when clicking outside
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        homeSuggestBoxRef.current?.contains(target) ||
        omniSuggestBoxRef.current?.contains(target)
      ) {
        return;
      }
      setSuggestOpen('none');
      setSuggestIdx(-1);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Fetch DuckDuckGo predictive search suggestions with debounce
  const scheduleSuggestions = useCallback((raw: string, source: 'home' | 'omni') => {
    if (suggestTimerRef.current !== null) {
      window.clearTimeout(suggestTimerRef.current);
      suggestTimerRef.current = null;
    }
    suggestAbortRef.current?.abort();

    const q = raw.trim();
    if (!q || isLikelyUrl(q)) {
      setSuggestions([]);
      setSuggestOpen('none');
      setSuggestIdx(-1);
      return;
    }

    const cached = suggestCacheRef.current.get(q.toLowerCase());
    if (cached) {
      setSuggestions(cached);
      setSuggestOpen(cached.length > 0 ? source : 'none');
      setSuggestIdx(-1);
      return;
    }

    suggestTimerRef.current = window.setTimeout(() => {
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      fetch(`/api/see/suggest?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : { suggestions: [] }))
        .then((data: { suggestions?: string[] }) => {
          const list = Array.isArray(data?.suggestions) ? data.suggestions.slice(0, 8) : [];
          suggestCacheRef.current.set(q.toLowerCase(), list);
          if (suggestCacheRef.current.size > 80) {
            const firstKey = suggestCacheRef.current.keys().next().value;
            if (firstKey) suggestCacheRef.current.delete(firstKey);
          }
          setSuggestions(list);
          setSuggestOpen(list.length > 0 ? source : 'none');
          setSuggestIdx(-1);
        })
        .catch(() => {
          // Ignore aborted / transient suggestion errors
        });
    }, 120);
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl+K or '/' focuses omnibox, Escape closes menus
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCloakOpen(false);
        setSuggestOpen('none');
        setSuggestIdx(-1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        (activeTab?.mode === 'home' ? homeSearchRef.current : omniboxRef.current)?.focus();
        return;
      }
      if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        (activeTab?.mode === 'home' ? homeSearchRef.current : omniboxRef.current)?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab?.mode]);

  // Sync URL & title when user clicks links inside the proxied iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || typeof d !== 'object' || d.type !== 'SEE_NAV') return;
      const navUrl = typeof d.url === 'string' ? d.url : '';
      const navTitle = typeof d.title === 'string' ? d.title.trim() : '';
      if (!navUrl || !/^https?:\/\//i.test(navUrl)) return;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab?.id && t.mode === 'web'
            ? {
                ...t,
                currentUrl: navUrl,
                input: navUrl,
                title: navTitle || getHostname(navUrl),
              }
            : t,
        ),
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [activeTab?.id]);

  // Execute native DuckDuckGo search with real stream progress tracking
  useEffect(() => {
    if (!activeTab || activeTab.mode !== 'search' || !activeTab.query) return;
    const controller = new AbortController();
    let mounted = true;
    const t0 = performance.now();
    setSearchLoading(true);
    setLastLatencyMs(null);
    startProgressRamp(8, 86);

    fetchJsonWithProgress<DdgSearchResponse>(
      `/api/see/search?q=${encodeURIComponent(activeTab.query)}&page=${activeTab.page}`,
      controller.signal,
      (pct) => {
        if (!mounted) return;
        setLoadProgress((prev) => (pct > prev ? pct : prev));
      },
    )
      .then((json) => {
        if (!mounted) return;
        setSearchData(json);
        setLastLatencyMs(Math.round(performance.now() - t0));
      })
      .catch((err) => {
        if (!mounted || err?.name === 'AbortError') return;
        setSearchData({ query: activeTab.query, results: [], page: activeTab.page, hasNext: false });
      })
      .finally(() => {
        if (!mounted) return;
        setSearchLoading(false);
        finishProgress();
      });
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [activeTab?.mode, activeTab?.query, activeTab?.page, searchReloadNonce, startProgressRamp, finishProgress]);

  // Execute clean Reader view fetch with real stream progress tracking
  useEffect(() => {
    if (!activeTab || activeTab.mode !== 'reader' || !activeTab.currentUrl) return;
    const controller = new AbortController();
    let mounted = true;
    const t0 = performance.now();
    setReaderLoading(true);
    setReaderError('');
    setReaderData(null);
    setLastLatencyMs(null);
    startProgressRamp(8, 88);

    fetchJsonWithProgress<ReaderData>(
      `/api/see/reader?url=${encodeURIComponent(activeTab.currentUrl)}`,
      controller.signal,
      (pct) => {
        if (!mounted) return;
        setLoadProgress((prev) => (pct > prev ? pct : prev));
      },
    )
      .then((data) => {
        if (!mounted) return;
        setReaderData(data);
        setLastLatencyMs(Math.round(performance.now() - t0));
      })
      .catch((err) => {
        if (!mounted || err?.name === 'AbortError') return;
        setReaderError('リーダー表示の取得に失敗しました。標準表示をお試しください。');
      })
      .finally(() => {
        if (!mounted) return;
        setReaderLoading(false);
        finishProgress();
      });
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [activeTab?.mode, activeTab?.currentUrl, startProgressRamp, finishProgress]);

  const pushTabState = (
    tabId: string,
    next: { mode: TabMode; query?: string; url?: string; label: string; page?: number },
  ) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.id !== tabId) return tab;
        const entry = {
          mode: next.mode,
          query: next.query ?? '',
          url: next.url ?? '',
          label: next.label,
        };
        const history = [...tab.history.slice(0, tab.historyIdx + 1), entry];
        return {
          ...tab,
          title: next.label,
          input: next.mode === 'search' ? next.query || '' : next.url || '',
          mode: next.mode,
          query: next.query || '',
          currentUrl: next.url || '',
          page: next.page || 1,
          history,
          historyIdx: history.length - 1,
        };
      }),
    );
  };

  const openWebUrl = (url: string, viewMode: 'web' | 'reader' = 'web') => {
    setSuggestOpen('none');
    setSuggestIdx(-1);
    const host = getHostname(url);
    pushTabState(activeTab.id, { mode: viewMode, url, label: host });
    if (viewMode === 'web') {
      setFrameLoading(true);
      setLastLatencyMs(null);
      frameLoadStartRef.current = performance.now();
      startProgressRamp(12, 92);
      setFrameKey((k) => k + 1);
    }
  };

  const handleSubmitInput = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setSuggestOpen('none');
    setSuggestIdx(-1);
    suggestAbortRef.current?.abort();
    if (suggestTimerRef.current !== null) window.clearTimeout(suggestTimerRef.current);

    if (isLikelyUrl(trimmed)) {
      openWebUrl(normalizeUrl(trimmed), 'web');
    } else {
      pushTabState(activeTab.id, { mode: 'search', query: trimmed, label: trimmed, page: 1 });
    }
  };

  const handleInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    source: 'home' | 'omni',
  ) => {
    if (suggestOpen !== source || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSuggestIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && suggestIdx >= 0 && suggestions[suggestIdx]) {
      e.preventDefault();
      handleSubmitInput(suggestions[suggestIdx]);
    } else if (e.key === 'Escape') {
      setSuggestOpen('none');
      setSuggestIdx(-1);
    }
  };

  const handleQuickSiteClick = (site: QuickSite) => {
    setSuggestOpen('none');
    setSuggestIdx(-1);
    if (site.id === 'ddg') {
      if (activeTab.input.trim()) {
        handleSubmitInput(activeTab.input);
      } else {
        homeSearchRef.current?.focus();
        onToast('DuckDuckGo で検索キーワードを入力してください');
      }
      return;
    }
    if (site.id === 'youtube') {
      if (onOpenYouTubeHome) {
        onOpenYouTubeHome();
      } else {
        openWebUrl(site.url, 'web');
      }
      return;
    }
    openWebUrl(site.url, 'web');
  };

  useEffect(() => {
    if (initialUrl && activeTab) {
      openWebUrl(initialUrl, 'web');
      onConsumeInitialUrl?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl]);

  const handleBack = () => {
    setSuggestOpen('none');
    if (activeTab.historyIdx <= 0) {
      clearProgressTimers();
      setProgressVisible(false);
      setLoadProgress(0);
      setFrameLoading(false);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? { ...t, mode: 'home', title: '新しいタブ', input: '', historyIdx: -1 }
            : t,
        ),
      );
      setLastLatencyMs(null);
      return;
    }
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== activeTab.id) return t;
        const idx = t.historyIdx - 1;
        const h = t.history[idx];
        return {
          ...t,
          historyIdx: idx,
          mode: h.mode,
          query: h.query,
          currentUrl: h.url,
          input: h.mode === 'search' ? h.query : h.url,
          title: h.label,
        };
      }),
    );
  };

  const handleForward = () => {
    setSuggestOpen('none');
    if (activeTab.historyIdx >= activeTab.history.length - 1) return;
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== activeTab.id) return t;
        const idx = t.historyIdx + 1;
        const h = t.history[idx];
        return {
          ...t,
          historyIdx: idx,
          mode: h.mode,
          query: h.query,
          currentUrl: h.url,
          input: h.mode === 'search' ? h.query : h.url,
          title: h.label,
        };
      }),
    );
  };

  const handleGoHome = () => {
    clearProgressTimers();
    setProgressVisible(false);
    setLoadProgress(0);
    setLastLatencyMs(null);
    setFrameLoading(false);
    setSuggestOpen('none');
    setSuggestIdx(-1);
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? { ...t, mode: 'home', title: '新しいタブ', input: '', currentUrl: '', query: '' }
          : t,
      ),
    );
  };

  const handleAddTab = () => {
    const t = createEmptyTab();
    setTabs((prev) => [...prev, t]);
    setActiveTabId(t.id);
    setLastLatencyMs(null);
    setSuggestOpen('none');
    clearProgressTimers();
    setProgressVisible(false);
    setLoadProgress(0);
  };

  const handleCloseTab = (id: string) => {
    setTabs((prev) => {
      if (prev.length === 1) {
        const fresh = createEmptyTab();
        setActiveTabId(fresh.id);
        return [fresh];
      }
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id && next[next.length - 1]) setActiveTabId(next[next.length - 1].id);
      return next;
    });
  };

  const renderSuggestions = (source: 'home' | 'omni') => {
    if (suggestOpen !== source || suggestions.length === 0) return null;
    return (
      <div
        className={`absolute left-0 right-0 z-50 overflow-hidden rounded-2xl border border-black/[0.1] bg-white/95 py-1.5 shadow-[0_18px_48px_-14px_rgba(0,0,0,0.28)] backdrop-blur-2xl dark:border-white/[0.12] dark:bg-[#131318]/95 ${
          source === 'home' ? 'top-[calc(100%+8px)]' : 'top-[calc(100%+6px)]'
        }`}
      >
        {suggestions.map((item, idx) => {
          const active = idx === suggestIdx;
          return (
            <button
              key={`${item}-${idx}`}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSubmitInput(item);
              }}
              onMouseEnter={() => setSuggestIdx(idx)}
              className={`flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13.5px] font-light tracking-wide transition-colors cursor-pointer ${
                active
                  ? 'bg-zinc-900/[0.07] text-zinc-950 dark:bg-white/[0.1] dark:text-white'
                  : 'text-zinc-700 hover:bg-zinc-900/[0.04] dark:text-zinc-300 dark:hover:bg-white/[0.06]'
              }`}
            >
              <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <span className="truncate">{item}</span>
              <ArrowUpRight className="ml-auto h-3.5 w-3.5 shrink-0 text-zinc-400 opacity-50" />
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="font-proxy flex h-screen flex-col bg-[#fafafa] text-[#09090b] dark:bg-[#09090b] dark:text-[#f4f4f5]">
      {/* Elevated Glass Browser Chrome */}
      <div className="relative z-30 border-b border-black/[0.08] bg-white/80 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#0d0d10]/85">
        {/* Minimal Tab Strip */}
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3 pt-2">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                className={`group flex h-8 max-w-[210px] min-w-[120px] shrink-0 cursor-pointer items-center justify-between gap-2 rounded-t-lg border border-b-0 px-3 text-[11.5px] tracking-wide transition-all ${
                  isActive
                    ? 'border-black/[0.1] bg-[#f4f4f5] font-medium text-[#09090b] dark:border-white/[0.12] dark:bg-[#18181c] dark:text-white'
                    : 'border-transparent font-light text-zinc-500 hover:bg-black/[0.04] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.05] dark:hover:text-zinc-100'
                }`}
              >
                <span className="truncate">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(tab.id);
                  }}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full opacity-50 transition-opacity hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15 cursor-pointer"
                  aria-label="タブを閉じる"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={handleAddTab}
            className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.08] dark:hover:text-white cursor-pointer"
            aria-label="新しいタブ"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          {onOpenYouTubeHome && (
            <button
              type="button"
              onClick={onOpenYouTubeHome}
              className="ml-auto mb-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium tracking-wide text-zinc-500 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.08] dark:hover:text-white cursor-pointer"
              title="YouTube に戻る"
            >
              <ArrowLeft className="h-3 w-3" />
              <span>YouTube</span>
            </button>
          )}
        </div>

        {/* Omnibox Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-black/[0.06] bg-[#f4f4f5]/90 px-3 py-2 dark:border-white/[0.06] dark:bg-[#18181c]/95">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={activeTab.mode === 'home'}
              onClick={handleBack}
              aria-label="戻る"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-700 transition-colors hover:bg-black/[0.06] disabled:opacity-25 dark:text-zinc-300 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={activeTab.historyIdx >= activeTab.history.length - 1}
              onClick={handleForward}
              aria-label="進む"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-700 transition-colors hover:bg-black/[0.06] disabled:opacity-25 dark:text-zinc-300 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeTab.mode === 'web') {
                  setFrameLoading(true);
                  setLastLatencyMs(null);
                  frameLoadStartRef.current = performance.now();
                  startProgressRamp(12, 92);
                  setFrameKey((k) => k + 1);
                } else if (activeTab.mode === 'search') {
                  setSearchReloadNonce((n) => n + 1);
                }
              }}
              aria-label="再読み込み"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-700 transition-colors hover:bg-black/[0.06] dark:text-zinc-300 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <RotateCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleGoHome}
              aria-label="ホーム"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-700 transition-colors hover:bg-black/[0.06] dark:text-zinc-300 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <Home className="h-4 w-4" />
            </button>
          </div>

          {/* Omnibox with Predictive Suggestions */}
          <div ref={omniSuggestBoxRef} className="relative flex min-w-[200px] flex-1 items-center">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSubmitInput(activeTab.input);
              }}
              className="flex w-full items-center"
            >
              <div className="flex h-9 w-full items-center gap-2 rounded-xl border border-black/[0.1] bg-white px-3 shadow-sm transition-all focus-within:border-zinc-900 focus-within:ring-2 focus-within:ring-zinc-900/10 dark:border-white/[0.1] dark:bg-[#0d0d10] dark:focus-within:border-white/40 dark:focus-within:ring-white/10">
                {activeTab.mode === 'web' || activeTab.mode === 'reader' ? (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
                ) : (
                  <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
                )}
                <input
                  ref={omniboxRef}
                  type="text"
                  value={activeTab.input}
                  onFocus={() => {
                    if (activeTab.input.trim() && !isLikelyUrl(activeTab.input)) {
                      scheduleSuggestions(activeTab.input, 'omni');
                    }
                  }}
                  onKeyDown={(e) => handleInputKeyDown(e, 'omni')}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTabs((prev) =>
                      prev.map((t) => (t.id === activeTab.id ? { ...t, input: val } : t)),
                    );
                    scheduleSuggestions(val, 'omni');
                  }}
                  placeholder="DuckDuckGo で検索、または URL を入力..."
                  className="w-full min-w-0 bg-transparent text-[13px] font-light tracking-wide text-zinc-900 placeholder-zinc-400 outline-none dark:text-zinc-100 dark:placeholder-zinc-500"
                  autoComplete="off"
                  spellCheck={false}
                />
                {activeTab.input ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTabs((prev) =>
                        prev.map((t) => (t.id === activeTab.id ? { ...t, input: '' } : t)),
                      );
                      setSuggestions([]);
                      setSuggestOpen('none');
                      setSuggestIdx(-1);
                    }}
                    className="text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <kbd className="hidden rounded border border-black/[0.1] px-1.5 py-0.5 font-mono-url text-[10px] text-zinc-400 sm:inline dark:border-white/[0.12] dark:text-zinc-500">
                    ⌘K
                  </kbd>
                )}
              </div>
            </form>
            {renderSuggestions('omni')}
          </div>

          {/* Active Progress % Readout or Measured Latency */}
          {progressVisible && isBusy ? (
            <span className="font-mono-url text-[11px] font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
              {loadProgress}%
            </span>
          ) : (
            lastLatencyMs !== null &&
            activeTab.mode !== 'home' && (
              <span className="hidden font-mono-url text-[11px] tabular-nums text-zinc-500 md:inline dark:text-zinc-400">
                {lastLatencyMs}ms
              </span>
            )
          )}

          {/* View Mode Switcher for Opened Pages */}
          {(activeTab.mode === 'web' || activeTab.mode === 'reader') && (
            <div className="flex items-center gap-1 rounded-xl border border-black/[0.08] bg-white/70 p-0.5 dark:border-white/[0.08] dark:bg-[#0d0d10]/80">
              <button
                type="button"
                onClick={() => openWebUrl(activeTab.currentUrl, 'web')}
                className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium tracking-wide transition-colors cursor-pointer ${
                  activeTab.mode === 'web'
                    ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                <span>標準</span>
              </button>
              <button
                type="button"
                onClick={() => openWebUrl(activeTab.currentUrl, 'reader')}
                className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium tracking-wide transition-colors cursor-pointer ${
                  activeTab.mode === 'reader'
                    ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>リーダー</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(activeTab.currentUrl);
                    onToast('URLをコピーしました');
                  } catch {
                    onToast(activeTab.currentUrl);
                  }
                }}
                aria-label="URLをコピー"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-600 hover:bg-black/[0.06] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.08] dark:hover:text-white cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Tab Cloak */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setCloakOpen((o) => !o)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium tracking-wide transition-colors cursor-pointer ${
                cloakId !== 'default'
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                  : 'border-black/[0.08] bg-white/70 text-zinc-700 hover:bg-white dark:border-white/[0.08] dark:bg-[#0d0d10]/80 dark:text-zinc-300 dark:hover:bg-white/[0.08]'
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">タブ偽装</span>
            </button>
            {cloakOpen && (
              <div className="absolute right-0 top-10 z-50 w-52 overflow-hidden rounded-xl border border-black/[0.1] bg-white/95 py-1 shadow-2xl backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#141418]/95">
                {CLOAK_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setCloakId(opt.id);
                      setCloakOpen(false);
                      onToast(`タブ表示: ${opt.label}`);
                    }}
                    className={`flex w-full items-center px-3.5 py-2 text-left text-xs transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.07] cursor-pointer ${
                      cloakId === opt.id
                        ? 'font-semibold text-zinc-950 dark:text-white'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Determinate Loading Progress Bar */}
        <div
          className={`h-[3px] w-full overflow-hidden bg-black/[0.05] transition-opacity duration-200 dark:bg-white/[0.06] ${
            progressVisible ? 'opacity-100' : 'opacity-0'
          }`}
          role="progressbar"
          aria-valuenow={loadProgress}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full bg-gradient-to-r from-zinc-500 via-zinc-900 to-zinc-700 transition-all duration-150 ease-out dark:from-zinc-400 dark:via-white dark:to-zinc-300"
            style={{ width: `${loadProgress}%` }}
          />
        </div>
      </div>

      {/* Home Canvas — Editorial Minimal Glass */}
      {activeTab.mode === 'home' && (
        <div className="yt-scrollbar relative flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-12">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_62%_46%_at_50%_20%,rgba(120,120,145,0.14),transparent_70%)] dark:bg-[radial-gradient(ellipse_55%_42%_at_50%_20%,rgba(255,255,255,0.085),transparent_68%)]" />

          <div className="relative z-10 flex w-full max-w-[740px] flex-col items-center">
            <h1 className="font-see select-none bg-gradient-to-b from-zinc-950 via-zinc-700 to-zinc-400 bg-clip-text text-[clamp(5.6rem,17.5vw,10.2rem)] leading-[0.88] text-transparent drop-shadow-[0_14px_30px_rgba(0,0,0,0.08)] dark:from-white dark:via-zinc-100 dark:to-zinc-500 dark:drop-shadow-[0_0_32px_rgba(255,255,255,0.16)]">
              see
            </h1>
            <div className="mt-5 flex items-center gap-3 text-[10.5px] font-light tracking-[0.34em] text-zinc-500 uppercase dark:text-zinc-400">
              <span className="h-px w-8 bg-gradient-to-r from-transparent to-zinc-400/70 dark:to-zinc-500/70" />
              <span>DuckDuckGo · Web Viewer</span>
              <span className="h-px w-8 bg-gradient-to-l from-transparent to-zinc-400/70 dark:to-zinc-500/70" />
            </div>

            {/* Primary Search Input with Predictive Suggestions */}
            <div ref={homeSuggestBoxRef} className="relative mt-9 w-full max-w-[600px]">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSubmitInput(activeTab.input);
                }}
              >
                <div className="flex h-14 items-center gap-3 rounded-2xl border border-black/[0.1] bg-white/90 px-4 shadow-[0_12px_40px_-16px_rgba(0,0,0,0.18)] backdrop-blur-xl transition-all focus-within:border-zinc-900 focus-within:ring-4 focus-within:ring-zinc-900/[0.06] dark:border-white/[0.12] dark:bg-[#141418]/90 dark:shadow-[0_20px_60px_-20px_rgba(0,0,0,0.8)] dark:focus-within:border-white/35 dark:focus-within:ring-white/[0.06]">
                  <Search className="h-[18px] w-[18px] shrink-0 text-zinc-400" />
                  <input
                    ref={homeSearchRef}
                    type="text"
                    value={activeTab.input}
                    onFocus={() => {
                      if (activeTab.input.trim() && !isLikelyUrl(activeTab.input)) {
                        scheduleSuggestions(activeTab.input, 'home');
                      }
                    }}
                    onKeyDown={(e) => handleInputKeyDown(e, 'home')}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTabs((prev) =>
                        prev.map((t) => (t.id === activeTab.id ? { ...t, input: val } : t)),
                      );
                      scheduleSuggestions(val, 'home');
                    }}
                    placeholder="DuckDuckGo で検索、または URL を入力"
                    className="w-full min-w-0 bg-transparent text-[15px] font-light tracking-wide text-zinc-900 placeholder-zinc-400 outline-none dark:text-white dark:placeholder-zinc-500"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-4 text-xs font-medium tracking-wider text-white transition-transform hover:scale-[1.02] active:scale-[0.98] dark:bg-white dark:text-zinc-950 cursor-pointer"
                  >
                    <span>検索</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
              {renderSuggestions('home')}
            </div>

            {/* 4 Bookmarks: DuckDuckGo / YouTube / Wikipedia / Yahooニュース */}
            <div className="mt-10 grid w-full max-w-[600px] grid-cols-2 gap-3 sm:grid-cols-4">
              {QUICK_SITES.map((site) => (
                <button
                  key={site.id}
                  type="button"
                  onClick={() => handleQuickSiteClick(site)}
                  className="group relative flex flex-col justify-between rounded-2xl border border-black/[0.08] bg-white/75 p-4 text-left backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 hover:border-black/[0.22] hover:bg-white dark:border-white/[0.09] dark:bg-white/[0.035] dark:hover:border-white/[0.24] dark:hover:bg-white/[0.075] cursor-pointer"
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="font-see-sm flex h-10 w-10 items-center justify-center rounded-xl border border-black/[0.08] bg-zinc-100 text-[13px] tracking-[0.06em] text-zinc-900 transition-colors group-hover:bg-zinc-900 group-hover:text-white dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-white dark:group-hover:bg-white dark:group-hover:text-zinc-950">
                      {site.code}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
                  </div>
                  <div className="mt-3.5 min-w-0">
                    <div className="truncate text-[13px] font-medium tracking-wide text-zinc-900 dark:text-zinc-100">
                      {site.name}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] font-light text-zinc-500 dark:text-zinc-400">
                      {site.desc}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Native Rich DuckDuckGo Search Results */}
      {activeTab.mode === 'search' && (
        <div className="yt-scrollbar flex-1 overflow-y-auto px-4 py-7 sm:px-8">
          <div className="mx-auto max-w-[780px]">
            <div className="mb-6 flex items-baseline justify-between border-b border-black/[0.08] pb-3.5 dark:border-white/[0.08]">
              <div className="flex items-baseline gap-3">
                <span className="font-see-sm text-2xl text-zinc-900 dark:text-white">see</span>
                <span className="text-xs font-light tracking-wide text-zinc-500 dark:text-zinc-400">
                  「{activeTab.query}」の検索結果
                </span>
              </div>
              {progressVisible && searchLoading ? (
                <span className="font-mono-url text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  読み込み中 {loadProgress}%
                </span>
              ) : (
                lastLatencyMs !== null && (
                  <span className="font-mono-url text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                    {lastLatencyMs}ms
                  </span>
                )
              )}
            </div>

            {searchLoading ? (
              <div className="space-y-6">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="space-y-2 yt-skeleton">
                    <div className="h-3 w-40 rounded bg-zinc-200 dark:bg-white/[0.08]" />
                    <div className="h-5 w-3/4 rounded bg-zinc-200 dark:bg-white/[0.08]" />
                    <div className="h-3 w-full rounded bg-zinc-200 dark:bg-white/[0.08]" />
                  </div>
                ))}
              </div>
            ) : !searchData || searchData.results.length === 0 ? (
              <div className="rounded-2xl border border-black/[0.08] bg-white p-10 text-center dark:border-white/[0.08] dark:bg-white/[0.03]">
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  検索結果が見つかりませんでした。
                </p>
                <p className="mt-1.5 text-xs font-light text-zinc-500 dark:text-zinc-400">
                  別のキーワードで試すか、URLを直接入力してください。
                </p>
              </div>
            ) : (
              <>
                {searchData.instantAbstract && (
                  <div className="mb-7 rounded-2xl border border-black/[0.09] bg-white p-5 shadow-sm dark:border-white/[0.1] dark:bg-white/[0.04]">
                    <h2 className="text-[15.5px] font-medium tracking-wide text-zinc-950 dark:text-white">
                      {searchData.instantTitle}
                    </h2>
                    <p className="mt-2 text-[13.5px] font-light leading-[1.75] text-zinc-700 dark:text-zinc-300">
                      {searchData.instantAbstract}
                    </p>
                    {searchData.instantUrl && (
                      <button
                        type="button"
                        onClick={() => openWebUrl(searchData.instantUrl!, 'reader')}
                        className="mt-3 text-xs font-medium tracking-wide text-zinc-900 underline underline-offset-4 hover:opacity-75 dark:text-white cursor-pointer"
                      >
                        リーダー表示で読む
                      </button>
                    )}
                  </div>
                )}

                <div className="space-y-6">
                  {searchData.results.map((item) => (
                    <article
                      key={item.url}
                      className="group -mx-2.5 rounded-2xl border border-transparent p-2.5 transition-colors hover:border-black/[0.06] hover:bg-black/[0.02] dark:hover:border-white/[0.06] dark:hover:bg-white/[0.03]"
                    >
                      <div className="flex items-center gap-2 font-mono-url text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="truncate">{item.domain}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openWebUrl(item.url, 'web')}
                        className="mt-0.5 block text-left text-[16.5px] font-medium leading-snug tracking-wide text-zinc-950 decoration-zinc-400 underline-offset-4 transition-colors group-hover:underline dark:text-white dark:decoration-zinc-500 cursor-pointer"
                      >
                        {item.title}
                      </button>
                      {item.snippet && (
                        <p className="mt-1.5 text-[13px] font-light leading-[1.68] text-zinc-600 dark:text-zinc-400">
                          {item.snippet}
                        </p>
                      )}
                      <div className="mt-2 flex items-center gap-2.5 text-[11.5px]">
                        <button
                          type="button"
                          onClick={() => openWebUrl(item.url, 'web')}
                          className="font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white cursor-pointer"
                        >
                          標準表示
                        </button>
                        <span className="text-zinc-300 dark:text-zinc-600">·</span>
                        <button
                          type="button"
                          onClick={() => openWebUrl(item.url, 'reader')}
                          className="font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white cursor-pointer"
                        >
                          リーダー表示
                        </button>
                      </div>
                    </article>
                  ))}
                </div>

                <div className="mt-10 flex items-center justify-center gap-3">
                  {activeTab.page > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.id === activeTab.id ? { ...t, page: Math.max(1, t.page - 1) } : t,
                          ),
                        )
                      }
                      className="rounded-xl border border-black/[0.1] bg-white px-5 py-2 text-xs font-medium tracking-wide text-zinc-900 hover:bg-zinc-100 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-white dark:hover:bg-white/[0.12] cursor-pointer"
                    >
                      前のページ
                    </button>
                  )}
                  {searchData.hasNext && (
                    <button
                      type="button"
                      onClick={() =>
                        setTabs((prev) =>
                          prev.map((t) => (t.id === activeTab.id ? { ...t, page: t.page + 1 } : t)),
                        )
                      }
                      className="rounded-xl bg-zinc-900 px-5 py-2 text-xs font-medium tracking-wide text-white hover:opacity-90 dark:bg-white dark:text-zinc-950 cursor-pointer"
                    >
                      次のページ
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Full Proxied Web View */}
      {activeTab.mode === 'web' && activeTab.currentUrl && (
        <div className="relative flex-1 bg-white">
          <iframe
            key={`${activeTab.id}-${frameKey}-${activeTab.currentUrl}`}
            src={buildProxyUrl(activeTab.currentUrl, false)}
            title="see web viewport"
            sandbox="allow-scripts allow-forms allow-popups"
            onLoad={() => {
              setFrameLoading(false);
              finishProgress();
              if (frameLoadStartRef.current > 0) {
                setLastLatencyMs(Math.round(performance.now() - frameLoadStartRef.current));
              }
            }}
            className="h-full w-full border-0"
          />
        </div>
      )}

      {/* Ultra-Clean Reader View */}
      {activeTab.mode === 'reader' && (
        <div className="yt-scrollbar flex-1 overflow-y-auto px-4 py-10 sm:px-8">
          <div className="mx-auto max-w-[700px]">
            {readerLoading ? (
              <div className="space-y-4 yt-skeleton">
                <div className="h-8 w-3/4 rounded bg-zinc-200 dark:bg-white/[0.08]" />
                <div className="h-4 w-full rounded bg-zinc-200 dark:bg-white/[0.08]" />
                <div className="h-4 w-5/6 rounded bg-zinc-200 dark:bg-white/[0.08]" />
                <div className="h-4 w-11/12 rounded bg-zinc-200 dark:bg-white/[0.08]" />
              </div>
            ) : readerError ? (
              <div className="rounded-2xl border border-black/[0.08] bg-white p-8 text-center dark:border-white/[0.08] dark:bg-white/[0.03]">
                <p className="text-sm text-zinc-800 dark:text-zinc-200">{readerError}</p>
                <button
                  type="button"
                  onClick={() => openWebUrl(activeTab.currentUrl, 'web')}
                  className="mt-4 rounded-xl bg-zinc-900 px-5 py-2 text-xs font-medium tracking-wide text-white dark:bg-white dark:text-zinc-950 cursor-pointer"
                >
                  標準表示に切り替える
                </button>
              </div>
            ) : readerData ? (
              <article>
                <h1 className="text-2xl font-medium leading-tight tracking-wide text-zinc-950 sm:text-3xl dark:text-white">
                  {readerData.title}
                </h1>
                <div className="mt-2 truncate font-mono-url text-xs text-zinc-500 dark:text-zinc-400">
                  {readerData.url}
                </div>
                <hr className="my-6 border-black/[0.08] dark:border-white/[0.08]" />
                <div className="space-y-5 text-[15px] font-light leading-[1.9] text-zinc-800 dark:text-zinc-200">
                  {readerData.paragraphs.length > 0 ? (
                    readerData.paragraphs.map((p, idx) => <p key={idx}>{p}</p>)
                  ) : (
                    <p className="text-zinc-500 dark:text-zinc-400">
                      本文を抽出できませんでした。上部の「標準」に切り替えてご覧ください。
                    </p>
                  )}
                </div>
              </article>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
