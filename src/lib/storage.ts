import { HistoryEntry, PlaybackMode, VideoCard } from '../types/yt';

const HISTORY_KEY = 'yt_see_history_v1';
const LIKED_KEY = 'yt_see_liked_v1';
const SUBS_KEY = 'yt_see_subs_v1';
const MODE_KEY = 'yt_see_playback_mode_v1';
const THEME_KEY = 'yt_see_theme_v1';

export function getHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? (JSON.parse(raw) as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function pushHistory(entry: Omit<HistoryEntry, 'watchedAt'>): void {
  if (!entry.videoId) return;
  try {
    const prev = getHistory().filter((x) => x.videoId !== entry.videoId);
    const next: HistoryEntry[] = [{ ...entry, watchedAt: Date.now() }, ...prev].slice(0, 80);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
}

export function getLikedVideos(): VideoCard[] {
  try {
    const raw = localStorage.getItem(LIKED_KEY);
    return raw ? (JSON.parse(raw) as VideoCard[]) : [];
  } catch {
    return [];
  }
}

export function toggleLikedVideo(video: VideoCard): boolean {
  const list = getLikedVideos();
  const exists = list.some((v) => v.videoId === video.videoId);
  const next = exists ? list.filter((v) => v.videoId !== video.videoId) : [video, ...list].slice(0, 100);
  try {
    localStorage.setItem(LIKED_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return !exists;
}

export function isVideoLiked(videoId: string): boolean {
  return getLikedVideos().some((v) => v.videoId === videoId);
}

export function getSubscribedChannels(): string[] {
  try {
    const raw = localStorage.getItem(SUBS_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export function toggleSubscribe(channelId: string): boolean {
  if (!channelId) return false;
  const list = getSubscribedChannels();
  const exists = list.includes(channelId);
  const next = exists ? list.filter((c) => c !== channelId) : [channelId, ...list];
  try {
    localStorage.setItem(SUBS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return !exists;
}

export function getPreferredMode(): PlaybackMode {
  return 'hls';
}

export function setPreferredMode(_mode: PlaybackMode): void {
  try {
    localStorage.setItem(MODE_KEY, 'hls');
  } catch {
    // ignore
  }
}

export function getPreferredTheme(): 'dark' | 'light' {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function setPreferredTheme(theme: 'dark' | 'light'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}
