import express, { Request, Response } from 'express';
import http from 'http';
import https from 'https';
import dns from 'dns/promises';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Persistent keep-alive agents for ultra-fast InnerTube & HLS segment streaming
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15000 });
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });

// Tiny in-memory TTL cache for instant repeat loads
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}
const apiCache = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 250;

function cacheGet<T>(key: string): T | null {
  const entry = apiCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    apiCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  if (apiCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = apiCache.keys().next().value;
    if (firstKey) apiCache.delete(firstKey);
  }
  apiCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

// Compact URL decoder matching src/lib/xorCodec.ts
function xorDecode(input: string): string {
  if (!input) return '';
  try {
    const unescaped = decodeURIComponent(input);
    let out = '';
    for (let i = 0; i < unescaped.length; i++) {
      const ch = unescaped[i];
      out += i % 2 === 1 ? String.fromCharCode(ch.charCodeAt(0) ^ 2) : ch;
    }
    return decodeURIComponent(out);
  } catch {
    return '';
  }
}

// SSRF protection helpers
function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean.startsWith('::ffff:')) {
    return isPrivateIp(clean.slice(7));
  }
  const family = net.isIP(clean);
  if (family === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
    return false;
  }
  return false;
}

const YT_ALLOWED_SUFFIXES = [
  '.googlevideo.com',
  '.youtube.com',
  '.youtube-nocookie.com',
  '.googleapis.com',
  '.ytimg.com',
  '.ggpht.com',
  '.googleusercontent.com',
];

function isAllowedYtHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (h === 'youtube.com' || h === 'googlevideo.com' || h === 'youtu.be') return true;
  return YT_ALLOWED_SUFFIXES.some((s) => h.endsWith(s));
}

// High-speed DNS validation cache (eliminates 50-150ms per asset!)
const dnsValidCache = new Map<string, { ok: boolean; expiresAt: number }>();

async function validateExternalUrl(rawUrl: string, allowOnlyYt = false): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return null;
  }
  if (allowOnlyYt && !isAllowedYtHost(host)) return null;
  if (net.isIP(host)) {
    if (isPrivateIp(host)) return null;
    return parsed;
  }
  const cachedDns = dnsValidCache.get(host);
  if (cachedDns && cachedDns.expiresAt > Date.now()) {
    return cachedDns.ok ? parsed : null;
  }
  try {
    const addrs = await dns.lookup(host, { all: true });
    const ok = addrs.length > 0 && !addrs.some((a) => isPrivateIp(a.address));
    if (dnsValidCache.size > 1000) {
      const k = dnsValidCache.keys().next().value;
      if (k) dnsValidCache.delete(k);
    }
    dnsValidCache.set(host, { ok, expiresAt: Date.now() + (ok ? 600_000 : 30_000) });
    return ok ? parsed : null;
  } catch {
    dnsValidCache.set(host, { ok: false, expiresAt: Date.now() + 15_000 });
    return null;
  }
}

// InnerTube client definitions (matching & extending the attached HTML)
const YT_API_BASES = [
  'https://www.googleapis.com/youtubei/v1',
  'https://youtubei.googleapis.com/youtubei/v1',
  'https://www.youtube.com/youtubei/v1',
];

const CATEGORY_QUERIES: Record<string, Record<string, string>> = {
  trend: {
    JP: '急上昇 トレンド 日本 人気動画',
    US: 'trending popular videos today',
    KR: '인기 급상승 동영상',
    GB: 'trending uk popular videos',
    TW: '發燒影片 熱門',
  },
  music: {
    JP: '音楽 MV 人気 J-POP ボカロ',
    US: 'music official video popular',
    KR: 'K-POP MV 인기 음악',
    GB: 'music video trending uk',
    TW: '華語流行音樂 MV',
  },
  gaming: {
    JP: 'ゲーム 実況 マイクラ Apex',
    US: 'gaming playthrough popular',
    KR: '게임 실황 인기',
    GB: 'gaming trending',
    TW: '遊戲實況 熱門',
  },
  anime: {
    JP: 'アニメ 公式 PV OP ED',
    US: 'anime official trailer pv',
    KR: '애니메이션 공식 PV',
    GB: 'anime official trailer',
    TW: '動畫 官方 PV',
  },
  live: {
    JP: 'ライブ配信 生放送 配信中',
    US: 'live stream now',
    KR: '실시간 스트리밍 라이브',
    GB: 'live stream now',
    TW: '直播中 實況',
  },
  tech: {
    JP: 'ガジェット プログラミング 解説',
    US: 'tech review programming',
    KR: 'IT 테크 리뷰',
    GB: 'tech review',
    TW: '科技 開箱 評測',
  },
  sports: {
    JP: 'スポーツ ハイライト 野球 サッカー',
    US: 'sports highlights today',
    KR: '스포츠 하이라이트',
    GB: 'football sports highlights',
    TW: '體育 精華',
  },
  news: {
    JP: 'ニュース 速報 最新',
    US: 'breaking news today',
    KR: '뉴스 속보',
    GB: 'uk news today',
    TW: '新聞 最新',
  },
  podcasts: {
    JP: 'ポッドキャスト 対談 ラジオ',
    US: 'podcast full episode',
    KR: '팟캐스트',
    GB: 'podcast episode',
    TW: 'Podcast 訪談',
  },
  shorts: {
    JP: '#shorts ショート 人気 日本',
    US: '#shorts viral trending',
    KR: '#shorts 인기 쇼츠',
    GB: '#shorts viral uk',
    TW: '#shorts 熱門 短影音',
  },
};

const visitorDataMap = new Map<string, string>();

function getClients(gl: string, hl: string): Record<string, Record<string, unknown>> {
  return {
    WEB: {
      clientName: 'WEB',
      clientVersion: '2.20260708.00.00',
      hl,
      gl,
    },
    ANDROID_VR: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      hl,
      gl,
    },
    ANDROID_VR_ALT: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.56.21',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      hl,
      gl,
    },
    IOS: {
      clientName: 'IOS',
      clientVersion: '20.03.02',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.2.1.22C161',
      hl,
      gl,
    },
    IOS_ALT: {
      clientName: 'IOS',
      clientVersion: '20.11.6',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl,
      gl,
    },
    ANDROID: {
      clientName: 'ANDROID',
      clientVersion: '20.03.35',
      osName: 'Android',
      osVersion: '14',
      androidSdkVersion: 34,
      hl,
      gl,
    },
    ANDROID_SDKLESS: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      osName: 'Android',
      osVersion: '15',
      hl,
      gl,
    },
    VISIONOS: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      hl,
      gl,
    },
    TVHTML5: {
      clientName: 'TVHTML5',
      clientVersion: '7.20260707.07.00',
      platform: 'TV',
      hl,
      gl,
    },
  };
}

async function fetchJsonWithTimeout(url: string, body: unknown, timeoutMs = 8000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function ytInnerTube(
  endpoint: string,
  payload: Record<string, unknown>,
  clientKey = 'WEB',
  gl = 'JP',
  hl = 'ja',
  timeoutMs = 8000,
): Promise<any> {
  const clients = getClients(gl, hl);
  const client = { ...(clients[clientKey] || clients.WEB) };
  const vdSeed = visitorDataMap.get(clientKey) || visitorDataMap.get('WEB') || '';
  if (vdSeed && !client.visitorData && endpoint !== 'visitor_id') {
    client.visitorData = vdSeed;
  }
  const extra: Record<string, unknown> = { ...payload };
  if (
    endpoint === 'player' &&
    !extra.playbackContext &&
    (clientKey === 'WEB' || clientKey === 'TVHTML5')
  ) {
    extra.playbackContext = { contentPlaybackContext: { signatureTimestamp: 20795 } };
  }
  const body = { context: { client }, ...extra };

  try {
    const json = await Promise.any(
      YT_API_BASES.map((base) =>
        fetchJsonWithTimeout(`${base}/${endpoint}?prettyPrint=false`, body, timeoutMs),
      ),
    );
    const vd = json?.responseContext?.visitorData;
    if (typeof vd === 'string' && vd.length > 0) {
      visitorDataMap.set(clientKey, vd);
    }
    return json;
  } catch (err) {
    throw err instanceof AggregateError
      ? err.errors[0] || new Error('InnerTube API request failed')
      : err;
  }
}

// Parsers
function getText(obj: any): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (obj.simpleText) return String(obj.simpleText);
  if (Array.isArray(obj.runs)) return obj.runs.map((r: any) => r?.text || '').join('');
  if (obj.content) return String(obj.content);
  return '';
}

function pickThumb(thumbs: any[], vid: string): string {
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const valid = thumbs
      .map((t) => {
        let u = String(t?.url || '').trim();
        if (u.startsWith('//')) u = 'https:' + u;
        return { url: u, width: Number(t?.width || 0) };
      })
      .filter((t) => t.url);
    const jpgs = valid.filter((t) => !t.url.includes('vi_webp') && !t.url.includes('.webp'));
    const pool = jpgs.length > 0 ? jpgs : valid;
    const mid = pool.find((t) => t.width >= 320 && t.width <= 720);
    if (mid) return mid.url;
    if (pool[pool.length - 1]?.url) return pool[pool.length - 1].url;
  }
  return vid ? `https://i.ytimg.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg` : '';
}

function parseLockupViewModel(lvm: any): any | null {
  if (!lvm || typeof lvm !== 'object') return null;
  const vid = String(lvm.contentId || '');
  if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) return null;
  const meta = lvm.metadata?.lockupMetadataViewModel;
  const title = getText(meta?.title) || 'YouTube Video';
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows || [];
  let channelName = '';
  let channelId = '';
  let channelAvatar = '';
  let views = '';
  let published = '';
  if (rows[0]?.metadataParts?.[0]) {
    channelName = getText(rows[0].metadataParts[0].text);
    const cmdRun = rows[0].metadataParts[0].text?.commandRuns?.[0];
    channelId = cmdRun?.onTap?.innertubeCommand?.browseEndpoint?.browseId || '';
  }
  const avVm = meta?.image?.decoratedAvatarViewModel;
  if (avVm) {
    if (!channelId) {
      channelId =
        avVm.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId || '';
    }
    const avSources = avVm.avatar?.avatarViewModel?.image?.sources;
    if (Array.isArray(avSources) && avSources.length > 0) {
      channelAvatar = String(avSources[0].url || '');
    }
  }
  if (rows[1]?.metadataParts && Array.isArray(rows[1].metadataParts)) {
    const parts = rows[1].metadataParts.map((p: any) => getText(p.text)).filter(Boolean);
    if (parts[0]) views = parts[0];
    if (parts[1]) published = parts[1];
  }
  let duration = '';
  const overlays = lvm.contentImage?.thumbnailViewModel?.overlays || [];
  for (const ov of overlays) {
    const badges = ov?.thumbnailBottomOverlayViewModel?.badges || [];
    for (const b of badges) {
      const t = b?.thumbnailBadgeViewModel?.text;
      if (t) {
        duration = String(t);
        break;
      }
    }
  }
  const imgSources = lvm.contentImage?.thumbnailViewModel?.image?.sources || [];
  return {
    videoId: vid,
    title,
    channelName: channelName || 'YouTube',
    channelId,
    channelAvatar,
    views,
    published,
    duration,
    isLive: duration === 'LIVE' || duration === 'ライブ',
    isShort: duration === 'SHORTS',
    thumbnail: pickThumb(imgSources, vid),
  };
}

function parseShortsItem(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.shortsLockupViewModel) {
    const sl = node.shortsLockupViewModel;
    const vid =
      sl.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
      String(sl.entityId || '').replace(/^shorts-shelf-item-/, '') ||
      '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) return null;
    const title = getText(sl.overlayMetadata?.primaryText) || 'YouTube Shorts';
    const views = getText(sl.overlayMetadata?.secondaryText) || '';
    const sources = sl.thumbnail?.sources || sl.thumbnailViewModel?.thumbnailViewModel?.image?.sources || [];
    return {
      videoId: vid,
      title,
      channelName: 'Shorts',
      channelId: '',
      channelAvatar: '',
      views,
      published: '',
      duration: 'SHORTS',
      isLive: false,
      isShort: true,
      thumbnail: pickThumb(sources, vid),
    };
  }
  if (node.reelItemRenderer) {
    const rr = node.reelItemRenderer;
    const vid = rr.videoId || rr.navigationEndpoint?.reelWatchEndpoint?.videoId || '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) return null;
    return {
      videoId: vid,
      title: getText(rr.headline) || 'YouTube Shorts',
      channelName: 'Shorts',
      channelId: '',
      channelAvatar: '',
      views: getText(rr.viewCountText),
      published: '',
      duration: 'SHORTS',
      isLive: false,
      isShort: true,
      thumbnail: pickThumb(rr.thumbnail?.thumbnails || [], vid),
    };
  }
  return null;
}

