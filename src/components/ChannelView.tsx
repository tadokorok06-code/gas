import { useEffect, useState } from 'react';
import { ChannelData, RegionKey } from '../types/yt';
import { fetchChannel } from '../lib/ytClient';
import { getSubscribedChannels, toggleSubscribe } from '../lib/storage';
import VideoCardItem from './VideoCardItem';

interface ChannelViewProps {
  channelId: string;
  regionKey: RegionKey;
  onOpenVideo: (videoId: string) => void;
  onOpenChannel: (channelId: string) => void;
  onToast: (msg: string) => void;
}

export default function ChannelView({
  channelId,
  regionKey,
  onOpenVideo,
  onOpenChannel,
  onToast,
}: ChannelViewProps) {
  const [data, setData] = useState<ChannelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeParams, setActiveParams] = useState('EgZ2aWRlb3PyBgQKAjoA');
  const [moreLoading, setMoreLoading] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [subscribed, setSubscribed] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setSubscribed(getSubscribedChannels().includes(channelId));
    fetchChannel(channelId, regionKey, activeParams)
      .then((res) => {
        if (!active) return;
        setData(res);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setData(null);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [channelId, regionKey, activeParams]);

  const handleLoadMore = async () => {
    if (!data?.nextToken || moreLoading) return;
    setMoreLoading(true);
    try {
      const more = await fetchChannel('', regionKey, '', data.nextToken);
      setData((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.videos.map((v) => v.videoId));
        return {
          ...prev,
          videos: [...prev.videos, ...more.videos.filter((v) => !seen.has(v.videoId))],
          nextToken: more.nextToken && more.nextToken !== prev.nextToken ? more.nextToken : '',
        };
      });
    } finally {
      setMoreLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-[1284px] px-4 py-6">
        <div className="h-36 w-full rounded-xl bg-[var(--yt-bg-elevated)] yt-skeleton sm:h-48" />
        <div className="mt-5 flex items-center gap-5 yt-skeleton">
          <div className="h-20 w-20 rounded-full bg-[var(--yt-bg-elevated)] sm:h-32 sm:w-32" />
          <div className="space-y-3">
            <div className="h-6 w-52 rounded bg-[var(--yt-bg-elevated)]" />
            <div className="h-4 w-72 rounded bg-[var(--yt-bg-elevated)]" />
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto max-w-[1284px] px-4 py-16 text-center text-sm text-[var(--yt-text-secondary)]">
        チャンネル情報を取得できませんでした。
      </div>
    );
  }

  const { info } = data;

  return (
    <div className="mx-auto max-w-[1284px] px-3 pb-16 pt-2 sm:px-6">
      {info.banner && (
        <div className="h-32 w-full overflow-hidden rounded-xl bg-[var(--yt-bg-elevated)] sm:h-48">
          <img
            src={info.banner}
            alt={info.title}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        </div>
      )}

      <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
        <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full bg-[var(--yt-bg-elevated)] sm:h-36 sm:w-36">
          {info.avatar ? (
            <img
              src={info.avatar}
              alt={info.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-3xl font-bold text-[var(--yt-text-secondary)]">
              {info.title.slice(0, 1).toUpperCase()}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-[var(--yt-text)] sm:text-4xl">{info.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[14px] text-[var(--yt-text-secondary)]">
            {info.handle && <span className="font-medium text-[var(--yt-text)]">{info.handle}</span>}
            {info.subscribers && (
              <>
                <span>·</span>
                <span>{info.subscribers}</span>
              </>
            )}
            {info.videoCount && (
              <>
                <span>·</span>
                <span>{info.videoCount}</span>
              </>
            )}
          </div>
          {info.description && (
            <div className="mt-2 max-w-2xl">
              <p className={`text-[13px] text-[var(--yt-text-secondary)] ${descOpen ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>
                {info.description}
              </p>
              <button
                type="button"
                onClick={() => setDescOpen((o) => !o)}
                className="mt-1 text-[13px] font-semibold text-[var(--yt-text)] cursor-pointer"
              >
                {descOpen ? '閉じる' : '...もっと見る'}
              </button>
            </div>
          )}
          <div className="mt-4">
            <button
              type="button"
              onClick={() => {
                const next = toggleSubscribe(channelId);
                setSubscribed(next);
                onToast(next ? 'チャンネル登録しました' : '登録を解除しました');
              }}
              className={`h-9 rounded-full px-5 text-[13px] font-semibold transition-colors cursor-pointer ${
                subscribed
                  ? 'bg-[var(--yt-chip-bg)] text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)]'
                  : 'bg-[var(--yt-bg-active)] text-[var(--yt-bg-active-text)] hover:opacity-90'
              }`}
            >
              {subscribed ? '登録済み' : 'チャンネル登録'}
            </button>
          </div>
        </div>
      </div>

      {/* Authentic Channel Tabs */}
      {info.tabs.length > 0 && (
        <div className="no-scrollbar mt-6 flex items-center gap-6 overflow-x-auto border-b border-[var(--yt-border)]">
          {info.tabs.map((tab) => {
            const active = tab.selected || (info.activeParams && tab.params === info.activeParams);
            return (
              <button
                key={`${tab.title}-${tab.params}`}
                type="button"
                onClick={() => setActiveParams(tab.params)}
                className={`relative whitespace-nowrap pb-3 text-[15px] font-semibold transition-colors cursor-pointer ${
                  active ? 'text-[var(--yt-text)]' : 'text-[var(--yt-text-secondary)] hover:text-[var(--yt-text)]'
                }`}
              >
                {tab.title}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--yt-text)]" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Video Grid */}
      {data.videos.length === 0 ? (
        <p className="py-12 text-center text-sm text-[var(--yt-text-secondary)]">
          このタブに表示できる動画はありません。
        </p>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {data.videos.map((v) => (
            <VideoCardItem
              key={v.videoId}
              video={v}
              showChannel={false}
              onOpenVideo={onOpenVideo}
              onOpenChannel={onOpenChannel}
            />
          ))}
        </div>
      )}

      {data.nextToken && (
        <div className="mt-10 flex justify-center">
          <button
            type="button"
            disabled={moreLoading}
            onClick={handleLoadMore}
            className="rounded-full bg-[var(--yt-chip-bg)] px-6 py-2.5 text-sm font-semibold text-[var(--yt-text)] hover:bg-[var(--yt-chip-hover)] disabled:opacity-50 cursor-pointer"
          >
            {moreLoading ? '読み込み中...' : '動画をさらに表示'}
          </button>
        </div>
      )}
    </div>
  );
}
