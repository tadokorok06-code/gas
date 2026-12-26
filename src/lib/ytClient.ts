import { ChannelData, CommentItem, RegionKey, StreamInfo, VideoCard, WatchMeta } from '../types/yt';

function parseRegion(regionKey: RegionKey): { gl: string; hl: string } {
  const [gl = 'JP', hl = 'ja'] = regionKey.split('|');
  return { gl, hl };
}

export function extractVideoIdFromInput(input: string): string {
  const s = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    const v = u.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const m = u.pathname.match(/\/(shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[2];
    if (u.hostname.replace(/\.$/, '') === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
  } catch {
    // not a url
  }
  return '';
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function fetchFeed(
  category: string,
  regionKey: RegionKey,
  signal?: AbortSignal,
): Promise<{ videos: VideoCard[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  return getJson(`/api/yt/feed?category=${encodeURIComponent(category)}&gl=${gl}&hl=${hl}`, signal);
}

export async function fetchSearch(
  query: string,
  regionKey: RegionKey,
  options?: { continuation?: string; filter?: 'video' | 'shorts' },
  signal?: AbortSignal,
): Promise<{ videos: VideoCard[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  const params = new URLSearchParams({
    gl,
    hl,
    filter: options?.filter || 'video',
  });
  if (options?.continuation) {
    params.set('continuation', options.continuation);
  } else {
    params.set('q', query);
  }
  return getJson(`/api/yt/search?${params.toString()}`, signal);
}

export async function fetchSuggestions(query: string, regionKey: RegionKey): Promise<string[]> {
  if (!query.trim()) return [];
  const { hl } = parseRegion(regionKey);
  try {
    const data = await getJson<{ suggestions: string[] }>(
      `/api/yt/suggest?q=${encodeURIComponent(query)}&hl=${hl}`,
    );
    return Array.isArray(data.suggestions) ? data.suggestions : [];
  } catch {
    return [];
  }
}

export async function fetchShortsFeed(
  regionKey: RegionKey,
  options?: { continuation?: string; q?: string },
  signal?: AbortSignal,
): Promise<{ shorts: VideoCard[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  const params = new URLSearchParams({ gl, hl });
  if (options?.continuation) params.set('continuation', options.continuation);
  if (options?.q) params.set('q', options.q);
  return getJson(`/api/yt/shorts?${params.toString()}`, signal);
}

// Fast comments-only endpoint for Shorts ("コメンだけ取得")
export async function fetchShortsCommentsOnly(
  videoId: string,
  regionKey: RegionKey,
  continuation?: string,
  signal?: AbortSignal,
): Promise<{ items: CommentItem[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  const params = new URLSearchParams({ gl, hl });
  if (continuation) params.set('continuation', continuation);
  else params.set('videoId', videoId);
  return getJson(`/api/yt/shorts/comments?${params.toString()}`, signal);
}

const streamInfoCache = new Map<string, { info: StreamInfo; expiresAt: number }>();
const streamInFlight = new Map<string, Promise<StreamInfo>>();

export async function fetchStreamInfo(
  videoId: string,
  regionKey: RegionKey,
  fresh = false,
  signal?: AbortSignal,
): Promise<StreamInfo> {
  const { gl, hl } = parseRegion(regionKey);
  const key = `${gl}:${hl}:${videoId}`;
  if (!fresh) {
    const hit = streamInfoCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.info;
    const inflight = streamInFlight.get(key);
    if (inflight) return inflight;
  }

  const job = (async (): Promise<StreamInfo> => {
    const serverInfo = await getJson<StreamInfo>(
      `/api/yt/stream?videoId=${encodeURIComponent(videoId)}&gl=${gl}&hl=${hl}${fresh ? '&fresh=1' : ''}`,
      signal,
    );
    const hasServerTrack =
      Boolean(serverInfo.hlsManifestUrl) ||
      (serverInfo.combined && serverInfo.combined.length > 0) ||
      (serverInfo.hqList && serverInfo.hqList.length > 0) ||
      (serverInfo.audioList && serverInfo.audioList.length > 0);
    let finalInfo = serverInfo;
    if (!hasServerTrack) {
      // Seamless fallback to the user's browser IP via the Origin:null iframe bridge
      const { resolveStreamsViaNullBridge } = await import('./nullBridge');
      const bridgeInfo = await resolveStreamsViaNullBridge(videoId, regionKey);
      const hasBridgeTrack =
        Boolean(bridgeInfo.hlsManifestUrl) ||
        bridgeInfo.combined.length > 0 ||
        bridgeInfo.hqList.length > 0 ||
        bridgeInfo.audioList.length > 0;
      finalInfo = hasBridgeTrack ? bridgeInfo : serverInfo;
    }
    if (streamInfoCache.size > 60) {
      const oldest = streamInfoCache.keys().next().value;
      if (oldest) streamInfoCache.delete(oldest);
    }
    streamInfoCache.set(key, { info: finalInfo, expiresAt: Date.now() + 300_000 });
    return finalInfo;
  })();

  if (!fresh) {
    streamInFlight.set(key, job);
    job.finally(() => {
      if (streamInFlight.get(key) === job) streamInFlight.delete(key);
    }).catch(() => {});
  }
  return job;
}

const prefetchedIds = new Set<string>();

export function prefetchStream(videoId: string, regionKey: RegionKey): void {
  if (!videoId || prefetchedIds.has(videoId)) return;
  prefetchedIds.add(videoId);
  const { gl, hl } = parseRegion(regionKey);
  fetch(`/api/yt/prefetch?videoId=${encodeURIComponent(videoId)}&gl=${gl}&hl=${hl}`, {
    priority: 'low' as RequestPriority,
  }).catch(() => {});
}

export async function fetchWatchMeta(
  videoId: string,
  regionKey: RegionKey,
  signal?: AbortSignal,
): Promise<WatchMeta> {
  const { gl, hl } = parseRegion(regionKey);
  return getJson(`/api/yt/watch?videoId=${encodeURIComponent(videoId)}&gl=${gl}&hl=${hl}`, signal);
}

export async function fetchCommentsPage(
  continuation: string,
  regionKey: RegionKey,
): Promise<{ items: CommentItem[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  return getJson(
    `/api/yt/comments?continuation=${encodeURIComponent(continuation)}&gl=${gl}&hl=${hl}`,
  );
}

export async function fetchRelatedMore(
  continuation: string,
  regionKey: RegionKey,
): Promise<{ videos: VideoCard[]; nextToken: string }> {
  const { gl, hl } = parseRegion(regionKey);
  return getJson(
    `/api/yt/related-more?continuation=${encodeURIComponent(continuation)}&gl=${gl}&hl=${hl}`,
  );
}

export async function fetchChannel(
  channelId: string,
  regionKey: RegionKey,
  params = '',
  continuation = '',
): Promise<ChannelData> {
  const { gl, hl } = parseRegion(regionKey);
  const sp = new URLSearchParams({ gl, hl });
  if (continuation) sp.set('continuation', continuation);
  else {
    sp.set('channelId', channelId);
    if (params) sp.set('params', params);
  }
  return getJson(`/api/yt/channel?${sp.toString()}`);
}