function extractVideos(root: any, includeShorts = false): any[] {
  const items: any[] = [];
  const seen = new Set<string>();
  function walk(node: any): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i]);
      return;
    }
    if (includeShorts && (node.shortsLockupViewModel || node.reelItemRenderer)) {
      const parsed = parseShortsItem(node);
      if (parsed && !seen.has(parsed.videoId)) {
        seen.add(parsed.videoId);
        items.push(parsed);
      }
      return;
    }
    const vr = node.videoRenderer || node.compactVideoRenderer || node.gridVideoRenderer;
    if (vr && vr.videoId && !seen.has(vr.videoId)) {
      seen.add(vr.videoId);
      const len = getText(vr.lengthText);
      const badgeLive =
        Array.isArray(vr.badges) &&
        vr.badges.some((b: any) =>
          String(b?.metadataBadgeRenderer?.style || b?.metadataBadgeRenderer?.label || '').includes('LIVE'),
        );
      const byline = vr.ownerText || vr.longBylineText || vr.shortBylineText;
      const channelId =
        byline?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
        vr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.navigationEndpoint?.browseEndpoint
          ?.browseId ||
        '';
      const avThumbs =
        vr.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails ||
        vr.channelThumbnail?.thumbnails;
      items.push({
        videoId: vr.videoId,
        title: getText(vr.title),
        channelName: getText(byline) || 'YouTube',
        channelId,
        channelAvatar: Array.isArray(avThumbs) && avThumbs[0]?.url ? String(avThumbs[0].url) : '',
        views: getText(vr.viewCountText || vr.shortViewCountText),
        published: getText(vr.publishedTimeText),
        duration: len,
        isLive: badgeLive || len === 'LIVE',
        isShort:
          len === 'SHORTS' ||
          Boolean(vr.navigationEndpoint?.reelWatchEndpoint) ||
          String(vr.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '').includes('/shorts/'),
        thumbnail: pickThumb(vr.thumbnail?.thumbnails || [], vr.videoId),
      });
    } else if (node.lockupViewModel) {
      const parsed = parseLockupViewModel(node.lockupViewModel);
      if (parsed && !seen.has(parsed.videoId)) {
        seen.add(parsed.videoId);
        items.push(parsed);
      }
    }
    for (const k in node) {
      if (
        k === 'videoRenderer' ||
        k === 'compactVideoRenderer' ||
        k === 'gridVideoRenderer' ||
        k === 'lockupViewModel'
      ) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k]);
    }
  }
  walk(root);
  return items;
}

function extractContinuationToken(node: any): string {
  let tok = '';
  function walk(n: any): void {
    if (tok || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (let i = 0; i < n.length; i++) {
        walk(n[i]);
        if (tok) return;
      }
      return;
    }
    const cir = n.continuationItemRenderer;
    if (cir) {
      const found =
        cir.continuationEndpoint?.continuationCommand?.token ||
        cir.button?.buttonRenderer?.command?.continuationCommand?.token ||
        '';
      if (found) {
        tok = String(found);
        return;
      }
    }
    for (const k in n) {
      if (Object.prototype.hasOwnProperty.call(n, k)) {
        walk(n[k]);
        if (tok) return;
      }
    }
  }
  walk(node);
  return tok;
}

function extractCommentTokenOnly(nextData: any): string {
  let tok = '';
  const tc = nextData?.contents?.twoColumnWatchNextResults;
  const primary = tc?.results?.results?.contents || [];
  for (const item of primary) {
    const isr = item?.itemSectionRenderer;
    if (isr && isr.sectionIdentifier === 'comment-item-section' && Array.isArray(isr.contents)) {
      for (const c of isr.contents) {
        const t = c?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
        if (t) return String(t);
      }
    }
  }
  // Fallback scan for any engagement panel comment continuation
  const panels = nextData?.engagementPanels || [];
  for (const panel of panels) {
    const renderer = panel?.engagementPanelSectionListRenderer;
    const pid = renderer?.panelIdentifier || '';
    if (pid.includes('comment')) {
      const found = extractContinuationToken(renderer?.content);
      if (found) {
        tok = found;
        break;
      }
    }
  }
  return tok;
}

function extractWatchMeta(nextData: any): any {
  const out = {
    title: '',
    author: '',
    authorChannelId: '',
    authorAvatar: '',
    subscriberCount: '',
    likeCount: '',
    views: '',
    dateText: '',
    description: '',
    commentToken: '',
    relatedToken: '',
    related: [] as any[],
  };
  try {
    const tc = nextData?.contents?.twoColumnWatchNextResults;
    const primary = tc?.results?.results?.contents || [];
    for (const item of primary) {
      const vpi = item?.videoPrimaryInfoRenderer;
      if (vpi) {
        out.title = getText(vpi.title) || out.title;
        const vc = vpi.viewCount?.videoViewCountRenderer;
        out.views = getText(vc?.viewCount || vc?.shortViewCount) || out.views;
        out.dateText = getText(vpi.dateText) || out.dateText;
        const buttons = vpi.videoActions?.menuRenderer?.topLevelButtons || [];
        for (const b of buttons) {
          const likeBtn =
            b?.segmentedLikeDislikeButtonViewModel?.likeButtonViewModel?.likeButtonViewModel
              ?.toggleButtonViewModel?.toggleButtonViewModel?.defaultButtonViewModel?.buttonViewModel;
          if (likeBtn?.title) {
            out.likeCount = String(likeBtn.title);
          } else if (b?.toggleButtonRenderer?.defaultText) {
            const txt = getText(b.toggleButtonRenderer.defaultText);
            if (txt && !out.likeCount) out.likeCount = txt;
          }
        }
      }
      const vsi = item?.videoSecondaryInfoRenderer;
      if (vsi) {
        const owner = vsi.owner?.videoOwnerRenderer;
        if (owner) {
          out.author = getText(owner.title) || out.author;
          out.authorChannelId =
            owner.navigationEndpoint?.browseEndpoint?.browseId ||
            owner.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
            out.authorChannelId;
          out.subscriberCount = getText(owner.subscriberCountText) || '';
          const avs = owner.thumbnail?.thumbnails;
          if (Array.isArray(avs) && avs.length > 0) {
            out.authorAvatar = String(avs[avs.length - 1].url || '');
          }
        }
        out.description =
          vsi.attributedDescription?.content || getText(vsi.description) || out.description;
      }
      const isr = item?.itemSectionRenderer;
      if (isr && Array.isArray(isr.contents)) {
        for (const c of isr.contents) {
          const t = c?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
          if (t && (isr.sectionIdentifier === 'comment-item-section' || !out.commentToken)) {
            out.commentToken = String(t);
          }
        }
      }
    }
    const secResults = tc?.secondaryResults?.secondaryResults?.results || [];
    out.related = extractVideos(secResults);
    out.relatedToken = extractContinuationToken(secResults);
    if (!out.commentToken) {
      out.commentToken = extractCommentTokenOnly(nextData);
    }
  } catch {
    // ignore malformed fragments
  }
  return out;
}

function extractCommentsPage(resData: any): { items: any[]; nextToken: string } {
  const list: any[] = [];
  const seen = new Set<string>();
  let nextToken = '';

  const payloadByKey = new Map<string, any>();
  const mutations = resData?.frameworkUpdates?.entityBatchUpdate?.mutations || [];
  for (const m of mutations) {
    const cep = m?.payload?.commentEntityPayload;
    if (cep?.key) payloadByKey.set(cep.key, cep);
  }

  const pushPayload = (cep: any, replyToken = '', fallbackReplyText = '') => {
    if (!cep) return;
    const props = cep.properties || {};
    const authorObj = cep.author || {};
    const toolbar = cep.toolbar || {};
    const id = String(props.commentId || cep.key || '');
    const author = String(authorObj.displayName || 'ユーザー');
    const content = String(props.content?.content || '');
    const published = String(props.publishedTime || '');
    const key = id || `${author}:${content}`;
    if (!content || seen.has(key)) return;
    seen.add(key);
    list.push({
      id: key,
      author,
      authorId: authorObj.channelPageEndpoint?.browseEndpoint?.browseId || '',
      authorAvatar: String(authorObj.avatarThumbnailUrl || ''),
      published,
      text: content,
      likes: String(toolbar.likeCountNotliked || ''),
      replyCount: String(toolbar.replyCount || fallbackReplyText || ''),
      replyToken,
    });
  };

  const eps = resData?.onResponseReceivedEndpoints || [];
  for (const ep of eps) {
    const contItems =
      ep?.reloadContinuationItemsCommand?.continuationItems ||
      ep?.appendContinuationItemsAction?.continuationItems ||
      [];
    for (const item of contItems) {
      if (item?.commentThreadRenderer) {
        const ctr = item.commentThreadRenderer;
        const cKey = ctr.commentViewModel?.commentViewModel?.commentKey;
        const crr = ctr.replies?.commentRepliesRenderer;
        let replyTok = '';
        if (crr && Array.isArray(crr.contents)) {
          for (const rc of crr.contents) {
            const t = rc?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
            if (t) {
              replyTok = String(t);
              break;
            }
          }
        }
        if (!replyTok) {
          replyTok = String(
            crr?.viewReplies?.buttonRenderer?.command?.continuationCommand?.token || '',
          );
        }
        const replyLabel = getText(crr?.viewReplies?.buttonRenderer?.text);
        if (cKey && payloadByKey.has(cKey)) {
          pushPayload(payloadByKey.get(cKey), replyTok, replyLabel);
        } else if (ctr.comment?.commentRenderer) {
          const cr = ctr.comment.commentRenderer;
          const id = String(cr.commentId || '');
          const author = getText(cr.authorText) || 'ユーザー';
          const content = getText(cr.contentText);
          const key = id || `${author}:${content}`;
          if (content && !seen.has(key)) {
            seen.add(key);
            list.push({
              id: key,
              author,
              authorId: cr.authorEndpoint?.browseEndpoint?.browseId || '',
              authorAvatar: String(cr.authorThumbnail?.thumbnails?.[0]?.url || ''),
              published: getText(cr.publishedTimeText),
              text: content,
              likes: getText(cr.voteCount),
              replyCount: replyLabel,
              replyToken: replyTok,
            });
          }
        }
      } else if (item?.commentViewModel) {
        const cKey = item.commentViewModel.commentKey;
        if (cKey && payloadByKey.has(cKey)) pushPayload(payloadByKey.get(cKey));
      } else if (item?.continuationItemRenderer) {
        const cir = item.continuationItemRenderer;
        const t =
          cir.continuationEndpoint?.continuationCommand?.token ||
          cir.button?.buttonRenderer?.command?.continuationCommand?.token;
        if (t) nextToken = String(t);
      }
    }
  }
  if (list.length === 0) {
    for (const cep of payloadByKey.values()) pushPayload(cep);
  }
  if (!nextToken) nextToken = extractContinuationToken(eps);
  return { items: list, nextToken };
}

function parseChannelBrowse(data: any, channelId: string, fallbackTabParams = ''): any {
  let title = '';
  let handle = '';
  let subscribers = '';
  let videoCount = '';
  let description = '';
  let avatar = '';
  let banner = '';

  const vm = data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel;
  if (vm) {
    title =
      getText(vm.title?.dynamicTextViewModel?.text) ||
      data?.header?.pageHeaderRenderer?.pageTitle ||
      '';
    const rows = vm.metadata?.contentMetadataViewModel?.metadataRows || [];
    for (const r of rows) {
      for (const p of r?.metadataParts || []) {
        const t = getText(p?.text);
        if (!t) continue;
        if (t.startsWith('@') && !handle) handle = t;
        else if ((t.includes('登録者') || t.includes('subscriber')) && !subscribers) subscribers = t;
        else if ((t.includes('動画') || t.includes('video')) && !videoCount) videoCount = t;
      }
    }
    description = vm.description?.descriptionPreviewViewModel?.description?.content || '';
    const avImgs =
      vm.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources || [];
    if (avImgs.length > 0) avatar = String(avImgs[avImgs.length - 1].url || '');
    const bnImgs = vm.banner?.imageBannerViewModel?.image?.sources || [];
    if (bnImgs.length > 0) banner = String(bnImgs[bnImgs.length - 1].url || '');
  }

  const c4 = data?.header?.c4TabbedHeaderRenderer;
  if (c4) {
    title = title || c4.title || '';
    handle = handle || getText(c4.channelHandleText);
    subscribers = subscribers || getText(c4.subscriberCountText);
    videoCount = videoCount || getText(c4.videosCountText);
    const avs = c4.avatar?.thumbnails || [];
    if (!avatar && avs.length > 0) avatar = String(avs[avs.length - 1].url || '');
    const bns = c4.banner?.thumbnails || [];
    if (!banner && bns.length > 0) banner = String(bns[bns.length - 1].url || '');
  }

  const tabsRaw = data?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
  const tabs: any[] = [];
  let activeParams = fallbackTabParams;
  let activeTabContent: any = null;
  for (const t of tabsRaw) {
    const tr = t?.tabRenderer;
    if (!tr?.title) continue;
    const params = String(tr.endpoint?.browseEndpoint?.params || '');
    if (!params && !tr.selected) continue;
    tabs.push({ title: String(tr.title), params, selected: Boolean(tr.selected) });
    if (tr.selected) {
      activeParams = params || activeParams;
      activeTabContent = tr.content;
    }
  }
  const videos = extractVideos(activeTabContent || data, true);
  const nextToken = extractContinuationToken(activeTabContent || data);
  return {
    info: {
      channelId,
      title: title || 'チャンネル',
      handle,
      subscribers,
      videoCount,
      description,
      avatar,
      banner,
      tabs,
      activeParams,
    },
    videos,
    nextToken,
  };
}

