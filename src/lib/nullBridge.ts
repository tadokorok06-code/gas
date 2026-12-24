import { RegionKey, StreamInfo, StreamTrack } from '../types/yt';

const YT_API_BASES = [
  'https://www.googleapis.com/youtubei/v1',
  'https://youtubei.googleapis.com/youtubei/v1',
];

let bridgeFrame: HTMLIFrameElement | null = null;
let bridgeReady = false;
const bridgeQueue: any[] = [];
let reqSeq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const visitorDataByClient = new Map<string, string>();
let listenerAttached = false;

function ensureBridge(): void {
  if (typeof document === 'undefined') return;
  if (!listenerAttached) {
    listenerAttached = true;
    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'KT_BRIDGE_READY') {
        bridgeReady = true;
        while (bridgeQueue.length > 0 && bridgeFrame?.contentWindow) {
          bridgeFrame.contentWindow.postMessage(bridgeQueue.shift(), '*');
        }
        return;
      }
      if (d.type === 'KT_BRIDGE_RES') {
        const p = pending.get(d.id);
        if (!p) return;
        pending.delete(d.id);
        if (d.ok) p.resolve(d);
        else p.reject(new Error(d.error || `HTTP ${d.status}`));
      }
    });
  }
  if (!bridgeFrame) {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.srcdoc =
      "<!DOCTYPE html><html><head><meta name='referrer' content='no-referrer'></he" +
      'ad><body><scr' +
      'ipt>' +
      "window.addEventListener('message', async (ev) => {" +
      "  const d = ev.data; if (!d || d.type !== 'KT_BRIDGE_FETCH') return;" +
      '  try {' +
      "    const opts = { method: d.method || 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' };" +
      '    if (d.body) {' +
      "      opts.headers = { 'Content-Type': 'text/plain;charset=UTF-8' };" +
      "      opts.body = typeof d.body === 'string' ? d.body : JSON.stringify(d.body);" +
      '    }' +
      '    const r = await fetch(d.url, opts);' +
      '    const text = await r.text();' +
      '    let json = null; try { json = JSON.parse(text); } catch (_) {}' +
      "    ev.source.postMessage({ type: 'KT_BRIDGE_RES', id: d.id, ok: r.ok, status: r.status, text, json }, '*');" +
      '  } catch (err) {' +
      "    ev.source.postMessage({ type: 'KT_BRIDGE_RES', id: d.id, ok: false, error: String(err && err.message || err) }, '*');" +
      '  }' +
      '});' +
      "window.parent.postMessage({ type: 'KT_BRIDGE_READY' }, '*');" +
      '</scr' +
      'ipt></bo' +
      'dy></html>';
    document.body.appendChild(iframe);
    bridgeFrame = iframe;
  }
}

function bridgeFetch(url: string, method = 'POST', body: unknown = null, timeoutMs = 10000): Promise<any> {
  ensureBridge();
  return new Promise((resolve, reject) => {
    const id = ++reqSeq;
    const timer = window.setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('通信タイムアウト'));
      }
    }, timeoutMs);
    pending.set(id, {
      resolve: (res) => {
        window.clearTimeout(timer);
        resolve(res);
      },
      reject: (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    });
    const msg = { type: 'KT_BRIDGE_FETCH', id, url, method, body };
    if (bridgeReady && bridgeFrame?.contentWindow) {
      bridgeFrame.contentWindow.postMessage(msg, '*');
    } else {
      bridgeQueue.push(msg);
    }
  });
}

