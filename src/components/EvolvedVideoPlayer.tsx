import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { RefreshCw } from 'lucide-react';
import { StreamInfo, StreamTrack } from '../types/yt';

interface EvolvedVideoPlayerProps {
  videoId: string;
  title: string;
  streamInfo: StreamInfo | null;
  loading: boolean;
  onReload: () => void;
  autoPlay?: boolean;
  compact?: boolean;
  loop?: boolean;
  muted?: boolean;
  onEnded?: () => void;
  className?: string;
}

function supportsNativeHls(videoEl: HTMLVideoElement): boolean {
  try {
    return videoEl.canPlayType('application/vnd.apple.mpegurl') !== '';
  } catch {
    return false;
  }
}

export default function EvolvedVideoPlayer({
  videoId,
  title,
  streamInfo,
  loading,
  onReload,
  autoPlay = true,
  compact = false,
  loop = false,
  muted = false,
  onEnded,
  className = '',
}: EvolvedVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const startTimeRef = useRef<number>(0);
  const startedOnceRef = useRef<boolean>(false);

  const [hlsLevels, setHlsLevels] = useState<{ index: number; label: string }[]>([]);
  const [activeHlsLevel, setActiveHlsLevel] = useState<number>(-1);
  const [manifestAttempt, setManifestAttempt] = useState<number>(0);
  const [fallbackIdx, setFallbackIdx] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [startupMs, setStartupMs] = useState<number | null>(null);
  const [activeAudioUrl, setActiveAudioUrl] = useState<string>('');
  const [useProxiedFallback, setUseProxiedFallback] = useState<boolean>(false);
  const [isUsingFallback, setIsUsingFallback] = useState<boolean>(false);
  const [hasFrame, setHasFrame] = useState<boolean>(false);
  const [useEmbedFallback, setUseEmbedFallback] = useState<boolean>(false);

  const thumbUrl = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;

  const destroyHls = () => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore
      }
      hlsRef.current = null;
    }
  };

  const stopAllMedia = () => {
    destroyHls();
    [videoRef.current, audioRef.current].forEach((el) => {
      if (!el) return;
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // ignore
      }
    });
    setActiveAudioUrl('');
  };

  const tryInstantPlay = (el: HTMLMediaElement | null) => {
    if (!el || !autoPlay) return;
    if (!el.paused && el.readyState >= 2) return;
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (!el.muted) {
          el.muted = true;
          el.play().catch(() => {});
        }
      });
    }
  };

  const markStarted = () => {
    const v = videoRef.current;
    if (v && (v.videoWidth > 0 || v.readyState >= 2)) {
      setHasFrame(true);
    }
    if (!startedOnceRef.current && startTimeRef.current > 0) {
      startedOnceRef.current = true;
      setStartupMs(Math.max(1, Math.round(performance.now() - startTimeRef.current)));
    }
  };

  useEffect(() => {
    setHlsLevels([]);
    setActiveHlsLevel(-1);
    setManifestAttempt(0);
    setFallbackIdx(0);
    setErrorMsg('');
    setStartupMs(null);
    setUseProxiedFallback(false);
    setIsUsingFallback(false);
    setHasFrame(false);
    setUseEmbedFallback(false);
    startedOnceRef.current = false;
  }, [videoId]);

  const getHlsCandidates = (info: StreamInfo, manualLevel: number, isShort: boolean): string[] => {
    const isBrowserBridge = String(info.diag || '').startsWith('browser-bridge');
    const rawList = isShort
      ? isBrowserBridge
        ? [info.hlsManifestUrl, info.fastHlsManifestUrl || '', info.proxiedHlsManifestUrl]
        : [info.fastHlsManifestUrl || '', info.proxiedHlsManifestUrl, info.hlsManifestUrl]
      : manualLevel >= 0
        ? [info.hlsManifestUrl, info.proxiedHlsManifestUrl]
        : [info.hlsManifestUrl, info.proxiedHlsManifestUrl];
    const out: string[] = [];
    for (const u of rawList) {
      if (u && !out.includes(u)) out.push(u);
    }
    return out;
  };

  useEffect(() => {
    if (!streamInfo || loading || useEmbedFallback) return;
    stopAllMedia();
    if (manifestAttempt === 0) {
      startTimeRef.current = performance.now();
      startedOnceRef.current = false;
      setHasFrame(false);
    }
    setErrorMsg('');

    const videoEl = videoRef.current;
    const audioEl = audioRef.current;
    if (!videoEl) return;

    const fallbackList: StreamTrack[] = [
      ...(streamInfo.combined || []),
      ...(streamInfo.hqList || []),
    ];

    const startDirectFallback = (track: StreamTrack, forceProxy: boolean) => {
      setIsUsingFallback(true);
      const vidUrl = forceProxy && track.proxiedUrl ? track.proxiedUrl : track.url;
      const audUrl = track.audioUrl
        ? forceProxy && track.proxiedAudioUrl
          ? track.proxiedAudioUrl
          : track.audioUrl
        : '';
      setActiveAudioUrl(audUrl);
      videoEl.src = vidUrl;
      if (audioEl && audUrl) {
        audioEl.src = audUrl;
      } else if (audioEl) {
        audioEl.pause();
        audioEl.removeAttribute('src');
      }
      const onReady = () => {
        markStarted();
        tryInstantPlay(videoEl);
      };
      const onProg = () => {
        if (videoEl.buffered.length > 0 && videoEl.buffered.end(0) >= 0.05) {
          markStarted();
          tryInstantPlay(videoEl);
        }
      };
      videoEl.addEventListener('loadeddata', onReady, { once: true });
      videoEl.addEventListener('canplay', onReady, { once: true });
      videoEl.addEventListener('progress', onProg);
      tryInstantPlay(videoEl);
      return () => {
        videoEl.removeEventListener('progress', onProg);
      };
    };

    const hlsCandidates = getHlsCandidates(streamInfo, activeHlsLevel, compact);
    const activeManifestUrl = hlsCandidates[manifestAttempt] || '';
    const isBrowserBridge = String(streamInfo.diag || '').startsWith('browser-bridge');

    // -------------------------------------------------------------------------
    // Original uploaded file's HLS playback strategy (used for BOTH Watch & Shorts):
    // 1) Native HLS directly on <video> when supported (Safari / iOS)
    // 2) Clean default Hls.js otherwise (with MANIFEST_PARSED instant play)
    // 3) Automatic MP4 fallback (and Shorts embed safety net only if all fail)
    // -------------------------------------------------------------------------
    if (activeManifestUrl && supportsNativeHls(videoEl)) {
      setIsUsingFallback(false);
      let disposed = false;
      videoEl.src = activeManifestUrl;
      const onReady = () => {
        if (disposed) return;
        markStarted();
        tryInstantPlay(videoEl);
      };
      const onProg = () => {
        if (disposed) return;
        if (videoEl.buffered.length > 0 && videoEl.buffered.end(0) >= 0.05) {
          markStarted();
          tryInstantPlay(videoEl);
        }
      };
      videoEl.addEventListener('loadeddata', onReady, { once: true });
      videoEl.addEventListener('canplay', onReady, { once: true });
      videoEl.addEventListener('progress', onProg);
      const watchdog = compact
        ? window.setTimeout(() => {
            if (disposed || videoEl.videoWidth > 0 || videoEl.readyState >= 2) return;
            if (manifestAttempt + 1 < hlsCandidates.length) {
              setManifestAttempt((n) => n + 1);
            } else if (fallbackList[0]) {
              startDirectFallback(fallbackList[0], !isBrowserBridge);
            } else {
              setUseEmbedFallback(true);
            }
          }, 4500)
        : null;
      tryInstantPlay(videoEl);
      return () => {
        disposed = true;
        if (watchdog !== null) window.clearTimeout(watchdog);
        videoEl.removeEventListener('progress', onProg);
      };
    }

    if (activeManifestUrl && Hls.isSupported()) {
      setIsUsingFallback(false);
      // Shorts use ultra-fast sub-second startup config; horizontal Watch keeps clean standard config
      const hls = compact
        ? new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: 0,
            autoStartLoad: true,
            startFragPrefetch: true,
            maxBufferLength: 6,
            maxMaxBufferLength: 16,
            maxBufferHole: 0.5,
            nudgeOffset: 0.1,
            nudgeMaxRetry: 5,
            abrEwmaDefaultEstimate: 5_000_000,
            manifestLoadingTimeOut: 5000,
            levelLoadingTimeOut: 5000,
            fragLoadingTimeOut: 7000,
            fragLoadingMaxRetry: 3,
          })
        : new Hls();
      hlsRef.current = hls;
      let disposed = false;

      const onFastProg = () => {
        if (disposed) return;
        try {
          if (videoEl.buffered.length > 0 && videoEl.buffered.end(0) >= 0.1) {
            markStarted();
            tryInstantPlay(videoEl);
          }
        } catch {
          // ignore
        }
      };
      videoEl.addEventListener('progress', onFastProg);
      videoEl.addEventListener('loadedmetadata', onFastProg);
      videoEl.addEventListener('loadeddata', onFastProg);

      const watchdog = compact
        ? window.setTimeout(() => {
            if (disposed || videoEl.videoWidth > 0 || videoEl.readyState >= 2) return;
            destroyHls();
            if (manifestAttempt + 1 < hlsCandidates.length) {
              setManifestAttempt((n) => n + 1);
            } else if (fallbackList[0]) {
              startDirectFallback(fallbackList[0], !isBrowserBridge);
            } else {
              setUseEmbedFallback(true);
            }
          }, 4500)
        : null;

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        if (disposed) return;
        if (data.levels.length > 0) {
          const levels = data.levels
            .map((lvl, idx) => ({
              index: idx,
              label: lvl.height ? `${lvl.height}p` : `${Math.round((lvl.bitrate || 0) / 1000)}kbps`,
            }))
            .sort((a, b) => (parseInt(b.label, 10) || 0) - (parseInt(a.label, 10) || 0));
          setHlsLevels(levels);
        }
        if (activeHlsLevel >= 0) hls.currentLevel = activeHlsLevel;
        else if (compact) {
          // Let first fragment load on the fastest/lightest level, then unlock ABR
          hls.nextLevel = 0;
          hls.loadLevel = 0;
        }
        markStarted();
        tryInstantPlay(videoEl);
      });

      if (compact) {
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          if (disposed) return;
          if (videoEl.readyState >= 1 || (videoEl.buffered.length > 0 && videoEl.buffered.end(0) >= 0.1)) {
            markStarted();
            tryInstantPlay(videoEl);
          }
          // Unlock ABR after initial fragment arrives so quality scales up smoothly
          if (activeHlsLevel < 0 && hls.currentLevel === 0 && hls.levels.length > 1) {
            hls.nextLevel = -1;
          }
        });
      }

      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (disposed || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        if (watchdog !== null) window.clearTimeout(watchdog);
        destroyHls();
        if (manifestAttempt + 1 < hlsCandidates.length) {
          setManifestAttempt((n) => n + 1);
          return;
        }
        const fb = fallbackList[0];
        if (fb) startDirectFallback(fb, !isBrowserBridge);
        else if (compact) setUseEmbedFallback(true);
        else setErrorMsg('ストリームの読み込みに失敗しました。再取得をお試しください。');
      });

      hls.loadSource(activeManifestUrl);
      hls.attachMedia(videoEl);
      return () => {
        disposed = true;
        if (watchdog !== null) window.clearTimeout(watchdog);
        videoEl.removeEventListener('progress', onFastProg);
        videoEl.removeEventListener('loadedmetadata', onFastProg);
        videoEl.removeEventListener('loadeddata', onFastProg);
        destroyHls();
      };
    }

    const chosen = fallbackList[fallbackIdx] || fallbackList[0];
    if (chosen) {
      return startDirectFallback(chosen, useProxiedFallback);
    }
    if (compact) {
      setUseEmbedFallback(true);
      return;
    }
    setErrorMsg('再生可能なストリームを取得できませんでした。再取得をお試しください。');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamInfo, loading, manifestAttempt, fallbackIdx, useProxiedFallback, compact, activeHlsLevel, useEmbedFallback]);

  // Keep optional audio element synced if a separate VOD track is used as fallback
  useEffect(() => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (!v || !a || !activeAudioUrl) return;

    const onPlay = () => {
      if (Math.abs(a.currentTime - v.currentTime) > 0.2) {
        try {
          a.currentTime = v.currentTime;
        } catch {
          // ignore
        }
      }
      a.play().catch(() => {});
    };
    const onPause = () => a.pause();
    const onSeeking = () => {
      try {
        a.currentTime = v.currentTime;
      } catch {
        // ignore
      }
    };
    const onRate = () => {
      a.playbackRate = v.playbackRate;
    };
    const onVol = () => {
      a.volume = v.volume;
      a.muted = v.muted;
    };

    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('seeking', onSeeking);
    v.addEventListener('ratechange', onRate);
    v.addEventListener('volumechange', onVol);
    return () => {
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('seeking', onSeeking);
      v.removeEventListener('ratechange', onRate);
      v.removeEventListener('volumechange', onVol);
    };
  }, [activeAudioUrl]);

  const handleVideoError = () => {
    if (!isUsingFallback && streamInfo?.hlsManifestUrl) {
      const candidates = getHlsCandidates(streamInfo, activeHlsLevel, compact);
      if (manifestAttempt + 1 < candidates.length) {
        setManifestAttempt((n) => n + 1);
        return;
      }
    }
    const list = [...(streamInfo?.combined || []), ...(streamInfo?.hqList || [])];
    if (!useProxiedFallback && streamInfo && !String(streamInfo.diag || '').startsWith('browser-bridge')) {
      setUseProxiedFallback(true);
      return;
    }
    if (fallbackIdx + 1 < list.length) {
      setFallbackIdx((i) => i + 1);
      return;
    }
    if (compact) {
      setUseEmbedFallback(true);
      return;
    }
    setErrorMsg('ストリームの読み込みに失敗しました。再取得をお試しください。');
  };

  const handleHlsLevelChange = (levelIndex: number) => {
    setActiveHlsLevel(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
  };

  const fallbackTracks: StreamTrack[] = [
    ...(streamInfo?.combined || []),
    ...(streamInfo?.hqList || []),
  ];

  const showPosterOverlay = !useEmbedFallback && !errorMsg && (loading || (compact && !hasFrame));

  return (
    <div className={className}>
      {/* Player Viewport */}
      <div
        className={`relative w-full overflow-hidden bg-black ${
          compact ? 'h-full rounded-none' : 'aspect-video rounded-xl'
        }`}
      >
        {useEmbedFallback ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&playsinline=1&loop=${loop ? 1 : 0}&playlist=${encodeURIComponent(videoId)}&rel=0&mute=${muted ? 1 : 0}`}
            title={title}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            className="block h-full w-full border-0 bg-black"
          />
        ) : (
          <video
            ref={videoRef}
            poster={thumbUrl}
            controls={!compact}
            autoPlay={autoPlay}
            playsInline
            loop={loop}
            muted={muted}
            onEnded={onEnded}
            onError={handleVideoError}
            onLoadedData={markStarted}
            onPlaying={() => {
              setHasFrame(true);
              markStarted();
            }}
            onTimeUpdate={() => {
              const v = videoRef.current;
              if (v && v.currentTime > 0 && v.videoWidth > 0) {
                setHasFrame(true);
              }
            }}
            onClick={() => {
              if (!compact) return;
              const v = videoRef.current;
              if (!v) return;
              if (v.paused) v.play().catch(() => {});
              else v.pause();
            }}
            className={`block h-full w-full bg-black ${compact ? 'object-cover' : 'object-contain'}`}
            aria-label={title}
          />
        )}

        <audio ref={audioRef} className="hidden" />

        {/* Thumbnail + spinner overlay until first real frame arrives (prevents black screen!) */}
        {showPosterOverlay && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/75 text-white">
            <img
              src={thumbUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full object-cover opacity-70"
            />
            <div className="relative z-10 flex flex-col items-center gap-2 rounded-xl bg-black/45 px-4 py-3 backdrop-blur-sm">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-white" />
              <span className="text-xs font-medium text-white/90">
                {loading ? 'HLS解析中...' : 'HLS再生準備中...'}
              </span>
            </div>
          </div>
        )}

        {/* Error notice */}
        {errorMsg && !loading && !useEmbedFallback && (
          <div className="absolute inset-x-3 bottom-3 z-20 flex items-center justify-between gap-3 rounded-lg bg-black/85 px-3 py-2 text-xs text-red-300 backdrop-blur">
            <span className="truncate">{errorMsg}</span>
            <button
              type="button"
              onClick={() => {
                setManifestAttempt(0);
                setUseEmbedFallback(false);
                onReload();
              }}
              className="shrink-0 rounded-md bg-white/15 px-2.5 py-1 font-medium text-white hover:bg-white/25 cursor-pointer"
            >
              再取得
            </button>
          </div>
        )}
      </div>

      {/* Minimal Standard HLS Controls (hidden in compact Shorts view) */}
      {!compact && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--yt-text-secondary)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--yt-text)]">標準HLS</span>

            {hlsLevels.length > 0 && !isUsingFallback ? (
              <label className="flex items-center gap-1.5">
                <span className="sr-only">画質</span>
                <select
                  value={activeHlsLevel}
                  onChange={(e) => handleHlsLevelChange(Number(e.target.value))}
                  className="h-8 rounded-lg border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] px-2 text-xs text-[var(--yt-text)] outline-none"
                >
                  <option value={-1}>自動 (HLS)</option>
                  {hlsLevels.map((lvl) => (
                    <option key={lvl.index} value={lvl.index}>
                      {lvl.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : fallbackTracks.length > 1 ? (
              <label className="flex items-center gap-1.5">
                <span className="sr-only">画質</span>
                <select
                  value={fallbackIdx}
                  onChange={(e) => setFallbackIdx(Number(e.target.value))}
                  className="h-8 rounded-lg border border-[var(--yt-border)] bg-[var(--yt-bg-elevated)] px-2 text-xs text-[var(--yt-text)] outline-none"
                >
                  {fallbackTracks.map((tr, i) => (
                    <option key={`${tr.label}-${i}`} value={i}>
                      {tr.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setManifestAttempt(0);
                setUseEmbedFallback(false);
                onReload();
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--yt-chip-bg)] px-2.5 text-xs font-medium text-[var(--yt-text)] transition-colors hover:bg-[var(--yt-chip-hover)] cursor-pointer"
              title="ストリームを再取得"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>再取得</span>
            </button>
          </div>

          <div className="flex items-center gap-2 font-mono-url text-[11px] tabular-nums text-[var(--yt-text-muted)]">
            {streamInfo?.resolveMs ? <span>解析 {streamInfo.resolveMs}ms</span> : null}
            {startupMs !== null ? (
              <>
                <span>·</span>
                <span>起動 {startupMs}ms</span>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