function getCodecPriority(mime: string): number {
  const m = String(mime || '').toLowerCase();
  if (m.includes('avc1')) return 3;
  if (m.includes('mp4') && !m.includes('av01')) return 2;
  if (m.includes('av01')) return 1;
  return 0;
}

function toProxiedHlsUrl(rawUrl: string): string {
  return `/api/hls/manifest?url=${encodeURIComponent(rawUrl)}`;
}

function toFastProxiedHlsUrl(rawUrl: string): string {
  return `/api/hls/fast-manifest?url=${encodeURIComponent(rawUrl)}`;
}

function toProxiedSegUrl(rawUrl: string): string {
  return `/api/hls/seg?url=${encodeURIComponent(rawUrl)}`;
}

// RAM cache for HLS segment 0 / init segments (0ms first-frame delivery)
const seg0Cache = new Map<string, { buf: Buffer; ct: string; expiresAt: number }>();
const SEG0_CACHE_MAX = 60;
const SEG0_CACHE_TTL_MS = 60_000;

function seg0CacheSet(url: string, buf: Buffer, ct: string): void {
  if (!buf || buf.length === 0 || buf.length > 4_000_000) return;
  if (seg0Cache.size >= SEG0_CACHE_MAX) {
    const oldest = seg0Cache.keys().next().value;
    if (oldest) seg0Cache.delete(oldest);
  }
  seg0Cache.set(url, { buf, ct: ct || 'video/mp2t', expiresAt: Date.now() + SEG0_CACHE_TTL_MS });
}

function seg0CacheGet(url: string): { buf: Buffer; ct: string } | null {
  const hit = seg0Cache.get(url);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    seg0Cache.delete(url);
    return null;
  }
  return { buf: hit.buf, ct: hit.ct };
}

function parseClientPlayer(p: any, clientKey: string): any | null {
  const sd = p?.streamingData;
  if (!sd) return null;

  const combined = (sd.formats || [])
    .filter((f: any) => f?.url)
    .map((f: any) => ({
      url: String(f.url),
      proxiedUrl: toProxiedSegUrl(String(f.url)),
      audioUrl: '',
      label: f.qualityLabel || (f.height ? `${f.height}p` : '360p'),
      height: Number(f.height || 360),
      hasAudio: true,
      codecScore: getCodecPriority(f.mimeType),
      clientKey,
    }))
    .sort((a: any, b: any) => b.height - a.height);

  const adaptive = (sd.adaptiveFormats || []).filter((f: any) => f?.url);
  const audioTracks = adaptive.filter((f: any) => String(f.mimeType || '').startsWith('audio/'));

  const audioMap = new Map<string, any>();
  const audioSorted = audioTracks
    .map((f: any) => {
      const m = String(f.mimeType || '').toLowerCase();
      const bitrate = Number(f.bitrate || f.averageBitrate || 0);
      const kbps = bitrate > 0 ? Math.round(bitrate / 1000) : 0;
      const isMp4 = m.includes('mp4a') || m.includes('mp4');
      const codecLabel = m.includes('mp4a') ? 'AAC' : m.includes('opus') ? 'Opus' : isMp4 ? 'M4A' : 'Audio';
      const label = kbps > 0 ? `${kbps}kbps (${codecLabel})` : codecLabel;
      return {
        url: String(f.url),
        proxiedUrl: toProxiedSegUrl(String(f.url)),
        audioUrl: '',
        label,
        height: 0,
        hasAudio: true,
        bitrate: kbps,
        codecScore: bitrate + (isMp4 ? 1000000 : 0),
        isAudioOnly: true,
        clientKey,
      };
    })
    .sort((a: any, b: any) => b.codecScore - a.codecScore);

  for (const a of audioSorted) {
    if (!audioMap.has(a.label)) audioMap.set(a.label, a);
  }
  const audioList = Array.from(audioMap.values());
  const bestAudio =
    audioSorted.find((f: any) => f.label.includes('AAC')) ||
    audioSorted.find((f: any) => f.label.includes('M4A')) ||
    audioSorted[0] ||
    null;

  const byLabel = new Map<string, any>();
  for (const f of adaptive) {
    const mime = String(f.mimeType || '');
    if (!mime.startsWith('video/')) continue;
    const label = f.qualityLabel || (f.height ? `${f.height}p` : '');
    if (!label) continue;
    const score = getCodecPriority(mime);
    const prev = byLabel.get(label);
    if (!prev || score > prev.codecScore) {
      byLabel.set(label, {
        url: String(f.url),
        proxiedUrl: toProxiedSegUrl(String(f.url)),
        audioUrl: bestAudio ? bestAudio.url : '',
        proxiedAudioUrl: bestAudio ? bestAudio.proxiedUrl : '',
        label,
        height: Number(f.height || 0),
        hasAudio: false,
        codecScore: score,
        clientKey,
      });
    }
  }
  const hqList = Array.from(byLabel.values()).sort((a, b) => b.height - a.height);
  const hlsManifestUrl = String(sd.hlsManifestUrl || '');

  return {
    clientKey,
    videoDetails: p.videoDetails || {},
    combined,
    hqList,
    audioList,
    hlsManifestUrl,
    status: p?.playabilityStatus?.status || 'UNKNOWN',
  };
}

function dedupeFormats(list: any[]): any[] {
  const out: any[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item?.url || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

async function probeRangeUrl(rawUrl: string): Promise<boolean> {
  if (!rawUrl) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3200);
  try {
    const target = rawUrl.includes('range=')
      ? rawUrl
      : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}range=0-1023`;
    const r = await fetch(target, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: controller.signal,
    });
    return r.ok || r.status === 206;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function extractFirstM3u8Uri(txt: string, base: string): string {
  const lines = String(txt || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m && m[1]) {
        try {
          return new URL(m[1], base).href;
        } catch {
          return m[1];
        }
      }
      continue;
    }
    try {
      return new URL(line, base).href;
    } catch {
      return line;
    }
  }
  return '';
}

function extractLowestVariantUri(masterText: string, base: string): string {
  const lines = String(masterText || '').split(/\r?\n/);
  let bestBw = Infinity;
  let bestUri = '';
  let lastBw = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const m = line.match(/BANDWIDTH=(\d+)/i);
      lastBw = m ? Number(m[1]) : 999_999_999;
      continue;
    }
    if (line.startsWith('#')) continue;
    let abs = line;
    try {
      abs = new URL(line, base).href;
    } catch {
      // keep raw
    }
    if (lastBw > 0 && lastBw < bestBw) {
      bestBw = lastBw;
      bestUri = abs;
    } else if (!bestUri) {
      bestUri = abs;
    }
    lastBw = 0;
  }
  return bestUri || extractFirstM3u8Uri(masterText, base);
}

function extractWarmableSegments(variantText: string, base: string): string[] {
  const out: string[] = [];
  const lines = String(variantText || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m && m[1]) {
        try {
          out.push(new URL(m[1], base).href);
        } catch {
          out.push(m[1]);
        }
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    try {
      out.push(new URL(line, base).href);
    } catch {
      out.push(line);
    }
    if (out.length >= 2) break;
  }
  return out;
}

async function warmSegmentIntoRam(segUrl: string, timeoutMs = 2800): Promise<boolean> {
  if (!segUrl) return false;
  if (seg0CacheGet(segUrl)) return true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(segUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15',
        Accept: '*/*',
      },
      signal: controller.signal,
    });
    if (!r.ok && r.status !== 206) return false;
    const len = Number(r.headers.get('content-length') || '0');
    if (len > 4_000_000) return true;
    const buf = Buffer.from(await r.arrayBuffer());
    const ct = r.headers.get('content-type') || 'video/mp2t';
    seg0CacheSet(segUrl, buf, ct);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Pre-warm master .m3u8 + lowest/fastest variant .m3u8 + init/seg0 bytes into RAM for 0ms TTFF
async function warmHlsManifestAndSeg0(manifestUrl: string): Promise<{ ok: boolean; fastVariantUrl: string }> {
  if (!manifestUrl) return { ok: false, fastVariantUrl: '' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res1 = await fetch(manifestUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15' },
      signal: controller.signal,
    });
    if (!res1.ok) return { ok: false, fastVariantUrl: '' };
    const text1 = await res1.text();
    const base1 = res1.url || manifestUrl;
    const rewritten1 = rewriteM3u8(text1, base1);
    cacheSet(`m3u8:${manifestUrl}`, rewritten1, 15_000);
    cacheSet(`m3u8:${base1}`, rewritten1, 15_000);

    // If master playlist declares separate audio/subtitle groups, keep master in fast cache so audio never drops!
    const hasSeparateMediaGroup = /#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(text1);
    if (hasSeparateMediaGroup) {
      cacheSet(`m3u8:fast:${manifestUrl}`, rewritten1, 15_000);
    }

    const variantUri = extractLowestVariantUri(text1, base1);
    if (!variantUri) {
      cacheSet(`m3u8:fast:${manifestUrl}`, rewritten1, 15_000);
      return { ok: true, fastVariantUrl: '' };
    }

    if (variantUri.includes('.m3u8') || variantUri.includes('hls_playlist') || variantUri.includes('/playlist/')) {
      const res2 = await fetch(variantUri, {
        headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15' },
        signal: controller.signal,
      });
      if (!res2.ok) {
        cacheSet(`m3u8:fast:${manifestUrl}`, rewritten1, 15_000);
        return { ok: true, fastVariantUrl: '' };
      }
      const text2 = await res2.text();
      const base2 = res2.url || variantUri;
      const rewritten2 = rewriteM3u8(text2, base2);
      cacheSet(`m3u8:${variantUri}`, rewritten2, 15_000);
      cacheSet(`m3u8:${base2}`, rewritten2, 15_000);
      if (!hasSeparateMediaGroup) {
        cacheSet(`m3u8:fast:${manifestUrl}`, rewritten2, 15_000);
      }

      // Fire seg0/init RAM warming in parallel (non-blocking)
      const segs = extractWarmableSegments(text2, base2);
      for (const s of segs) {
        warmSegmentIntoRam(s).catch(() => {});
      }
      return { ok: true, fastVariantUrl: variantUri };
    }

    // Already a media playlist
    cacheSet(`m3u8:fast:${manifestUrl}`, rewritten1, 15_000);
    const segs = extractWarmableSegments(text1, base1);
    for (const s of segs) {
      warmSegmentIntoRam(s).catch(() => {});
    }
    return { ok: true, fastVariantUrl: manifestUrl };
  } catch {
    return { ok: false, fastVariantUrl: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveStreamsFast(videoId: string, gl: string, hl: string): Promise<any> {
  const t0 = Date.now();
  const clientOrder = [
    'ANDROID_VR',
    'IOS',
    'ANDROID',
    'ANDROID_VR_ALT',
    'VISIONOS',
    'IOS_ALT',
    'ANDROID_SDKLESS',
    'TVHTML5',
  ];
  const diag: string[] = [];

  async function fetchClientFast(clientKey: string): Promise<any | null> {
    try {
      let p = await ytInnerTube(
        'player',
        { videoId, contentCheckOk: true, racyCheckOk: true },
        clientKey,
        gl,
        hl,
        3600,
      );
      let status = p?.playabilityStatus?.status || 'NO_STATUS';

      if (status === 'LOGIN_REQUIRED' || status === 'UNPLAYABLE') {
        const vRes = await ytInnerTube('visitor_id', {}, clientKey, gl, hl, 1800).catch(() => null);
        if (vRes?.responseContext?.visitorData) {
          p = await ytInnerTube(
            'player',
            { videoId, contentCheckOk: true, racyCheckOk: true },
            clientKey,
            gl,
            hl,
            3600,
          );
          status = p?.playabilityStatus?.status || 'NO_STATUS';
        }
      }

      const parsed = parseClientPlayer(p, clientKey);
      if (
        !parsed ||
        (!parsed.hlsManifestUrl &&
          parsed.combined.length === 0 &&
          parsed.hqList.length === 0 &&
          parsed.audioList.length === 0)
      ) {
        diag.push(`${clientKey}:${status}`);
        return null;
      }

      parsed.status = status;
      diag.push(
        `${clientKey}:${status}` +
          (parsed.hlsManifestUrl ? '(hls)' : '') +
          (parsed.combined.length ? `(mux:${parsed.combined.length})` : '') +
          (parsed.hqList.length ? `(hq:${parsed.hqList.length})` : ''),
      );
      return parsed;
    } catch {
      diag.push(`${clientKey}:ERR`);
      return null;
    }
  }

  // Strictly race HLS-capable clients FIRST via Promise.any so BOTH horizontal & Shorts get real ultra-fast HLS!
  const hlsBatch = ['IOS', 'IOS_ALT', 'VISIONOS'].map((k) => fetchClientFast(k));
  const backupBatch = ['ANDROID_VR', 'ANDROID', 'ANDROID_VR_ALT', 'ANDROID_SDKLESS', 'TVHTML5'].map((k) =>
    fetchClientFast(k),
  );

  let fastHlsWinner: any | null = null;
  try {
    fastHlsWinner = await Promise.any(
      hlsBatch.map((pr) =>
        pr.then((res) => {
          if (res && res.hlsManifestUrl) return res;
          throw new Error('no-hls');
        }),
      ),
    );
  } catch {
    fastHlsWinner = null;
  }

  let results: any[] = [];
  if (fastHlsWinner) {
    results = [fastHlsWinner];
    // Immediately warm master + fastest variant + seg0 into RAM (0ms when player loads!)
    warmHlsManifestAndSeg0(fastHlsWinner.hlsManifestUrl).catch(() => {});
  } else {
    // Only if ALL HLS clients failed/omitted hlsManifestUrl, use fastest backup client
    const allSettled = await Promise.allSettled([...hlsBatch, ...backupBatch]);
    results = allSettled
      .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled' && Boolean(r.value))
      .map((r) => r.value);
    results.sort((a, b) => clientOrder.indexOf(a.clientKey) - clientOrder.indexOf(b.clientKey));
    const firstHls = results.find((r) => r.hlsManifestUrl);
    if (firstHls?.hlsManifestUrl) {
      warmHlsManifestAndSeg0(firstHls.hlsManifestUrl).catch(() => {});
    }
  }

  const bestDetails = results.find((r) => r.videoDetails?.title)?.videoDetails || {};
  const hlsRes = results.find((r) => r.hlsManifestUrl) || null;
  const hlsManifestUrl = hlsRes?.hlsManifestUrl || '';

  const combined = dedupeFormats(results.flatMap((r) => r.combined || []));
  const hqList = dedupeFormats(results.flatMap((r) => r.hqList || []));
  const audioList = dedupeFormats(results.flatMap((r) => r.audioList || []));
  const winner = hlsRes || results[0];

  // If we have an HLS manifest, kick off immediate background probe/warm
  if (hlsManifestUrl) {
    probeRangeUrl(hlsManifestUrl).catch(() => {});
  }

  return {
    videoId,
    clientKey: winner?.clientKey || 'ANDROID_VR',
    resolveMs: Date.now() - t0,
    videoDetails: {
      title: bestDetails.title,
      author: bestDetails.author,
      channelId: bestDetails.channelId,
      viewCount: bestDetails.viewCount,
      lengthSeconds: bestDetails.lengthSeconds,
      shortDescription: bestDetails.shortDescription,
      isLiveContent: Boolean(bestDetails.isLiveContent),
    },
    hlsManifestUrl,
    proxiedHlsManifestUrl: hlsManifestUrl ? toProxiedHlsUrl(hlsManifestUrl) : '',
    fastHlsManifestUrl: hlsManifestUrl ? toFastProxiedHlsUrl(hlsManifestUrl) : '',
    combined,
    hqList,
    audioList,
    diag: diag.join(' / '),
  };
}

// Helper: rewrite HLS playlist URIs so hls.js fetches playlists via /api/hls/manifest and segments via /api/hls/seg
function isHlsPlaylistUrl(absUrl: string): boolean {
  const lower = absUrl.toLowerCase();
  if (lower.includes('hls_seg') || /\.(ts|m4s|mp4|aac|mp3|cmfv|cmfa|vtt)(\?|$)/.test(lower)) {
    return false;
  }
  return (
    lower.includes('.m3u8') ||
    lower.includes('hls_playlist') ||
    lower.includes('/playlist/') ||
    lower.includes('/api/manifest/hls_')
  );
}

function rewriteM3u8(manifestText: string, baseUrl: string): string {
  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        const isMediaTag = /^#EXT-X-MEDIA:/i.test(trimmed);
        return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
          try {
            const abs = new URL(uri, baseUrl).href;
            const asPlaylist = isMediaTag || isHlsPlaylistUrl(abs);
            return `URI="${asPlaylist ? toProxiedHlsUrl(abs) : toProxiedSegUrl(abs)}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        const abs = new URL(trimmed, baseUrl).href;
        return isHlsPlaylistUrl(abs) ? toProxiedHlsUrl(abs) : toProxiedSegUrl(abs);
      } catch {
        return line;
      }
    })
    .join('\n');
}

