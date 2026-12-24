import { useState } from 'react';
import { RegionKey, VideoCard } from '../types/yt';
import { prefetchStream } from '../lib/ytClient';

interface VideoCardItemProps {
  video: VideoCard;
  layout?: 'grid' | 'row';
  showChannel?: boolean;
  regionKey?: RegionKey;
  onOpenVideo: (videoId: string) => void;
  onOpenChannel: (channelId: string) => void;
}

export default function VideoCardItem({
  video,
  layout = 'grid',
  showChannel = true,
  regionKey = 'JP|ja',
  onOpenVideo,
  onOpenChannel,
}: VideoCardItemProps) {
  const [imgErr, setImgErr] = useState(false);
  const [avErr, setAvErr] = useState(false);

  const fallbackThumb = `https://i.ytimg.com/vi/${encodeURIComponent(video.videoId)}/hqdefault.jpg`;
  const thumbSrc = imgErr ? fallbackThumb : video.thumbnail || fallbackThumb;

  if (layout === 'row') {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpenVideo(video.videoId)}
        onMouseEnter={() => prefetchStream(video.videoId, regionKey)}
        onKeyDown={(e) => e.key === 'Enter' && onOpenVideo(video.videoId)}
        className="group flex cursor-pointer gap-2 rounded-lg text-left transition-colors"
      >
        <div className="relative h-[94px] w-[168px] shrink-0 overflow-hidden rounded-lg bg-[var(--yt-bg-elevated)]">
          <img
            src={thumbSrc}
            alt={video.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => !imgErr && setImgErr(true)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
          />
          {video.isLive ? (
            <span className="absolute bottom-1 right-1 rounded bg-[#cc0000] px-1.5 py-0.5 text-[10px] font-bold text-white">
              ライブ
            </span>
          ) : video.duration ? (
            <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
              {video.duration}
            </span>
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[14px] font-medium leading-[1.35] text-[var(--yt-text)]">
            {video.title}
          </h3>
          {showChannel && (
            <button
              type="button"
              onClick={(e) => {
                if (!video.channelId) return;
                e.stopPropagation();
                onOpenChannel(video.channelId);
              }}
              className="mt-1 block max-w-full truncate text-[12px] text-[var(--yt-text-secondary)] hover:text-[var(--yt-text)] cursor-pointer"
            >
              {video.channelName}
            </button>
          )}
          <div className="mt-0.5 truncate text-[12px] tabular-nums text-[var(--yt-text-secondary)]">
            {[video.views, video.published].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpenVideo(video.videoId)}
      onMouseEnter={() => prefetchStream(video.videoId, regionKey)}
      onKeyDown={(e) => e.key === 'Enter' && onOpenVideo(video.videoId)}
      className="group flex cursor-pointer flex-col text-left"
    >
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[var(--yt-bg-elevated)]">
        <img
          src={thumbSrc}
          alt={video.title}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => !imgErr && setImgErr(true)}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
        {video.isLive ? (
          <span className="absolute bottom-1.5 right-1.5 rounded bg-[#cc0000] px-1.5 py-0.5 text-[11px] font-bold text-white">
            ライブ
          </span>
        ) : video.duration ? (
          <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[12px] font-medium tabular-nums text-white">
            {video.duration}
          </span>
        ) : null}
      </div>

      <div className="mt-3 flex gap-3">
        {showChannel && (
          <button
            type="button"
            onClick={(e) => {
              if (!video.channelId) return;
              e.stopPropagation();
              onOpenChannel(video.channelId);
            }}
            className="h-9 w-9 shrink-0 overflow-hidden rounded-full bg-[var(--yt-bg-elevated)] cursor-pointer"
            aria-label={video.channelName}
          >
            {video.channelAvatar && !avErr ? (
              <img
                src={video.channelAvatar}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setAvErr(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-xs font-bold text-[var(--yt-text-secondary)]">
                {(video.channelName || 'Y').slice(0, 1).toUpperCase()}
              </span>
            )}
          </button>
        )}

        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[15px] font-semibold leading-[1.35] text-[var(--yt-text)]">
            {video.title}
          </h3>
          {showChannel && (
            <button
              type="button"
              onClick={(e) => {
                if (!video.channelId) return;
                e.stopPropagation();
                onOpenChannel(video.channelId);
              }}
              className="mt-1 block max-w-full truncate text-[13px] text-[var(--yt-text-secondary)] transition-colors hover:text-[var(--yt-text)] cursor-pointer"
            >
              {video.channelName}
            </button>
          )}
          <div className="truncate text-[13px] tabular-nums text-[var(--yt-text-secondary)]">
            {[video.views, video.published].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
    </div>
  );
}