function getClients(gl: string, hl: string): Record<string, Record<string, unknown>> {
  return {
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

async function clientInnerTube(
  endpoint: string,
  payload: Record<string, unknown>,
  clientKey: string,
  gl: string,
  hl: string,
  skipVisitor = false,
): Promise<any> {
  const clients = getClients(gl, hl);
  const client = { ...(clients[clientKey] || clients.ANDROID_VR) };
  if (!skipVisitor) {
    const vd = visitorDataByClient.get(clientKey) || '';
    if (vd) client.visitorData = vd;
  }
  const extra: Record<string, unknown> = { ...payload };
  if (endpoint === 'player' && clientKey === 'TVHTML5' && !extra.playbackContext) {
    extra.playbackContext = { contentPlaybackContext: { signatureTimestamp: 20795 } };
  }
  const body = { context: { client }, ...extra };
  for (const base of YT_API_BASES) {
    try {
      const res = await bridgeFetch(`${base}/${endpoint}?prettyPrint=false`, 'POST', body, 8000);
      if (res?.json) {
        const vd = res.json?.responseContext?.visitorData;
        if (typeof vd === 'string' && vd) visitorDataByClient.set(clientKey, vd);
        return res.json;
      }
    } catch {
      // try next base
    }
  }
  throw new Error('InnerTube client bridge failed');
}

function getCodecPriority(mime: string): number {
  const m = String(mime || '').toLowerCase();
  if (m.includes('avc1')) return 3;
  if (m.includes('mp4') && !m.includes('av01')) return 2;
  if (m.includes('av01')) return 1;
  return 0;
}

async function probeRangeUrl(rawUrl: string): Promise<boolean> {
  if (!rawUrl) return false;
  try {
    const target = rawUrl.includes('range=')
      ? rawUrl
      : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}range=0-1023`;
    await bridgeFetch(target, 'GET', null, 4000);
    return true;
  } catch {
    return false;
  }
}

async function probeHlsManifest(manifestUrl: string): Promise<boolean> {
  if (!manifestUrl) return false;
  try {
    const extractUri = (txt: string, base: string) => {
      for (const raw of String(txt || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#')) {
          const m = line.match(/URI="([^"]+)"/i);
          if (m?.[1]) {
            try { return new URL(m[1], base).href; } catch { return m[1]; }
          }
          continue;
        }
        try { return new URL(line, base).href; } catch { return line; }
      }
      return '';
    };
    const r1 = await bridgeFetch(manifestUrl, 'GET', null, 4000);
    const firstUri = extractUri(r1?.text || '', manifestUrl);
    if (!firstUri) return true;
    if (firstUri.includes('.m3u8')) {
      const r2 = await bridgeFetch(firstUri, 'GET', null, 4000);
      const segUri = extractUri(r2?.text || '', firstUri);
      if (!segUri) return true;
      return await probeRangeUrl(segUri);
    }
    return await probeRangeUrl(firstUri);
  } catch {
    return false;
  }
}

/**
 * Direct browser-side stream resolver using the attached HTML's exact
 * sandboxed Origin: null iframe bridge & Range/HLS probing.
 * Runs seamlessly when server IPs receive LOGIN_REQUIRED.
 */
export async function resolveStreamsViaNullBridge(
  videoId: string,
  regionKey: RegionKey,
): Promise<StreamInfo> {
  const t0 = performance.now();
  const [gl = 'JP', hl = 'ja'] = regionKey.split('|');
  const diag: string[] = [];

  async function tryClient(clientKey: string): Promise<any | null> {
    try {
      let p = await clientInnerTube('player', { videoId, contentCheckOk: true, racyCheckOk: true }, clientKey, gl, hl);
      let status = p?.playabilityStatus?.status || 'NO_STATUS';
      if (status === 'LOGIN_REQUIRED' || status === 'UNPLAYABLE') {
        const vr = await clientInnerTube('visitor_id', {}, clientKey, gl, hl, true).catch(() => null);
        if (vr?.responseContext?.visitorData) {
          p = await clientInnerTube('player', { videoId, contentCheckOk: true, racyCheckOk: true }, clientKey, gl, hl);
          status = p?.playabilityStatus?.status || 'NO_STATUS';
        }
      }
      const sd = p?.streamingData;
      if (!sd) {
        diag.push(`${clientKey}:${status}`);
        return null;
      }

      const combined: StreamTrack[] = (sd.formats || [])
        .filter((f: any) => f?.url)
        .map((f: any) => ({
          url: String(f.url),
          proxiedUrl: `/api/hls/seg?url=${encodeURIComponent(String(f.url))}`,
          label: f.qualityLabel || (f.height ? `${f.height}p` : '360p'),
          height: Number(f.height || 360),
          hasAudio: true,
          codecScore: getCodecPriority(f.mimeType),
          clientKey,
        }))
        .sort((a: StreamTrack, b: StreamTrack) => b.height - a.height);

      const adaptive = (sd.adaptiveFormats || []).filter((f: any) => f?.url);
      const audioTracks = adaptive.filter((f: any) => String(f.mimeType || '').startsWith('audio/'));
      const bestAudio =
        audioTracks.find((f: any) => String(f.mimeType || '').includes('mp4a')) || audioTracks[0] || null;

      const audioList: StreamTrack[] = audioTracks.map((f: any) => {
        const m = String(f.mimeType || '').toLowerCase();
        const kbps = f.bitrate ? Math.round(Number(f.bitrate) / 1000) : 0;
        const codec = m.includes('mp4a') ? 'AAC' : m.includes('opus') ? 'Opus' : 'Audio';
        return {
          url: String(f.url),
          proxiedUrl: `/api/hls/seg?url=${encodeURIComponent(String(f.url))}`,
          label: kbps > 0 ? `${kbps}kbps (${codec})` : codec,
          height: 0,
          hasAudio: true,
          isAudioOnly: true,
          clientKey,
        };
      });

      const hqList: StreamTrack[] = adaptive
        .filter((f: any) => String(f.mimeType || '').startsWith('video/'))
        .map((f: any) => ({
          url: String(f.url),
          proxiedUrl: `/api/hls/seg?url=${encodeURIComponent(String(f.url))}`,
          audioUrl: bestAudio ? String(bestAudio.url) : '',
          proxiedAudioUrl: bestAudio ? `/api/hls/seg?url=${encodeURIComponent(String(bestAudio.url))}` : '',
          label: f.qualityLabel || (f.height ? `${f.height}p` : 'HD'),
          height: Number(f.height || 0),
          hasAudio: false,
          codecScore: getCodecPriority(f.mimeType),
          clientKey,
        }))
        .sort((a: StreamTrack, b: StreamTrack) => b.height - a.height || (b.codecScore || 0) - (a.codecScore || 0));

      const hlsManifestUrl = String(sd.hlsManifestUrl || '');
      if (!hlsManifestUrl && combined.length === 0 && hqList.length === 0) {
        diag.push(`${clientKey}:EMPTY`);
        return null;
      }

      // Match original uploaded file: probe HLS manifest & MP4 range in parallel to avoid 403 streams
      let hlsOk = false;
      let combinedOk = false;
      const probes: Promise<void>[] = [];
      if (hlsManifestUrl) {
        probes.push(probeHlsManifest(hlsManifestUrl).then((ok) => { hlsOk = ok; }));
      }
      if (combined[0]?.url) {
        probes.push(probeRangeUrl(combined[0].url).then((ok) => { combinedOk = ok; }));
      }
      await Promise.all(probes);

      diag.push(`${clientKey}:${status}${hlsManifestUrl ? `(hls:${hlsOk ? 'OK' : '403'})` : ''}${combined.length ? `(mux:${combinedOk ? 'OK' : '403'})` : ''}`);
      return {
        clientKey,
        videoDetails: p.videoDetails || {},
        combined,
        hqList,
        audioList,
        hlsManifestUrl,
        hlsOk,
        combinedOk,
      };
    } catch {
      diag.push(`${clientKey}:ERR`);
      return null;
    }
  }

  let winner: any | null = null;
  const hlsPromises = ['IOS', 'IOS_ALT', 'VISIONOS'].map((k) => tryClient(k));
  const backupPromises = ['ANDROID_VR', 'ANDROID', 'ANDROID_VR_ALT', 'ANDROID_SDKLESS', 'TVHTML5'].map((k) =>
    tryClient(k),
  );

  // Prefer the first verified-playable HLS stream (matching original file's probe behavior)
  try {
    winner = await Promise.any(
      hlsPromises.map((pr) =>
        pr.then((res) => {
          if (res && res.hlsManifestUrl && res.hlsOk) return res;
          throw new Error('no-verified-hls');
        }),
      ),
    );
  } catch {
    const ext = await Promise.allSettled([...hlsPromises, ...backupPromises]);
    const valid = ext
      .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled' && Boolean(r.value))
      .map((r) => r.value);
    winner =
      valid.find((r) => r.hlsManifestUrl && r.hlsOk) ||
      valid.find((r) => r.combinedOk && r.combined.length > 0) ||
      valid.find((r) => r.hlsManifestUrl) ||
      valid.find((r) => r.combined.length > 0) ||
      valid[0] ||
      null;
  }

  let fallbackCombined: StreamTrack[] = winner?.combined || [];
  let fallbackHq: StreamTrack[] = winner?.hqList || [];
  if (winner && fallbackCombined.length === 0) {
    try {
      const backupHit = await Promise.race([
        Promise.any(
          backupPromises.map((pr) =>
            pr.then((res) => {
              if (res && res.combined && res.combined.length > 0 && res.combinedOk) return res;
              throw new Error('no-mp4');
            }),
          ),
        ),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 250)),
      ]);
      if (backupHit) {
        fallbackCombined = backupHit.combined || fallbackCombined;
        if (fallbackHq.length === 0) fallbackHq = backupHit.hqList || fallbackHq;
      }
    } catch {
      // ignore timeout/backup rejection
    }
  }

  const hlsManifestUrl = winner?.hlsManifestUrl || '';
  const bestDetails = winner?.videoDetails || {};

  return {
    videoId,
    clientKey: winner?.clientKey || '',
    resolveMs: Math.round(performance.now() - t0),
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
    proxiedHlsManifestUrl: hlsManifestUrl ? `/api/hls/manifest?url=${encodeURIComponent(hlsManifestUrl)}` : '',
    fastHlsManifestUrl: hlsManifestUrl ? `/api/hls/fast-manifest?url=${encodeURIComponent(hlsManifestUrl)}` : '',
    combined: fallbackCombined,
    hqList: fallbackHq,
    audioList: winner?.audioList || [],
    diag: `browser-bridge / ${diag.join(' / ')}`,
  };
}