// Script-safe HTML rewriter for `see` so real website UIs, CSS, fonts, and srcset render properly
function rewriteHtmlForProxy(html: string, baseUrl: string, useXor: boolean): string {
  const wrapUrl = (raw: string): string => {
    const s = raw.trim();
    if (!s || /^(data:|javascript:|mailto:|tel:|blob:|#)/i.test(s)) return raw;
    try {
      const abs = new URL(s, baseUrl).href;
      if (!/^https?:\/\//i.test(abs)) return raw;
      if (useXor) {
        const enc = encodeURIComponent(abs);
        let xored = '';
        for (let i = 0; i < enc.length; i++) {
          xored += i % 2 === 1 ? String.fromCharCode(enc[i].charCodeAt(0) ^ 2) : enc[i];
        }
        return `/api/proxy?u=${encodeURIComponent(encodeURIComponent(xored))}&codec=xor`;
      }
      return `/api/proxy?url=${encodeURIComponent(abs)}&codec=plain`;
    } catch {
      return raw;
    }
  };

  const rewriteCssBlock = (css: string): string =>
    css
      .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, q, val) => {
        if (/^(data:|#)/i.test(val.trim())) return _m;
        return `url(${q}${wrapUrl(val)}${q})`;
      })
      .replace(/@import\s+(["'])([^"']+)\1/gi, (_m, q, val) => `@import ${q}${wrapUrl(val)}${q}`);

  // Temporarily stash <script> blocks so CSS/HTML regexes NEVER corrupt JavaScript code!
  const scripts: string[] = [];
  let out = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (block) => {
    // Still rewrite external script src attribute safely while preserving inline JS untouched
    const fixedTag = block.replace(/^(<script\b[^>]*?)(\ssrc=["']([^"']+)["'])/i, (_m, start, _full, val) => {
      return `${start} src="${wrapUrl(val)}"`;
    }).replace(/\s+integrity=["'][^"']*["']/gi, '').replace(/\s+crossorigin(=["'][^"']*["'])?/gi, '');
    const token = `__SEE_SCRIPT_${scripts.length}__`;
    scripts.push(fixedTag);
    return token;
  });

  // Strip upstream <base>, meta CSP & frame blockers so /api/proxy/* URLs ALWAYS resolve to our proxy!
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/<meta[^>]+http-equiv=["']?(content-security-policy|x-frame-options)["']?[^>]*>/gi, '');
  // Remove SRI integrity / crossorigin that block rewritten assets
  out = out.replace(/\s+integrity=["'][^"']*["']/gi, '');
  out = out.replace(/\s+crossorigin(=["'][^"']*["'])?/gi, '');

  // Rewrite <style> blocks
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open, body, close) => {
    return `${open}${rewriteCssBlock(body)}${close}`;
  });

  // Rewrite inline style="...url(...)..."
  out = out.replace(/\bstyle=(["'])([\s\S]*?)\1/gi, (_m, q, val) => {
    return `style=${q}${rewriteCssBlock(val)}${q}`;
  });

  // Rewrite srcset (multiple comma-separated URLs + descriptors)
  out = out.replace(/\bsrcset=(["'])([^"']+)\1/gi, (_m, q, val) => {
    const rewritten = val
      .split(',')
      .map((part: string) => {
        const trimmed = part.trim();
        if (!trimmed) return '';
        const spaceIdx = trimmed.search(/\s/);
        if (spaceIdx === -1) return wrapUrl(trimmed);
        const u = trimmed.slice(0, spaceIdx);
        const desc = trimmed.slice(spaceIdx);
        return `${wrapUrl(u)}${desc}`;
      })
      .filter(Boolean)
      .join(', ');
    return `srcset=${q}${rewritten}${q}`;
  });

  // Rewrite href, src, action, poster, data-src, data-original attributes (avoid double-rewriting)
  out = out.replace(/\b(href|src|action|poster|data-src|data-original)=(["'])([^"']+)\2/gi, (_m, attr, q, val) => {
    if (String(val).trim().startsWith('/api/proxy?')) return _m;
    return `${attr}=${q}${wrapUrl(val)}${q}`;
  });

  // Restore untouched <script> blocks
  out = out.replace(/__SEE_SCRIPT_(\d+)__/g, (_m, i) => scripts[Number(i)] || '');

  // Inject lightweight client interceptor so clicks & title updates sync with `see` bar (safe in opaque sandbox!)
  const safeUrlLiteral = JSON.stringify(baseUrl).replace(/</g, '\\u003c');
  const injected = `<script>
(function(){
  try {
    window.parent.postMessage({ type: 'SEE_NAV', url: ${safeUrlLiteral}, title: document.title || '' }, '*');
  } catch (e) {}
  document.addEventListener('click', function(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    var h = a.getAttribute('href') || '';
    if (h.indexOf('/api/proxy?') === 0) {
      try {
        var qs = h.split('?')[1] || '';
        var p = new URLSearchParams(qs);
        var raw = p.get('url') || '';
        if (raw) window.parent.postMessage({ type: 'SEE_NAV', url: raw, title: '' }, '*');
      } catch (e) {}
    }
  }, true);
})();
</script>`;

  if (/<\/body>/i.test(out)) {
    out = out.replace(/<\/body>/i, `${injected}</body>`);
  } else {
    out += injected;
  }
  return out;
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');

  // --- API: Feed ---
  app.get('/api/yt/feed', async (req: Request, res: Response) => {
    const category = String(req.query.category || 'trend').toLowerCase();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    const cacheKey = `feed:${category}:${gl}:${hl}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      let videos: any[] = [];
      let nextToken = '';
      if (category === 'trend') {
        const [browseRes, searchRes] = await Promise.allSettled([
          ytInnerTube('browse', { browseId: 'FEtrending' }, 'WEB', gl, hl, 6000),
          ytInnerTube(
            'search',
            { query: CATEGORY_QUERIES.trend[gl] || CATEGORY_QUERIES.trend.JP, params: 'EgIQAQ==' },
            'WEB',
            gl,
            hl,
            6000,
          ),
        ]);
        if (browseRes.status === 'fulfilled') {
          videos = extractVideos(browseRes.value);
          nextToken = extractContinuationToken(browseRes.value);
        }
        if (videos.length < 8 && searchRes.status === 'fulfilled') {
          videos = extractVideos(searchRes.value);
          nextToken = extractContinuationToken(searchRes.value);
        }
      } else {
        const catMap = CATEGORY_QUERIES[category] || CATEGORY_QUERIES.music;
        const query = catMap[gl] || catMap.JP;
        const data = await ytInnerTube(
          'search',
          { query, params: category === 'shorts' ? 'EgIYAQ==' : 'EgIQAQ==' },
          'WEB',
          gl,
          hl,
        );
        videos = extractVideos(data, category === 'shorts');
        nextToken = extractContinuationToken(data);
      }

      const payload = { videos, nextToken, cached: false };
      cacheSet(cacheKey, { ...payload, cached: true }, 90_000);
      res.json(payload);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Feed fetch failed', videos: [] });
    }
  });

  // --- API: Search ---
  app.get('/api/yt/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const continuation = String(req.query.continuation || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    const filter = String(req.query.filter || 'video');

    if (!q && !continuation) return res.json({ videos: [], nextToken: '' });

    const cacheKey = `search:${filter}:${gl}:${hl}:${q}:${continuation}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      const payloadBody = continuation
        ? { continuation }
        : { query: q, params: filter === 'shorts' ? 'EgIYAQ==' : 'EgIQAQ==' };
      const data = await ytInnerTube('search', payloadBody, 'WEB', gl, hl);
      const videos = extractVideos(data, filter === 'shorts');
      const nextToken = extractContinuationToken(data);
      const out = { videos, nextToken };
      cacheSet(cacheKey, out, 60_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Search failed', videos: [] });
    }
  });

  // --- API: Search Suggestions ---
  app.get('/api/yt/suggest', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!q) return res.json({ suggestions: [] });
    const cacheKey = `sug:${hl}:${q}`;
    const cached = cacheGet<string[]>(cacheKey);
    if (cached) return res.json({ suggestions: cached });

    try {
      const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=${encodeURIComponent(hl)}&q=${encodeURIComponent(q)}`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return res.json({ suggestions: [] });
      const data = (await r.json()) as any[];
      const suggestions = Array.isArray(data?.[1]) ? data[1].slice(0, 10).map(String) : [];
      cacheSet(cacheKey, suggestions, 120_000);
      res.json({ suggestions });
    } catch {
      res.json({ suggestions: [] });
    }
  });

  // --- API: Shorts Feed ---
  app.get('/api/yt/shorts', async (req: Request, res: Response) => {
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    const continuation = String(req.query.continuation || '').trim();
    const seed = String(req.query.q || '').trim();
    const cacheKey = `shorts:${gl}:${hl}:${seed}:${continuation}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      const query = seed || (CATEGORY_QUERIES.shorts[gl] || CATEGORY_QUERIES.shorts.JP);
      const data = continuation
        ? await ytInnerTube('search', { continuation }, 'WEB', gl, hl, 5000)
        : await ytInnerTube('search', { query }, 'WEB', gl, hl, 5000);
      const shorts = extractVideos(data, true);
      const nextToken = extractContinuationToken(data);
      const out = { shorts, nextToken };
      cacheSet(cacheKey, out, 60_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Shorts fetch failed', shorts: [] });
    }
  });

  // --- API: Shorts Comments-ONLY Fast Fetch ("コメンだけ取得") ---
  app.get('/api/yt/shorts/comments', async (req: Request, res: Response) => {
    const videoId = String(req.query.videoId || '').trim();
    const continuation = String(req.query.continuation || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);

    if (!continuation && !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return res.status(400).json({ error: 'Invalid videoId', items: [], nextToken: '' });
    }

    const cacheKey = `scomments:${gl}:${hl}:${videoId}:${continuation}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      let token = continuation;
      if (!token) {
        const tokKey = `ctok:${gl}:${hl}:${videoId}`;
        token = cacheGet<string>(tokKey) || '';
        if (!token) {
          const nextData = await ytInnerTube('next', { videoId }, 'WEB', gl, hl, 5500);
          token = extractCommentTokenOnly(nextData);
          if (token) cacheSet(tokKey, token, 300_000);
        }
      }
      if (!token) {
        return res.json({ items: [], nextToken: '' });
      }
      const cData = await ytInnerTube('next', { continuation: token }, 'WEB', gl, hl, 6000);
      const page = extractCommentsPage(cData);
      const out = {
        items: page.items,
        nextToken: page.nextToken && page.nextToken !== token ? page.nextToken : '',
      };
      cacheSet(cacheKey, out, 60_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Comments fetch failed', items: [], nextToken: '' });
    }
  });

  // --- API: Parallel Fast Stream Resolver ---
  app.get('/api/yt/stream', async (req: Request, res: Response) => {
    const videoId = String(req.query.videoId || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return res.status(400).json({ error: 'Invalid videoId' });
    }

    const forceFresh = req.query.fresh === '1';
    const cacheKey = `stream:${gl}:${hl}:${videoId}`;
    if (!forceFresh) {
      const cached = cacheGet<any>(cacheKey);
      if (cached) return res.json(cached);
    }

    try {
      const info = await resolveStreamsFast(videoId, gl, hl);
      // Cache for 10 min (YouTube signed URLs last ~6h)
      cacheSet(cacheKey, info, 600_000);
      res.json(info);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Stream resolution failed' });
    }
  });

  // --- API: Hover Prefetch (drives click-to-play T_resolve -> 0ms!) ---
  app.get('/api/yt/prefetch', (req: Request, res: Response) => {
    const videoId = String(req.query.videoId || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return res.status(400).json({ ok: false });
    }
    const cacheKey = `stream:${gl}:${hl}:${videoId}`;
    if (!cacheGet<any>(cacheKey)) {
      resolveStreamsFast(videoId, gl, hl)
        .then((info) => cacheSet(cacheKey, info, 600_000))
        .catch(() => {});
    }
    res.status(204).end();
  });

  // --- API: Watch Metadata + Related + Comment Token ---
  app.get('/api/yt/watch', async (req: Request, res: Response) => {
    const videoId = String(req.query.videoId || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return res.status(400).json({ error: 'Invalid videoId' });
    }
    const cacheKey = `watch:${gl}:${hl}:${videoId}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      const nextData = await ytInnerTube('next', { videoId }, 'WEB', gl, hl);
      const meta = extractWatchMeta(nextData);
      if (meta.commentToken) {
        cacheSet(`ctok:${gl}:${hl}:${videoId}`, meta.commentToken, 300_000);
      }
      cacheSet(cacheKey, meta, 120_000);
      res.json(meta);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Watch metadata failed' });
    }
  });

  // --- API: Comments / Replies / Related continuation ---
  app.get('/api/yt/comments', async (req: Request, res: Response) => {
    const continuation = String(req.query.continuation || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!continuation) return res.json({ items: [], nextToken: '' });

    const cacheKey = `cmt:${gl}:${hl}:${continuation}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    try {
      const cData = await ytInnerTube('next', { continuation }, 'WEB', gl, hl);
      const page = extractCommentsPage(cData);
      const out = {
        items: page.items,
        nextToken: page.nextToken && page.nextToken !== continuation ? page.nextToken : '',
      };
      cacheSet(cacheKey, out, 90_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Comments failed', items: [], nextToken: '' });
    }
  });

  app.get('/api/yt/related-more', async (req: Request, res: Response) => {
    const continuation = String(req.query.continuation || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);
    if (!continuation) return res.json({ videos: [], nextToken: '' });
    try {
      const rData = await ytInnerTube('next', { continuation }, 'WEB', gl, hl);
      res.json({
        videos: extractVideos(rData),
        nextToken: extractContinuationToken(rData),
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Related continuation failed', videos: [], nextToken: '' });
    }
  });

  // --- API: Channel ---
  app.get('/api/yt/channel', async (req: Request, res: Response) => {
    const channelId = String(req.query.channelId || '').trim();
    const params = String(req.query.params || '').trim();
    const continuation = String(req.query.continuation || '').trim();
    const gl = String(req.query.gl || 'JP').slice(0, 5);
    const hl = String(req.query.hl || 'ja').slice(0, 10);

    try {
      if (continuation) {
        const cData = await ytInnerTube('browse', { continuation }, 'WEB', gl, hl);
        return res.json({
          videos: extractVideos(cData, true),
          nextToken: extractContinuationToken(cData),
        });
      }
      if (!channelId) return res.status(400).json({ error: 'Missing channelId' });

      const cacheKey = `ch:${gl}:${hl}:${channelId}:${params}`;
      const cached = cacheGet<any>(cacheKey);
      if (cached) return res.json(cached);

      const data = await ytInnerTube(
        'browse',
        params ? { browseId: channelId, params } : { browseId: channelId },
        'WEB',
        gl,
        hl,
      );
      let parsed = parseChannelBrowse(data, channelId, params);
      if (params && parsed.videos.length === 0 && parsed.info.tabs.length === 0) {
        const fallbackData = await ytInnerTube('browse', { browseId: channelId }, 'WEB', gl, hl);
        parsed = parseChannelBrowse(fallbackData, channelId, '');
      }
      cacheSet(cacheKey, parsed, 120_000);
      res.json(parsed);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Channel fetch failed' });
    }
  });

  // --- API: Ultra-Fast HLS Manifest Rewriter (RAM-cached, CORS-free for hls.js) ---
  app.get('/api/hls/manifest', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const validated = await validateExternalUrl(rawUrl, true);
    if (!validated) return res.status(400).send('Invalid HLS manifest URL');

    const cached = cacheGet<string>(`m3u8:${validated.href}`);
    if (cached) {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=10');
      res.setHeader('X-Hls-Cache', 'HIT');
      return res.send(cached);
    }

    try {
      const upstream = await fetch(validated.href, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15',
          Accept: '*/*',
        },
      });
      if (!upstream.ok) return res.status(upstream.status).send('Upstream HLS error');
      const text = await upstream.text();
      const base = upstream.url || validated.href;
      const rewritten = rewriteM3u8(text, base);
      cacheSet(`m3u8:${validated.href}`, rewritten, 12_000);
      // Fire-and-forget warm for the fastest variant + segment 0
      const lowVariant = extractLowestVariantUri(text, base);
      if (lowVariant && (lowVariant.includes('.m3u8') || lowVariant.includes('playlist'))) {
        warmHlsManifestAndSeg0(validated.href).catch(() => {});
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=10');
      res.setHeader('X-Hls-Cache', 'MISS');
      res.send(rewritten);
    } catch {
      res.status(502).send('HLS manifest fetch failed');
    }
  });

  // --- API: Zero-Round-Trip Fast Variant Manifest (skips master->variant hop for Shorts/instant start) ---
  app.get('/api/hls/fast-manifest', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const validated = await validateExternalUrl(rawUrl, true);
    if (!validated) return res.status(400).send('Invalid HLS manifest URL');

    const fastCached = cacheGet<string>(`m3u8:fast:${validated.href}`);
    if (fastCached) {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=10');
      res.setHeader('X-Hls-Cache', 'FAST-HIT');
      return res.send(fastCached);
    }

    try {
      await warmHlsManifestAndSeg0(validated.href);
      const body =
        cacheGet<string>(`m3u8:fast:${validated.href}`) ||
        cacheGet<string>(`m3u8:${validated.href}`);
      if (!body) return res.status(502).send('Fast manifest unavailable');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=10');
      res.setHeader('X-Hls-Cache', 'FAST-MISS');
      res.send(body);
    } catch {
      res.status(502).send('Fast manifest fetch failed');
    }
  });

  // --- API: Ultra-Fast HLS / MP4 Segment Streaming Proxy (RAM seg0 HIT + keep-alive Range) ---
  app.get('/api/hls/seg', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const validated = await validateExternalUrl(rawUrl, true);
    if (!validated) return res.status(400).send('Invalid media URL');

    // Instant 0ms serve from seg0 RAM cache when non-range request hits pre-warmed segment
    if (!req.headers.range) {
      const segHit = seg0CacheGet(validated.href) || seg0CacheGet(rawUrl);
      if (segHit) {
        res.setHeader('Content-Type', segHit.ct);
        res.setHeader('Content-Length', String(segHit.buf.length));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.setHeader('X-Hls-Cache', 'SEG0-HIT');
        return res.status(200).send(segHit.buf);
      }
    }

    const isHttps = validated.protocol === 'https:';
    const lib = isHttps ? https : http;
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: '*/*',
    };
    if (typeof req.headers.range === 'string') {
      headers.Range = req.headers.range;
    }

    const upstreamReq = lib.request(
      validated,
      { method: 'GET', headers, agent: isHttps ? httpsAgent : httpAgent },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        res.status(status);
        const passHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
        for (const h of passHeaders) {
          const v = upstreamRes.headers[h];
          if (v) res.setHeader(h, v);
        }
        res.setHeader('Cache-Control', 'public, max-age=300');
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on('error', () => {
      if (!res.headersSent) res.status(502).send('Segment stream error');
    });
    req.on('close', () => {
      upstreamReq.destroy();
    });
    upstreamReq.end();
  });

  // --- API: DuckDuckGo Predictive Search Suggestions for `see` ---
  app.get('/api/see/suggest', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ suggestions: [] });
    const cacheKey = `ddg_sug:${q}`;
    const cached = cacheGet<string[]>(cacheKey);
    if (cached) return res.json({ suggestions: cached });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const url = `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list&kl=jp-jp`;
      const r = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!r.ok) return res.json({ suggestions: [] });
      const data = (await r.json()) as any;
      const list: string[] = Array.isArray(data?.[1])
        ? data[1].slice(0, 8).map(String)
        : Array.isArray(data)
          ? data.map((x: any) => String(x?.phrase || '')).filter(Boolean).slice(0, 8)
          : [];
      cacheSet(cacheKey, list, 120_000);
      res.json({ suggestions: list });
    } catch {
      res.json({ suggestions: [] });
    } finally {
      clearTimeout(timer);
    }
  });

  // --- API: Native Rich DuckDuckGo Search for `see` ---
  app.get('/api/see/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    if (!q) return res.json({ query: '', results: [], page: 1, hasNext: false });

    const cacheKey = `ddg:${page}:${q}`;
    const cached = cacheGet<any>(cacheKey);
    if (cached) return res.json(cached);

    const decodeEntities = (s: string): string =>
      s
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .trim();

    const extractRealUrl = (rawHref: string): string => {
      try {
        if (rawHref.startsWith('//')) rawHref = `https:${rawHref}`;
        const u = new URL(rawHref);
        const uddg = u.searchParams.get('uddg');
        if (uddg) return decodeURIComponent(uddg);
        return u.href;
      } catch {
        return rawHref;
      }
    };

    try {
      const offset = (page - 1) * 30;
      const ddgHtmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=jp-jp${
        offset > 0 ? `&s=${offset}` : ''
      }`;
      const ddgApiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`;

      const [htmlRes, apiRes] = await Promise.allSettled([
        fetch(ddgHtmlUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
          },
        }).then((r) => r.text()),
        page === 1
          ? fetch(ddgApiUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then((r) => r.json())
          : Promise.resolve(null),
      ]);

      const results: { title: string; url: string; domain: string; snippet: string }[] = [];
      let hasNext = false;

      if (htmlRes.status === 'fulfilled') {
        const html = htmlRes.value;
        hasNext = html.includes('name="s"') && html.includes('value="Next"');
        const linkRegex = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const snippetRegex = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;

        const links: { href: string; title: string }[] = [];
        let m: RegExpExecArray | null;
        while ((m = linkRegex.exec(html)) !== null) {
          const href = extractRealUrl(m[1].replace(/&amp;/g, '&'));
          const title = decodeEntities(m[2]);
          if (href && title && /^https?:\/\//i.test(href)) {
            links.push({ href, title });
          }
        }
        const snippets: string[] = [];
        while ((m = snippetRegex.exec(html)) !== null) {
          snippets.push(decodeEntities(m[1]));
        }

        const seen = new Set<string>();
        links.forEach((l, i) => {
          if (seen.has(l.href)) return;
          seen.add(l.href);
          let domain = l.href;
          try {
            domain = new URL(l.href).hostname.replace(/^www\./, '');
          } catch {
            // keep raw
          }
          results.push({
            title: l.title,
            url: l.href,
            domain,
            snippet: snippets[i] || '',
          });
        });
      }

      let instantTitle = '';
      let instantAbstract = '';
      let instantUrl = '';
      if (apiRes.status === 'fulfilled' && apiRes.value) {
        const j: any = apiRes.value;
        if (j.AbstractText) {
          instantTitle = String(j.Heading || q);
          instantAbstract = String(j.AbstractText);
          instantUrl = String(j.AbstractURL || '');
        }
      }

      const payload = { query: q, instantTitle, instantAbstract, instantUrl, results, page, hasNext };
      cacheSet(cacheKey, payload, 120_000);
      res.json(payload);
    } catch (err: any) {
      res.status(502).json({
        query: q,
        results: [],
        page,
        hasNext: false,
        error: err?.message || 'Search failed',
      });
    }
  });

  // --- API: Clean Reader View for `see` ---
  app.get('/api/see/reader', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const validated = await validateExternalUrl(rawUrl, false);
    if (!validated) return res.status(400).json({ error: 'Invalid URL' });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      let currentUrl = validated.href;
      let resp: globalThis.Response | null = null;
      for (let hop = 0; hop < 4; hop++) {
        const r = await fetch(currentUrl, {
          redirect: 'manual',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
          },
          signal: controller.signal,
        });
        if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
          const next = await validateExternalUrl(new URL(r.headers.get('location')!, currentUrl).href, false);
          if (!next) return res.status(403).json({ error: 'Blocked redirect' });
          currentUrl = next.href;
          continue;
        }
        resp = r;
        break;
      }
      if (!resp) return res.status(508).json({ error: 'Too many redirects' });
      const html = await resp.text();
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = (titleMatch ? titleMatch[1] : currentUrl)
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim();

      const cleaned = html
        .replace(/<(script|style|noscript|svg|nav|footer|aside|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ');

      const paragraphs: string[] = [];
      const pRegex = /<(p|h1|h2|h3|li)[^>]*>([\s\S]*?)<\/\1>/gi;
      let m: RegExpExecArray | null;
      while ((m = pRegex.exec(cleaned)) !== null && paragraphs.length < 120) {
        const text = m[2]
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&nbsp;/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (text.length >= 18) paragraphs.push(text);
      }

      res.json({ title, url: currentUrl, paragraphs });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Reader fetch failed' });
    } finally {
      clearTimeout(timer);
    }
  });

  // --- API: Ultra-Fast Cached & Deduped `see` Web Proxy ---
  const proxyAssetCache = new Map<string, { buf: Buffer; ct: string; status: number; expiresAt: number }>();
  const proxyInFlight = new Map<string, Promise<{ buf: Buffer; ct: string; status: number; ttlMs: number }>>();

  function saveProxyCache(key: string, buf: Buffer, ct: string, status: number, ttlMs: number): void {
    if (proxyAssetCache.size >= 400) {
      const oldest = proxyAssetCache.keys().next().value;
      if (oldest) proxyAssetCache.delete(oldest);
    }
    proxyAssetCache.set(key, { buf, ct, status, expiresAt: Date.now() + ttlMs });
  }

  app.get('/api/proxy', async (req: Request, res: Response) => {
    const t0 = Date.now();
    const codec = String(req.query.codec || 'plain');
    let rawUrl = String(req.query.url || '').trim();
    if (!rawUrl && req.query.u) {
      rawUrl = xorDecode(String(req.query.u));
    }
    if (!rawUrl) {
      return res.status(400).send('Missing target URL');
    }

    const cacheKey = `${codec}:${rawUrl}`;
    const hit = proxyAssetCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      res.setHeader('Content-Type', hit.ct);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-See-Cache', 'HIT');
      res.setHeader('X-See-Ms', String(Date.now() - t0));
      return res.status(hit.status).send(hit.buf);
    }

    const validated = await validateExternalUrl(rawUrl, false);
    if (!validated) {
      return res
        .status(400)
        .send(
          '<!doctype html><html lang="ja"><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;max-width:420px;padding:24px"><h2 style="margin:0 0 8px">接続できないURLです</h2><p style="color:#a1a1aa;font-size:14px">有効な公開 http / https URL のみ表示できます。</p></div></body></html>',
        );
    }

    try {
      let job = proxyInFlight.get(cacheKey);
      if (!job) {
        job = (async () => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 8500);
          try {
            let currentUrl = validated.href;
            let upstream: globalThis.Response | null = null;
            const reqHeaders: Record<string, string> = {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              Accept: String(
                req.headers.accept ||
                  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
              ),
              'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
            };

            for (let hop = 0; hop < 5; hop++) {
              const resp = await fetch(currentUrl, {
                redirect: 'manual',
                headers: reqHeaders,
                signal: controller.signal,
              });
              if (resp.status >= 300 && resp.status < 400) {
                const loc = resp.headers.get('location');
                if (!loc) {
                  upstream = resp;
                  break;
                }
                const nextAbs = new URL(loc, currentUrl).href;
                const nextValid = await validateExternalUrl(nextAbs, false);
                if (!nextValid) {
                  throw Object.assign(new Error('Blocked redirect target'), { status: 403 });
                }
                currentUrl = nextValid.href;
                continue;
              }
              upstream = resp;
              break;
            }

            if (!upstream) {
              throw Object.assign(new Error('Too many redirects'), { status: 508 });
            }
            const finalUrl = currentUrl;
            const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
            const lowerUrl = finalUrl.toLowerCase();
            const isCss = contentType.includes('text/css') || /\.css(\?|$)/.test(lowerUrl);

            if (contentType.includes('text/html')) {
              const html = await upstream.text();
              const rewritten = rewriteHtmlForProxy(html, finalUrl, codec === 'xor');
              const buf = Buffer.from(rewritten, 'utf8');
              if (upstream.ok && buf.length < 1_500_000) {
                saveProxyCache(cacheKey, buf, contentType, upstream.status, 45_000);
              }
              return { buf, ct: contentType, status: upstream.status, ttlMs: 45_000 };
            }

            if (isCss) {
              const css = await upstream.text();
              const rewritten = css
                .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, q, val) => {
                  const trimmed = String(val).trim();
                  if (/^(data:|#)/i.test(trimmed)) return _m;
                  try {
                    const abs = new URL(trimmed, finalUrl).href;
                    return `url(${q}/api/proxy?url=${encodeURIComponent(abs)}&codec=plain${q})`;
                  } catch {
                    return _m;
                  }
                })
                .replace(/@import\s+(["'])([^"']+)\1/gi, (_m, q, val) => {
                  try {
                    const abs = new URL(val, finalUrl).href;
                    return `@import ${q}/api/proxy?url=${encodeURIComponent(abs)}&codec=plain${q}`;
                  } catch {
                    return _m;
                  }
                });
              const buf = Buffer.from(rewritten, 'utf8');
              if (upstream.ok && buf.length < 1_200_000) {
                saveProxyCache(cacheKey, buf, contentType.includes('css') ? contentType : 'text/css; charset=utf-8', upstream.status, 1_800_000);
              }
              return {
                buf,
                ct: contentType.includes('css') ? contentType : 'text/css; charset=utf-8',
                status: upstream.status,
                ttlMs: 1_800_000,
              };
            }

            const buf = Buffer.from(await upstream.arrayBuffer());
            const isStatic = /(image|font|javascript|svg|json|octet-stream)/.test(contentType) || /\.(js|mjs|png|jpg|jpeg|webp|gif|svg|woff2?|ico)(\?|$)/.test(lowerUrl);
            const ttlMs = upstream.ok && isStatic && buf.length < 2_000_000 ? 1_800_000 : 0;
            if (ttlMs > 0) {
              saveProxyCache(cacheKey, buf, contentType, upstream.status, ttlMs);
            }
            return { buf, ct: contentType, status: upstream.status, ttlMs };
          } finally {
            clearTimeout(timer);
          }
        })();
        proxyInFlight.set(cacheKey, job);
      }

      const result = await job.finally(() => {
        if (proxyInFlight.get(cacheKey) === job) proxyInFlight.delete(cacheKey);
      });

      res.setHeader('Content-Type', result.ct);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-See-Cache', 'MISS');
      res.setHeader('X-See-Ms', String(Date.now() - t0));
      if (result.ttlMs > 0) {
        res.setHeader('Cache-Control', `public, max-age=${Math.round(result.ttlMs / 1000)}`);
      }
      res.status(result.status).send(result.buf);
    } catch (err: any) {
      const code = Number(err?.status) || 502;
      res
        .status(code)
        .send(
          `<!doctype html><html lang="ja"><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;max-width:440px;padding:24px"><h2 style="margin:0 0 8px">ページの取得に失敗しました</h2><p style="color:#a1a1aa;font-size:14px">${String(err?.message || 'Timeout').replace(/</g, '&lt;')}</p></div></body></html>`,
        );
    }
  });

  // =========================================================================
  // --- CUSTOM NICONICO API ROUTES (feed / search / watch / comments / HLS) ---
  // =========================================================================
  const NICO_ID_RE = /^(sm|so|nm|nl)?\d{1,12}$/i;
  const NICO_CATEGORY_QUERY: Record<string, string> = {
    ranking: '',
    vocaloid: 'VOCALOID',
    game: 'ゲーム',
    anime: 'アニメ',
    music: '音楽',
    entame: 'エンターテイメント',
    tech: '技術',
  };
  const NICO_SORT_MAP: Record<string, string> = {
    view: '-viewCounter',
    comment: '-commentCounter',
    mylist: '-mylistCounter',
    new: '-startTime',
  };
  const NICO_COLOR_MAP: Record<string, string> = {
    white: '#ffffff',
    red: '#ff0000',
    pink: '#ff8080',
    orange: '#ffc000',
    yellow: '#ffff00',
    green: '#00ff00',
    cyan: '#00ffff',
    blue: '#0000ff',
    purple: '#c000ff',
    black: '#000000',
    white2: '#cccc99',
    niconicowhite: '#cccc99',
    red2: '#cc0033',
    truered: '#cc0033',
    pink2: '#ff33cc',
    orange2: '#ff6600',
    passionorange: '#ff6600',
    yellow2: '#999900',
    madyellow: '#999900',
    green2: '#00cc66',
    elementalgreen: '#00cc66',
    cyan2: '#00cccc',
    blue2: '#3399ff',
    marineblue: '#3399ff',
    purple2: '#6633cc',
    nobleviolet: '#6633cc',
  };

  interface NicoSessionEntry {
    cookie: string;
    expiresAt: number;
  }
  const nicoHlsSessions = new Map<string, NicoSessionEntry>();

  function isNicoMediaHost(hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'nicovideo.jp' ||
      h.endsWith('.nicovideo.jp') ||
      h === 'nimg.jp' ||
      h.endsWith('.nimg.jp') ||
      h.endsWith('.dmc.nico')
    );
  }

  function makeActionTrackId(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let r = '';
    for (let i = 0; i < 10; i++) r += chars[Math.floor(Math.random() * chars.length)];
    return `${r}_${Date.now()}`;
  }

  function decodeNicoEntities(raw: string): string {
    return String(raw || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  }

  function stripNicoHtml(raw: string): string {
    return decodeNicoEntities(
      String(raw || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li)>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function parseNicoCommands(cmds: string[]): {
    color: string;
    pos: 'naka' | 'ue' | 'shita';
    size: 'big' | 'medium' | 'small';
  } {
    let color = '#ffffff';
    let pos: 'naka' | 'ue' | 'shita' = 'naka';
    let size: 'big' | 'medium' | 'small' = 'medium';
    for (const raw of cmds || []) {
      const c = String(raw || '').toLowerCase();
      if (c === 'ue') pos = 'ue';
      else if (c === 'shita') pos = 'shita';
      else if (c === 'naka') pos = 'naka';
      else if (c === 'big') size = 'big';
      else if (c === 'small') size = 'small';
      else if (NICO_COLOR_MAP[c]) color = NICO_COLOR_MAP[c];
      else if (/^#[0-9a-f]{6}$/i.test(c)) color = c;
    }
    return { color, pos, size };
  }

  function rewriteNicoM3u8(manifestText: string, baseUrl: string, sid: string): string {
    const toManifest = (u: string) =>
      `/api/nico/hls/manifest?sid=${encodeURIComponent(sid)}&url=${encodeURIComponent(u)}`;
    const toSeg = (u: string) =>
      `/api/nico/hls/seg?sid=${encodeURIComponent(sid)}&url=${encodeURIComponent(u)}`;

    return manifestText
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          const isPlaylistTag = /^#EXT-X-MEDIA:/i.test(trimmed);
          return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
            try {
              const abs = new URL(uri, baseUrl).href;
              const isM3u8 = isPlaylistTag || /\.m3u8(\?|$)/i.test(abs);
              return `URI="${isM3u8 ? toManifest(abs) : toSeg(abs)}"`;
            } catch {
              return `URI="${uri}"`;
            }
          });
        }
        try {
          const abs = new URL(trimmed, baseUrl).href;
          return /\.m3u8(\?|$)/i.test(abs) ? toManifest(abs) : toSeg(abs);
        } catch {
          return line;
        }
      })
      .join('\n');
  }

  async function fetchNicoGuestWatch(videoId: string): Promise<any> {
    const cacheKey = `nico:raw:${videoId}`;
    const hit = cacheGet<any>(cacheKey);
    if (hit) return hit;

    const actionTrackId = makeActionTrackId();
    const res = await fetch(
      `https://www.nicovideo.jp/api/watch/v3_guest/${encodeURIComponent(videoId)}?actionTrackId=${encodeURIComponent(actionTrackId)}`,
      {
        headers: {
          'X-Frontend-Id': '6',
          'X-Frontend-Version': '0',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: '*/*',
          'Accept-Language': 'ja,en;q=0.9',
          Referer: 'https://www.nicovideo.jp/',
        },
      },
    );
    if (!res.ok) throw new Error(`Niconico watch HTTP ${res.status}`);
    const json = await res.json();
    const data = json?.data;
    if (!data) throw new Error('Niconico watch data empty');
    const wrapped = { data, actionTrackId };
    cacheSet(cacheKey, wrapped, 45_000);
    return wrapped;
  }

  async function fetchNicoSnapshot(params: {
    q: string;
    sort: string;
    offset: number;
    limit: number;
  }): Promise<{ videos: any[]; totalCount: number; hasMore: boolean }> {
    const sortVal = NICO_SORT_MAP[params.sort] || '-viewCounter';
    const fields =
      'contentId,title,description,viewCounter,mylistCounter,commentCounter,likeCounter,lengthSeconds,thumbnailUrl,startTime,categoryTags';
    const qs = new URLSearchParams({
      q: params.q,
      targets: 'title,description,tags',
      fields,
      _sort: sortVal,
      _offset: String(params.offset),
      _limit: String(params.limit),
      _context: 'youtube-see',
    });
    const url = `https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search?${qs.toString()}`;
    const hit = cacheGet<any>(`nico:snap:${qs.toString()}`);
    if (hit) return hit;

    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; youtube-see/1.0)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new Error(`Snapshot HTTP ${res.status}`);
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const totalCount = Number(json?.meta?.totalCount || rows.length);
    const videos = rows.map((row: any) => ({
      id: String(row.contentId || ''),
      title: String(row.title || ''),
      description: stripNicoHtml(row.description || '').slice(0, 180),
      views: Number(row.viewCounter || 0),
      comments: Number(row.commentCounter || 0),
      mylists: Number(row.mylistCounter || 0),
      likes: Number(row.likeCounter || 0),
      durationSeconds: Number(row.lengthSeconds || 0),
      thumbnail: String(row.thumbnailUrl || '').replace(/^http:/, 'https:'),
      publishedAt: String(row.startTime || ''),
      categoryTags: String(row.categoryTags || ''),
    }));
    const out = { videos, totalCount, hasMore: params.offset + videos.length < totalCount };
    cacheSet(`nico:snap:${qs.toString()}`, out, 60_000);
    return out;
  }

  // 1) Niconico Feed API
  app.get('/api/nico/feed', async (req: Request, res: Response) => {
    try {
      const category = String(req.query.category || 'ranking');
      const sort = String(req.query.sort || 'view');
      const q = NICO_CATEGORY_QUERY[category] ?? '';
      const out = await fetchNicoSnapshot({ q, sort, offset: 0, limit: 24 });
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Niconico feed failed', videos: [], totalCount: 0, hasMore: false });
    }
  });

  // 2) Niconico Search API
  app.get('/api/nico/search', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '').trim();
      const sort = String(req.query.sort || 'view');
      const offset = Math.max(0, Math.min(1000, parseInt(String(req.query.offset || '0'), 10) || 0));
      const out = await fetchNicoSnapshot({ q, sort, offset, limit: 24 });
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Niconico search failed', videos: [], totalCount: 0, hasMore: false });
    }
  });

  // 3) Niconico Custom Watch / Overview API
  app.get('/api/nico/watch', async (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    if (!NICO_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid Niconico video ID' });
    try {
      const { data } = await fetchNicoGuestWatch(id);
      const v = data.video || {};
      const count = v.count || {};
      const domand = data.media?.domand || {};
      const videoQualities = Array.isArray(domand.videos)
        ? domand.videos.map((x: any) => ({
            id: String(x.id || ''),
            label: String(x.label || x.id || ''),
            bitRate: Number(x.bitRate || 0),
            width: Number(x.width || 0),
            height: Number(x.height || 0),
            isAvailable: Boolean(x.isAvailable),
          }))
        : [];
      const audioQualities = Array.isArray(domand.audios)
        ? domand.audios.map((x: any) => ({
            id: String(x.id || ''),
            label: String(x.label?.bitrate || x.label?.quality || x.id || ''),
            bitRate: Number(x.bitRate || 0),
            isAvailable: Boolean(x.isAvailable),
          }))
        : [];
      const tags = Array.isArray(data.tag?.items)
        ? data.tag.items.map((t: any) => String(t?.name || '')).filter(Boolean)
        : [];
      const ownerObj = data.owner || data.channel || {};
      res.json({
        id: String(v.id || id),
        title: String(v.title || id),
        description: stripNicoHtml(v.description || ''),
        tags,
        views: Number(count.view || 0),
        comments: Number(count.comment || 0),
        mylists: Number(count.mylist || 0),
        likes: Number(count.like || 0),
        durationSeconds: Number(v.duration || 0),
        publishedAt: String(v.registeredAt || ''),
        thumbnail: String(v.thumbnail?.largeUrl || v.thumbnail?.middleUrl || v.thumbnail?.url || '').replace(/^http:/, 'https:'),
        watchUrl: `https://www.nicovideo.jp/watch/${encodeURIComponent(id)}`,
        owner: {
          id: String(ownerObj.id || ''),
          name: String(ownerObj.nickname || ownerObj.name || 'ニコニコユーザー'),
          iconUrl: String(ownerObj.iconUrl || ownerObj.thumbnail?.url || ''),
        },
        videoQualities,
        audioQualities,
        hasHls: Boolean(domand.accessRightKey && videoQualities.some((q: any) => q.isAvailable)),
      });
    } catch {
      // Fallback: official getthumbinfo XML API
      try {
        const xmlRes = await fetch(`https://ext.nicovideo.jp/api/getthumbinfo/${encodeURIComponent(id)}`, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        const xml = await xmlRes.text();
        const pick = (tag: string) => {
          const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
          return m ? decodeNicoEntities(m[1]).trim() : '';
        };
        if (!pick('title')) throw new Error('not found');
        const tags = Array.from(xml.matchAll(/<tag[^>]*>([^<]+)<\/tag>/gi)).map((m) => decodeNicoEntities(m[1]).trim());
        res.json({
          id,
          title: pick('title'),
          description: stripNicoHtml(pick('description')),
          tags,
          views: Number(pick('view_counter') || 0),
          comments: Number(pick('comment_num') || 0),
          mylists: Number(pick('mylist_counter') || 0),
          likes: 0,
          durationSeconds: 0,
          publishedAt: pick('first_retrieve'),
          thumbnail: pick('thumbnail_url').replace(/^http:/, 'https:'),
          watchUrl: `https://www.nicovideo.jp/watch/${encodeURIComponent(id)}`,
          owner: { id: pick('user_id'), name: pick('user_nickname') || 'ニコニコユーザー', iconUrl: pick('user_icon_url') },
          videoQualities: [],
          audioQualities: [],
          hasHls: false,
        });
      } catch (err: any) {
        res.status(502).json({ error: err?.message || 'Niconico watch failed' });
      }
    }
  });

  // 4) Niconico Custom Comments API (nvcomment threads -> normalized danmaku list)
  app.get('/api/nico/comments', async (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    if (!NICO_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid Niconico video ID' });

    const hit = cacheGet<any>(`nico:cmt:${id}`);
    if (hit) return res.json(hit);

    try {
      const { data } = await fetchNicoGuestWatch(id);
      const nvc = data.comment?.nvComment;
      if (!nvc?.server || !nvc?.params || !nvc?.threadKey) {
        return res.json({ comments: [], total: 0 });
      }
      const cRes = await fetch(`${String(nvc.server).replace(/\/+$/, '')}/v1/threads`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
          'X-Frontend-Id': '6',
          'X-Frontend-Version': '0',
          'User-Agent': 'Mozilla/5.0',
        },
        body: JSON.stringify({
          params: nvc.params,
          threadKey: nvc.threadKey,
          additionals: {},
        }),
      });
      if (!cRes.ok) throw new Error(`nvcomment HTTP ${cRes.status}`);
      const cJson = await cRes.json();
      const threads = Array.isArray(cJson?.data?.threads) ? cJson.data.threads : [];
      const comments: any[] = [];
      for (const th of threads) {
        const fork = String(th?.fork || 'main');
        for (const c of th?.comments || []) {
          if (!c?.body) continue;
          const style = parseNicoCommands(Array.isArray(c.commands) ? c.commands : []);
          comments.push({
            id: String(c.id || `${fork}-${c.no || comments.length}`),
            body: String(c.body),
            vposMs: Number(c.vposMs || 0),
            postedAt: String(c.postedAt || ''),
            nicoruCount: Number(c.nicoruCount || 0),
            fork,
            color: style.color,
            pos: style.pos,
            size: style.size,
          });
        }
      }
      comments.sort((a, b) => a.vposMs - b.vposMs);
      const out = { comments: comments.slice(0, 1200), total: comments.length };
      cacheSet(`nico:cmt:${id}`, out, 30_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Niconico comments failed', comments: [], total: 0 });
    }
  });

  // 5) Niconico Custom Domand HLS Stream Session API
  app.get('/api/nico/stream', async (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    const reqVid = String(req.query.videoQuality || '').trim();
    const reqAud = String(req.query.audioQuality || '').trim();
    if (!NICO_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid Niconico video ID' });

    try {
      const { data, actionTrackId } = await fetchNicoGuestWatch(id);
      const domand = data.media?.domand;
      if (!domand?.accessRightKey || !Array.isArray(domand.videos) || !Array.isArray(domand.audios)) {
        return res.status(404).json({ error: 'この動画は現在HLSストリームを利用できません' });
      }
      const availVideos = domand.videos.filter((x: any) => x?.isAvailable);
      const availAudios = domand.audios.filter((x: any) => x?.isAvailable);
      if (availVideos.length === 0 || availAudios.length === 0) {
        return res.status(404).json({ error: '視聴可能な画質がありません' });
      }
      const chosenV = availVideos.find((x: any) => x.id === reqVid) || availVideos[0];
      const chosenA = availAudios.find((x: any) => x.id === reqAud) || availAudios[0];

      const hlsRes = await fetch(
        `https://nvapi.nicovideo.jp/v1/watch/${encodeURIComponent(id)}/access-rights/hls?actionTrackId=${encodeURIComponent(actionTrackId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Frontend-Id': '6',
            'X-Frontend-Version': '0',
            'X-Request-With': 'https://www.nicovideo.jp',
            'X-Access-Right-Key': String(domand.accessRightKey),
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          },
          body: JSON.stringify({ outputs: [[chosenV.id, chosenA.id]] }),
        },
      );
      if (!hlsRes.ok) {
        return res.status(hlsRes.status).json({ error: `HLS認証エラー (HTTP ${hlsRes.status})` });
      }
      const rawCookies: string[] =
        typeof (hlsRes.headers as any).getSetCookie === 'function'
          ? (hlsRes.headers as any).getSetCookie()
          : [hlsRes.headers.get('set-cookie')].filter(Boolean) as string[];
      const cookieHeader = rawCookies.map((c) => c.split(';')[0]).join('; ');
      const hJson = await hlsRes.json();
      const contentUrl = String(hJson?.data?.contentUrl || '');
      if (!contentUrl) {
        return res.status(502).json({ error: 'HLS URLが空でした' });
      }

      // Prune expired sessions
      const now = Date.now();
      if (nicoHlsSessions.size > 120) {
        for (const [k, v] of nicoHlsSessions) {
          if (v.expiresAt < now) nicoHlsSessions.delete(k);
        }
      }
      const sid = `${id}_${now}_${Math.random().toString(36).slice(2, 8)}`;
      nicoHlsSessions.set(sid, { cookie: cookieHeader, expiresAt: now + 3_600_000 });

      res.json({
        id,
        sessionId: sid,
        hlsManifestUrl: `/api/nico/hls/manifest?sid=${encodeURIComponent(sid)}&url=${encodeURIComponent(contentUrl)}`,
        activeVideoId: String(chosenV.id),
        activeAudioId: String(chosenA.id),
        videoQualities: availVideos.map((x: any) => ({
          id: String(x.id),
          label: String(x.label || x.id),
          bitRate: Number(x.bitRate || 0),
          width: Number(x.width || 0),
          height: Number(x.height || 0),
          isAvailable: true,
        })),
        audioQualities: availAudios.map((x: any) => ({
          id: String(x.id),
          label: String(x.label?.bitrate || x.label?.quality || x.id),
          bitRate: Number(x.bitRate || 0),
          isAvailable: true,
        })),
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Niconico HLS stream failed' });
    }
  });

  // 6) Niconico HLS Manifest Rewriter (attaches domand_bid session cookie)
  app.get('/api/nico/hls/manifest', async (req: Request, res: Response) => {
    const sid = String(req.query.sid || '').trim();
    const rawUrl = String(req.query.url || '').trim();
    const sess = nicoHlsSessions.get(sid);
    if (!sess) return res.status(403).send('Expired Niconico HLS session');
    const validated = await validateExternalUrl(rawUrl, false);
    if (!validated || !isNicoMediaHost(validated.hostname)) {
      return res.status(400).send('Invalid Niconico HLS manifest URL');
    }
    try {
      const upstream = await fetch(validated.href, {
        headers: {
          Cookie: sess.cookie,
          Origin: 'https://www.nicovideo.jp',
          Referer: 'https://www.nicovideo.jp/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!upstream.ok) return res.status(upstream.status).send('Upstream Niconico HLS error');
      const text = await upstream.text();
      const rewritten = rewriteNicoM3u8(text, upstream.url || validated.href, sid);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
    } catch {
      res.status(502).send('Niconico HLS manifest fetch failed');
    }
  });

  // 7) Niconico HLS Segment / Init / Key Streaming Proxy
  app.get('/api/nico/hls/seg', async (req: Request, res: Response) => {
    const sid = String(req.query.sid || '').trim();
    const rawUrl = String(req.query.url || '').trim();
    const sess = nicoHlsSessions.get(sid);
    if (!sess) return res.status(403).send('Expired Niconico HLS session');
    const validated = await validateExternalUrl(rawUrl, false);
    if (!validated || !isNicoMediaHost(validated.hostname)) {
      return res.status(400).send('Invalid Niconico media URL');
    }
    try {
      const headers: Record<string, string> = {
        Cookie: sess.cookie,
        Origin: 'https://www.nicovideo.jp',
        Referer: 'https://www.nicovideo.jp/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      };
      if (req.headers.range) headers.Range = String(req.headers.range);

      const upstream = await fetch(validated.href, { headers });
      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).send('Upstream segment error');
      }
      const ct = upstream.headers.get('content-type');
      const cr = upstream.headers.get('content-range');
      const cl = upstream.headers.get('content-length');
      if (ct) res.setHeader('Content-Type', ct);
      if (cr) res.setHeader('Content-Range', cr);
      if (cl) res.setHeader('Content-Length', cl);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=120');
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.status(upstream.status).send(buf);
    } catch {
      res.status(502).send('Niconico segment fetch failed');
    }
  });

  // =========================================================================
  // --- PIXIV ARTWORK API (All-Ages / Safe Only + Image CDN Proxy Fallback) ---
  // =========================================================================
  const PIXIV_ALLOWED_MODES = new Set(['daily', 'weekly', 'monthly', 'rookie', 'original', 'male', 'female']);

  function isPixivImgHost(hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'i.pximg.net' ||
      h === 's.pximg.net' ||
      h === 'wsrv.nl' ||
      h === 'i0.wp.com' ||
      h === 'i2.wp.com' ||
      h.endsWith('.pximg.net')
    );
  }

  function stripPixivHtml(raw: string): string {
    return decodeNicoEntities(
      String(raw || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li)>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const PIXIV_HEADERS = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'application/json',
    'Accept-Language': 'ja,en;q=0.9',
    Referer: 'https://www.pixiv.net/',
  };

  // 1) Pixiv Safe Ranking API
  app.get('/api/pixiv/ranking', async (req: Request, res: Response) => {
    const rawMode = String(req.query.mode || 'daily').toLowerCase();
    const mode = PIXIV_ALLOWED_MODES.has(rawMode) ? rawMode : 'daily';
    const page = Math.max(1, Math.min(10, parseInt(String(req.query.p || '1'), 10) || 1));
    const cacheKey = `pixiv:rank:${mode}:${page}`;
    const hit = cacheGet<any>(cacheKey);
    if (hit) return res.json(hit);

    try {
      const r = await fetch(
        `https://www.pixiv.net/ranking.php?mode=${encodeURIComponent(mode)}&content=illust&p=${page}&format=json`,
        { headers: PIXIV_HEADERS },
      );
      if (!r.ok) throw new Error(`Pixiv ranking HTTP ${r.status}`);
      const json = await r.json();
      const contents = Array.isArray(json?.contents) ? json.contents : [];
      const artworks = contents
        .filter((it: any) => {
          if (!it || !it.illust_id) return false;
          // Strictly general-ages only
          const rating = Number(it.illust_content_type?.sexual ?? 0);
          return rating === 0;
        })
        .map((it: any) => ({
          id: String(it.illust_id),
          title: String(it.title || ''),
          userName: String(it.user_name || ''),
          userId: String(it.user_id || ''),
          thumbnail: String(it.url || '').replace('/c/240x480/', '/c/540x540_70/'),
          width: Number(it.width || 0),
          height: Number(it.height || 0),
          pageCount: Number(it.illust_page_count || 1),
          tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
          createDate: String(it.date || ''),
          rank: Number(it.rank || 0),
        }));
      const out = { mode, page, artworks };
      cacheSet(cacheKey, out, 180_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Pixivランキングの取得に失敗しました', artworks: [] });
    }
  });

  // 2) Pixiv Safe Search API
  app.get('/api/pixiv/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ query: '', page: 1, artworks: [] });
    const page = Math.max(1, Math.min(20, parseInt(String(req.query.p || '1'), 10) || 1));
    const cacheKey = `pixiv:search:${q}:${page}`;
    const hit = cacheGet<any>(cacheKey);
    if (hit) return res.json(hit);

    try {
      const qs = new URLSearchParams({
        word: q,
        order: 'date_d',
        mode: 'safe',
        p: String(page),
        s_mode: 's_tag',
        type: 'all',
        lang: 'ja',
      });
      const r = await fetch(
        `https://www.pixiv.net/ajax/search/artworks/${encodeURIComponent(q)}?${qs.toString()}`,
        { headers: PIXIV_HEADERS },
      );
      if (!r.ok) throw new Error(`Pixiv search HTTP ${r.status}`);
      const json = await r.json();
      const data = json?.body?.illustManga?.data || [];
      const artworks = (Array.isArray(data) ? data : [])
        .filter((it: any) => it && it.id && Number(it.xRestrict || 0) === 0 && !it.isAdContainer)
        .map((it: any) => ({
          id: String(it.id),
          title: String(it.title || ''),
          userName: String(it.userName || ''),
          userId: String(it.userId || ''),
          thumbnail: String(it.url || '').replace('/c/250x250_80_a2/', '/c/540x540_70/'),
          width: Number(it.width || 0),
          height: Number(it.height || 0),
          pageCount: Number(it.pageCount || 1),
          tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
          createDate: String(it.createDate || ''),
        }));
      const out = { query: q, page, artworks };
      cacheSet(cacheKey, out, 120_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'Pixiv検索に失敗しました', artworks: [] });
    }
  });

  // 3) Pixiv Artwork Detail API (strictly xRestrict === 0)
  app.get('/api/pixiv/illust', async (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    if (!/^\d{1,12}$/.test(id)) return res.status(400).json({ error: 'Invalid Pixiv ID' });
    const cacheKey = `pixiv:detail:${id}`;
    const hit = cacheGet<any>(cacheKey);
    if (hit) return res.json(hit);

    try {
      const [detailRes, pagesRes] = await Promise.all([
        fetch(`https://www.pixiv.net/ajax/illust/${encodeURIComponent(id)}?lang=ja`, { headers: PIXIV_HEADERS }),
        fetch(`https://www.pixiv.net/ajax/illust/${encodeURIComponent(id)}/pages?lang=ja`, { headers: PIXIV_HEADERS }),
      ]);
      if (!detailRes.ok) throw new Error(`Pixiv illust HTTP ${detailRes.status}`);
      const dj = await detailRes.json();
      const body = dj?.body;
      if (!body) throw new Error('Empty illust body');
      if (Number(body.xRestrict || 0) !== 0) {
        return res.status(403).json({ error: '全年齢以外の作品は表示できません。' });
      }
      let pages: string[] = [];
      if (pagesRes.ok) {
        const pj = await pagesRes.json().catch(() => null);
        if (Array.isArray(pj?.body)) {
          pages = pj.body
            .map((p: any) => String(p?.urls?.regular || p?.urls?.original || p?.urls?.small || ''))
            .filter(Boolean);
        }
      }
      if (pages.length === 0) {
        const fallbackUrl = String(body.urls?.regular || body.urls?.original || body.urls?.small || '');
        if (fallbackUrl) pages = [fallbackUrl];
      }
      const out = {
        id: String(body.illustId || id),
        title: String(body.illustTitle || body.title || ''),
        description: stripPixivHtml(body.illustComment || body.description || ''),
        userName: String(body.userName || ''),
        userId: String(body.userId || ''),
        tags: Array.isArray(body.tags?.tags) ? body.tags.tags.map((t: any) => String(t?.tag || '')).filter(Boolean) : [],
        pages,
        width: Number(body.width || 0),
        height: Number(body.height || 0),
        likeCount: Number(body.likeCount || 0),
        bookmarkCount: Number(body.bookmarkCount || 0),
        viewCount: Number(body.viewCount || 0),
        createDate: String(body.createDate || ''),
      };
      cacheSet(cacheKey, out, 300_000);
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ error: err?.message || '作品詳細の取得に失敗しました' });
    }
  });

  // 4) Pixiv Image Proxy Fallback (used if wsrv.nl / i0.wp.com / i2.wp.com fail)
  app.get('/api/pixiv/img', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const validated = await validateExternalUrl(rawUrl, false);
    if (!validated || !isPixivImgHost(validated.hostname)) {
      return res.status(400).send('Invalid Pixiv image URL');
    }
    try {
      const upstream = await fetch(validated.href, {
        headers: {
          Referer: 'https://www.pixiv.net/',
          'User-Agent': PIXIV_HEADERS['User-Agent'],
          Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
        },
      });
      if (!upstream.ok) return res.status(upstream.status).send('Upstream image error');
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) return res.status(403).send('Not an image');
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(502).send('Pixiv image fetch failed');
    }
  });

  // --- Vite dev / static production serving ---
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Prevent Vite's dev client from attempting a dead HMR WebSocket connection behind the proxy
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) return next();
        const patched = result.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR disabled in middleware mode */',
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`YouTube & see server listening on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
