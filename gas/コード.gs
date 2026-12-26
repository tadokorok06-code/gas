/**
 * YouTube & see - Google Apps Script (GAS) サーバーコード (完全再現・高速キャッシュ版)
 *
 * デプロイ手順:
 * 1. https://script.google.com で新しいプロジェクトを作成
 * 2. このファイルを「コード.gs」に貼り付け
 * 3. HTML ファイル「index.html」を作成し、同じフォルダの index.html を貼り付け
 * 4. デプロイ → 新しいデプロイ → ウェブアプリ (アクセスできるユーザー: 全員)
 */

var NICO_ID_RE_ = /^(?:sm|so|nm|nl)\d{1,12}$/i;
var NICO_SORT_MAP_ = {
  view: '-viewCounter',
  comment: '-commentCounter',
  mylist: '-mylistCounter',
  new: '-startTime'
};
var NICO_CATEGORY_QUERY_ = {
  ranking: '',
  vocaloid: 'VOCALOID',
  game: 'ゲーム',
  anime: 'アニメ',
  music: '音楽',
  entame: 'エンターテイメント',
  tech: '技術'
};
var NICO_COLOR_MAP_ = {
  white: '#ffffff', red: '#ff0000', pink: '#ff8080', orange: '#ffc000',
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', blue: '#0000ff',
  purple: '#c000ff', black: '#000000', white2: '#cccc99', niconicowhite: '#cccc99',
  red2: '#cc0033', truered: '#cc0033', pink2: '#ff33cc', orange2: '#ff6600',
  passionorange: '#ff6600', yellow2: '#999900', madyellow: '#999900',
  green2: '#00cc66', elementalgreen: '#00cc66', cyan2: '#00cccc',
  blue2: '#3399ff', marineblue: '#3399ff', purple2: '#6633cc', nobleviolet: '#6633cc'
};

function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Classroom')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function md5Key_(prefix, text) {
  return prefix + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(text || ''))
  );
}

function cacheGetStr_(key) {
  try {
    return CacheService.getScriptCache().get(key);
  } catch (e) {
    return null;
  }
}

function cachePutStr_(key, value, ttlSec) {
  try {
    if (value && value.length < 95000) {
      CacheService.getScriptCache().put(key, value, ttlSec || 60);
    }
  } catch (e) {}
}

function isAllowedPublicHttpUrl_(rawUrl) {
  var u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  var m = u.match(/^https?:\/\/([^\/:?#]+)/i);
  if (!m) return false;
  var host = m[1].toLowerCase();
  if (host === 'localhost' || host === '0.0.0.0' || host === '::1') return false;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(host)) return false;
  if (/\.local$/i.test(host) || /\.internal$/i.test(host)) return false;
  return true;
}

function isNicoMediaHost_(rawUrl) {
  var m = String(rawUrl || '').match(/^https?:\/\/([^\/:?#]+)/i);
  if (!m) return false;
  var h = m[1].toLowerCase();
  return (
    h === 'nicovideo.jp' || h.slice(-13) === '.nicovideo.jp' ||
    h === 'nimg.jp' || h.slice(-8) === '.nimg.jp' ||
    h.slice(-9) === '.dmc.nico'
  );
}

function decodeEntities_(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, function (_m, n) { return String.fromCharCode(Number(n)); })
    .replace(/&#x([0-9a-f]+);/gi, function (_m, h) { return String.fromCharCode(parseInt(h, 16)); });
}

function stripTags_(s) {
  return decodeEntities_(String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}

function stripNicoHtml_(s) {
  return decodeEntities_(
    String(s || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  ).replace(/\n{3,}/g, '\n\n').trim();
}

// ============================================================================
// 1) YouTube InnerTube Proxy + Suggest + Shorts Comments-Only
// ============================================================================

function ytInnerTubeProxy(endpoint, payloadJson) {
  var allowed = { player: 1, next: 1, search: 1, browse: 1, visitor_id: 1 };
  if (!allowed[endpoint]) throw new Error('Invalid endpoint');

  var canCache = endpoint !== 'player' && endpoint !== 'visitor_id';
  var cacheKey = canCache ? md5Key_('yt_' + endpoint + '_', payloadJson) : '';
  if (cacheKey) {
    var hit = cacheGetStr_(cacheKey);
    if (hit) return hit;
  }

  var url = 'https://www.googleapis.com/youtubei/v1/' + endpoint + '?prettyPrint=false';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: payloadJson,
    muteHttpExceptions: true
  });
  var text = res.getContentText();
  if (cacheKey && res.getResponseCode() === 200) {
    cachePutStr_(cacheKey, text, 120);
  }
  return text;
}

function ytSuggest(query, hl) {
  var q = String(query || '').trim();
  if (!q) return JSON.stringify({ suggestions: [] });
  var lang = String(hl || 'ja');
  var key = md5Key_('ytsug_' + lang + '_', q.toLowerCase());
  var hit = cacheGetStr_(key);
  if (hit) return hit;

  try {
    var url = 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=' +
      encodeURIComponent(lang) + '&q=' + encodeURIComponent(q);
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return JSON.stringify({ suggestions: [] });
    var parsed = JSON.parse(res.getContentText());
    var list = (Array.isArray(parsed) && Array.isArray(parsed[1])) ? parsed[1].slice(0, 8) : [];
    var out = JSON.stringify({ suggestions: list });
    cachePutStr_(key, out, 300);
    return out;
  } catch (e) {
    return JSON.stringify({ suggestions: [] });
  }
}

function ytShortsCommentsOnly(videoId, gl, hl, continuation) {
  var client = { clientName: 'WEB', clientVersion: '2.20260708.00.00', gl: gl || 'JP', hl: hl || 'ja' };
  if (continuation) {
    return ytInnerTubeProxy('next', JSON.stringify({ context: { client: client }, continuation: String(continuation) }));
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ''))) {
    return JSON.stringify({ items: [], nextToken: '' });
  }
  var nextRes = JSON.parse(ytInnerTubeProxy('next', JSON.stringify({ context: { client: client }, videoId: videoId })));
  var token = '';
  var primary = (
    nextRes.contents &&
    nextRes.contents.twoColumnWatchNextResults &&
    nextRes.contents.twoColumnWatchNextResults.results &&
    nextRes.contents.twoColumnWatchNextResults.results.results &&
    nextRes.contents.twoColumnWatchNextResults.results.results.contents
  ) || [];
  for (var i = 0; i < primary.length; i++) {
    var isr = primary[i] && primary[i].itemSectionRenderer;
    if (isr && isr.sectionIdentifier === 'comment-item-section' && isr.contents) {
      for (var j = 0; j < isr.contents.length; j++) {
        var cir = isr.contents[j] && isr.contents[j].continuationItemRenderer;
        if (cir && cir.continuationEndpoint && cir.continuationEndpoint.continuationCommand) {
          token = cir.continuationEndpoint.continuationCommand.token || '';
          break;
        }
      }
    }
  }
  if (!token) return JSON.stringify({ items: [], nextToken: '' });
  return ytInnerTubeProxy('next', JSON.stringify({ context: { client: client }, continuation: token }));
}

// ============================================================================
// 2) see Proxy (DuckDuckGo Search + Predictive Suggest + Reader + HTML Proxy)
// ============================================================================

function seeDdgSuggest(query) {
  var q = String(query || '').trim();
  if (!q) return JSON.stringify({ suggestions: [] });
  var key = md5Key_('ddgsug_', q.toLowerCase());
  var hit = cacheGetStr_(key);
  if (hit) return hit;

  try {
    var url = 'https://duckduckgo.com/ac/?q=' + encodeURIComponent(q) + '&type=list&kl=jp-jp';
    var res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    if (res.getResponseCode() !== 200) return JSON.stringify({ suggestions: [] });
    var parsed = JSON.parse(res.getContentText());
    var list = (Array.isArray(parsed) && Array.isArray(parsed[1])) ? parsed[1].slice(0, 8) : [];
    var out = JSON.stringify({ suggestions: list });
    cachePutStr_(key, out, 300);
    return out;
  } catch (e) {
    return JSON.stringify({ suggestions: [] });
  }
}

function seeDdgSearch(query, page) {
  var q = String(query || '').trim();
  var pg = Math.max(1, Number(page || 1));
  if (!q) return JSON.stringify({ query: '', results: [], page: pg, hasNext: false });

  var cacheKey = md5Key_('ddg_' + pg + '_', q.toLowerCase());
  var hit = cacheGetStr_(cacheKey);
  if (hit) return hit;

  var results = [];
  var instantTitle = '';
  var instantAbstract = '';
  var instantUrl = '';

  if (pg === 1) {
    try {
      var apiRes = UrlFetchApp.fetch(
        'https://api.duckduckgo.com/?q=' + encodeURIComponent(q) + '&format=json&no_html=1&skip_disambig=1',
        { muteHttpExceptions: true }
      );
      if (apiRes.getResponseCode() === 200) {
        var j = JSON.parse(apiRes.getContentText());
        if (j && j.AbstractText) {
          instantTitle = String(j.Heading || q);
          instantAbstract = String(j.AbstractText);
          instantUrl = String(j.AbstractURL || '');
        }
      }
    } catch (e) {}
  }

  try {
    var offset = (pg - 1) * 20;
    var url = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q) + (offset > 0 ? '&s=' + offset : '');
    var res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'ja,en;q=0.9'
      }
    });
    var html = res.getContentText();
    var linkRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    var snipRe = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    var snips = [];
    while ((m = snipRe.exec(html)) !== null) snips.push(stripTags_(m[1]));
    var idx = 0;
    while ((m = linkRe.exec(html)) !== null && results.length < 15) {
      var rawHref = decodeEntities_(m[1]);
      var target = rawHref;
      var uddg = rawHref.match(/[?&]uddg=([^&]+)/);
      if (uddg && uddg[1]) target = decodeURIComponent(uddg[1]);
      if (!isAllowedPublicHttpUrl_(target)) continue;
      var domain = target.replace(/^https?:\/\//i, '').split('/')[0];
      results.push({
        title: stripTags_(m[2]),
        url: target,
        domain: domain,
        snippet: snips[idx] || ''
      });
      idx++;
    }
  } catch (e) {}

  var out = JSON.stringify({
    query: q,
    page: pg,
    hasNext: results.length >= 8,
    instantTitle: instantTitle,
    instantAbstract: instantAbstract,
    instantUrl: instantUrl,
    results: results
  });
  cachePutStr_(cacheKey, out, 180);
  return out;
}

function seeReader(targetUrl) {
  var u = String(targetUrl || '').trim();
  if (!isAllowedPublicHttpUrl_(u)) throw new Error('Blocked address');
  var key = md5Key_('rdr_', u);
  var hit = cacheGetStr_(key);
  if (hit) return hit;

  var res = UrlFetchApp.fetch(u, {
    followRedirects: true,
    muteHttpExceptions: true,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en;q=0.9'
    }
  });
  var html = res.getContentText()
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  var tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  var title = tm ? stripTags_(tm[1]) : u;
  var paragraphs = [];
  var pm;
  var pRe = /<(?:p|h2|h3|li)[^>]*>([\s\S]*?)<\/(?:p|h2|h3|li)>/gi;
  while ((pm = pRe.exec(html)) !== null && paragraphs.length < 120) {
    var txt = stripTags_(pm[1]);
    if (txt.length >= 20) paragraphs.push(txt);
  }
  var out = JSON.stringify({ title: title, url: u, paragraphs: paragraphs });
  cachePutStr_(key, out, 180);
  return out;
}

function seeWebProxy(targetUrl) {
  var u = String(targetUrl || '').trim();
  if (!isAllowedPublicHttpUrl_(u)) throw new Error('Blocked address');
  var res = UrlFetchApp.fetch(u, {
    followRedirects: true,
    muteHttpExceptions: true,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en;q=0.9'
    }
  });
  var body = res.getContentText()
    .replace(/<base[^>]*>/gi, '')
    .replace(/<meta[^>]*http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '')
    .replace(/<meta[^>]*http-equiv=["']?X-Frame-Options["']?[^>]*>/gi, '');
  var navShim = '<script>(function(){document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href");if(!h||h[0]==="#"||/^javascript:/i.test(h))return;try{var abs=new URL(h,' + JSON.stringify(u) + ').href;if(/^https?:\\/\\//i.test(abs)){e.preventDefault();window.parent.postMessage({type:"SEE_NAV",url:abs,title:document.title||""},"*");}}catch(_){}},true);})();</script>';
  if (/<\/body>/i.test(body)) body = body.replace(/<\/body>/i, navShim + '</body>');
  else body += navShim;
  return JSON.stringify({
    status: res.getResponseCode(),
    url: u,
    body: body
  });
}

// ============================================================================
// 3) Niconico Video Custom APIs (Feed / Search / Overview / Comments / Domand HLS)
// ============================================================================

function makeActionTrackId_() {
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  var r = '';
  for (var i = 0; i < 10; i++) r += chars.charAt(Math.floor(Math.random() * chars.length));
  return r + '_' + Date.now();
}

function parseNicoCommands_(cmds) {
  var color = '#ffffff';
  var pos = 'naka';
  var size = 'medium';
  for (var i = 0; i < (cmds || []).length; i++) {
    var c = String(cmds[i] || '').toLowerCase();
    if (c === 'ue' || c === 'shita' || c === 'naka') pos = c;
    else if (c === 'big' || c === 'small') size = c;
    else if (NICO_COLOR_MAP_[c]) color = NICO_COLOR_MAP_[c];
    else if (/^#[0-9a-f]{6}$/i.test(c)) color = c;
  }
  return { color: color, pos: pos, size: size };
}

function fetchNicoSnapshot_(q, sort, offset, limit) {
  var sortVal = NICO_SORT_MAP_[sort] || '-viewCounter';
  var qs = 'q=' + encodeURIComponent(q || '') +
    '&targets=title,description,tags' +
    '&fields=contentId,title,description,viewCounter,mylistCounter,commentCounter,likeCounter,lengthSeconds,thumbnailUrl,startTime,categoryTags' +
    '&_sort=' + encodeURIComponent(sortVal) +
    '&_offset=' + Math.max(0, Number(offset || 0)) +
    '&_limit=' + Math.min(36, Math.max(1, Number(limit || 24))) +
    '&_context=youtube-see';
  var key = md5Key_('nicosnap_', qs);
  var hit = cacheGetStr_(key);
  if (hit) return hit;

  var res = UrlFetchApp.fetch(
    'https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search?' + qs,
    {
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; youtube-see/1.0)',
        'Accept': '*/*'
      }
    }
  );
  if (res.getResponseCode() !== 200) throw new Error('Snapshot HTTP ' + res.getResponseCode());
  var json = JSON.parse(res.getContentText());
  var rows = Array.isArray(json.data) ? json.data : [];
  var videos = rows.map(function (row) {
    return {
      id: String(row.contentId || ''),
      title: String(row.title || ''),
      description: stripNicoHtml_(row.description || '').slice(0, 180),
      views: Number(row.viewCounter || 0),
      comments: Number(row.commentCounter || 0),
      mylists: Number(row.mylistCounter || 0),
      likes: Number(row.likeCounter || 0),
      durationSeconds: Number(row.lengthSeconds || 0),
      thumbnail: String(row.thumbnailUrl || '').replace(/^http:/, 'https:'),
      publishedAt: String(row.startTime || '')
    };
  });
  var out = JSON.stringify({
    videos: videos,
    totalCount: Number((json.meta && json.meta.totalCount) || videos.length)
  });
  cachePutStr_(key, out, 120);
  return out;
}

function nicoFeed(category, sort) {
  var q = NICO_CATEGORY_QUERY_[String(category || 'ranking')] || '';
  return fetchNicoSnapshot_(q, String(sort || 'view'), 0, 24);
}

function nicoSearch(query, sort, offset) {
  return fetchNicoSnapshot_(String(query || '').trim(), String(sort || 'view'), Number(offset || 0), 24);
}

function fetchNicoGuestWatch_(videoId) {
  var key = 'nicoraw_' + videoId;
  var hit = cacheGetStr_(key);
  if (hit) return JSON.parse(hit);

  var tid = makeActionTrackId_();
  var res = UrlFetchApp.fetch(
    'https://www.nicovideo.jp/api/watch/v3_guest/' + encodeURIComponent(videoId) + '?actionTrackId=' + encodeURIComponent(tid),
    {
      muteHttpExceptions: true,
      headers: {
        'X-Frontend-Id': '6',
        'X-Frontend-Version': '0',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'ja,en;q=0.9',
        'Referer': 'https://www.nicovideo.jp/'
      }
    }
  );
  if (res.getResponseCode() !== 200) throw new Error('Niconico watch HTTP ' + res.getResponseCode());
  var json = JSON.parse(res.getContentText());
  if (!json || !json.data) throw new Error('Niconico watch empty');
  var wrapped = { data: json.data, actionTrackId: tid };
  cachePutStr_(key, JSON.stringify(wrapped), 45);
  return wrapped;
}

function nicoWatch(videoId) {
  var id = String(videoId || '').trim();
  if (!NICO_ID_RE_.test(id)) throw new Error('Invalid Niconico ID');

  try {
    var w = fetchNicoGuestWatch_(id);
    var data = w.data;
    var v = data.video || {};
    var count = v.count || {};
    var domand = (data.media && data.media.domand) || {};
    var vQs = (domand.videos || []).map(function (x) {
      return { id: String(x.id || ''), label: String(x.label || x.id || ''), isAvailable: Boolean(x.isAvailable) };
    });
    var aQs = (domand.audios || []).map(function (x) {
      return {
        id: String(x.id || ''),
        label: String((x.label && (x.label.bitrate || x.label.quality)) || x.id || ''),
        isAvailable: Boolean(x.isAvailable)
      };
    });
    var tags = (data.tag && Array.isArray(data.tag.items))
      ? data.tag.items.map(function (t) { return String((t && t.name) || ''); }).filter(Boolean)
      : [];
    var owner = data.owner || data.channel || {};
    var thumb = (v.thumbnail && (v.thumbnail.largeUrl || v.thumbnail.middleUrl || v.thumbnail.url)) || '';
    return JSON.stringify({
      id: String(v.id || id),
      title: String(v.title || id),
      description: stripNicoHtml_(v.description || ''),
      tags: tags,
      views: Number(count.view || 0),
      comments: Number(count.comment || 0),
      mylists: Number(count.mylist || 0),
      likes: Number(count.like || 0),
      durationSeconds: Number(v.duration || 0),
      publishedAt: String(v.registeredAt || ''),
      thumbnail: String(thumb).replace(/^http:/, 'https:'),
      owner: {
        id: String(owner.id || ''),
        name: String(owner.nickname || owner.name || 'ニコニコユーザー'),
        iconUrl: String(owner.iconUrl || (owner.thumbnail && owner.thumbnail.url) || '')
      },
      videoQualities: vQs,
      audioQualities: aQs,
      hasHls: Boolean(domand.accessRightKey && vQs.some(function (q) { return q.isAvailable; }))
    });
  } catch (e) {
    // Fallback: getthumbinfo XML
    var xmlRes = UrlFetchApp.fetch('https://ext.nicovideo.jp/api/getthumbinfo/' + encodeURIComponent(id), {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    var xml = xmlRes.getContentText();
    var pick = function (tag) {
      var m = xml.match(new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
      return m ? decodeEntities_(m[1]).trim() : '';
    };
    if (!pick('title')) throw new Error('Niconico watch failed');
    var tagList = [];
    var tm;
    var tagRe = /<tag[^>]*>([^<]+)<\/tag>/gi;
    while ((tm = tagRe.exec(xml)) !== null) tagList.push(decodeEntities_(tm[1]).trim());
    return JSON.stringify({
      id: id,
      title: pick('title'),
      description: stripNicoHtml_(pick('description')),
      tags: tagList,
      views: Number(pick('view_counter') || 0),
      comments: Number(pick('comment_num') || 0),
      mylists: Number(pick('mylist_counter') || 0),
      likes: 0,
      durationSeconds: 0,
      publishedAt: pick('first_retrieve'),
      thumbnail: pick('thumbnail_url').replace(/^http:/, 'https:'),
      owner: { id: pick('user_id'), name: pick('user_nickname') || 'ニコニコユーザー', iconUrl: pick('user_icon_url') },
      videoQualities: [],
      audioQualities: [],
      hasHls: false
    });
  }
}

function nicoComments(videoId) {
  var id = String(videoId || '').trim();
  if (!NICO_ID_RE_.test(id)) throw new Error('Invalid Niconico ID');

  var key = 'nicocmt_' + id;
  var hit = cacheGetStr_(key);
  if (hit) return hit;

  var w = fetchNicoGuestWatch_(id);
  var nvc = w.data.comment && w.data.comment.nvComment;
  if (!nvc || !nvc.server || !nvc.params || !nvc.threadKey) {
    return JSON.stringify({ comments: [], total: 0 });
  }
  var cRes = UrlFetchApp.fetch(String(nvc.server).replace(/\/+$/, '') + '/v1/threads', {
    method: 'post',
    contentType: 'text/plain;charset=UTF-8',
    payload: JSON.stringify({ params: nvc.params, threadKey: nvc.threadKey, additionals: {} }),
    muteHttpExceptions: true,
    headers: {
      'X-Frontend-Id': '6',
      'X-Frontend-Version': '0',
      'User-Agent': 'Mozilla/5.0'
    }
  });
  if (cRes.getResponseCode() !== 200) throw new Error('nvcomment HTTP ' + cRes.getResponseCode());
  var cJson = JSON.parse(cRes.getContentText());
  var threads = (cJson.data && Array.isArray(cJson.data.threads)) ? cJson.data.threads : [];
  var comments = [];
  for (var i = 0; i < threads.length; i++) {
    var th = threads[i];
    var fork = String((th && th.fork) || 'main');
    var list = (th && Array.isArray(th.comments)) ? th.comments : [];
    for (var j = 0; j < list.length; j++) {
      var c = list[j];
      if (!c || !c.body) continue;
      var st = parseNicoCommands_(c.commands);
      comments.push({
        id: String(c.id || (fork + '-' + (c.no || comments.length))),
        body: String(c.body),
        vposMs: Number(c.vposMs || 0),
        nicoruCount: Number(c.nicoruCount || 0),
        fork: fork,
        color: st.color,
        pos: st.pos,
        size: st.size
      });
    }
  }
  comments.sort(function (a, b) { return a.vposMs - b.vposMs; });
  var out = JSON.stringify({ comments: comments.slice(0, 1000), total: comments.length });
  cachePutStr_(key, out, 60);
  return out;
}

function nicoStream(videoId, videoQuality, audioQuality) {
  var id = String(videoId || '').trim();
  if (!NICO_ID_RE_.test(id)) throw new Error('Invalid Niconico ID');

  var w = fetchNicoGuestWatch_(id);
  var domand = w.data.media && w.data.media.domand;
  if (!domand || !domand.accessRightKey) throw new Error('HLSストリームを利用できません');

  var availV = (domand.videos || []).filter(function (x) { return x && x.isAvailable; });
  var availA = (domand.audios || []).filter(function (x) { return x && x.isAvailable; });
  if (!availV.length || !availA.length) throw new Error('視聴可能な画質がありません');

  var chosenV = availV.find(function (x) { return x.id === videoQuality; }) || availV[0];
  var chosenA = availA.find(function (x) { return x.id === audioQuality; }) || availA[0];

  var hlsRes = UrlFetchApp.fetch(
    'https://nvapi.nicovideo.jp/v1/watch/' + encodeURIComponent(id) + '/access-rights/hls?actionTrackId=' + encodeURIComponent(w.actionTrackId),
    {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ outputs: [[chosenV.id, chosenA.id]] }),
      muteHttpExceptions: true,
      headers: {
        'X-Frontend-Id': '6',
        'X-Frontend-Version': '0',
        'X-Request-With': 'https://www.nicovideo.jp',
        'X-Access-Right-Key': String(domand.accessRightKey),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    }
  );
  if (hlsRes.getResponseCode() < 200 || hlsRes.getResponseCode() >= 300) {
    throw new Error('HLS認証エラー (HTTP ' + hlsRes.getResponseCode() + ')');
  }
  var hdrs = hlsRes.getAllHeaders();
  var sc = hdrs['Set-Cookie'] || hdrs['set-cookie'] || '';
  var cookies = Array.isArray(sc) ? sc : (sc ? [String(sc)] : []);
  var cookieHeader = cookies.map(function (c) { return String(c).split(';')[0]; }).join('; ');

  var hJson = JSON.parse(hlsRes.getContentText());
  var contentUrl = String((hJson.data && hJson.data.contentUrl) || '');
  if (!contentUrl) throw new Error('HLS URLが空でした');

  var sid = id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  cachePutStr_('nicosid_' + sid, cookieHeader, 1800);

  return JSON.stringify({
    id: id,
    sessionId: sid,
    contentUrl: contentUrl,
    activeVideoId: String(chosenV.id),
    activeAudioId: String(chosenA.id),
    videoQualities: availV.map(function (x) {
      return { id: String(x.id), label: String(x.label || x.id) };
    }),
    audioQualities: availA.map(function (x) {
      return { id: String(x.id), label: String((x.label && (x.label.bitrate || x.label.quality)) || x.id) };
    })
  });
}

function nicoFetchText(sid, rawUrl) {
  var u = String(rawUrl || '').trim();
  if (!isAllowedPublicHttpUrl_(u) || !isNicoMediaHost_(u)) throw new Error('Blocked URL');
  var cookie = cacheGetStr_('nicosid_' + String(sid || '').trim());
  if (!cookie) throw new Error('Expired session');
  var res = UrlFetchApp.fetch(u, {
    muteHttpExceptions: true,
    headers: {
      'Cookie': cookie,
      'Origin': 'https://www.nicovideo.jp',
      'Referer': 'https://www.nicovideo.jp/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  return res.getContentText();
}

function nicoFetchBase64(sid, rawUrl) {
  var u = String(rawUrl || '').trim();
  if (!isAllowedPublicHttpUrl_(u) || !isNicoMediaHost_(u)) throw new Error('Blocked URL');
  var cookie = cacheGetStr_('nicosid_' + String(sid || '').trim());
  if (!cookie) throw new Error('Expired session');
  var res = UrlFetchApp.fetch(u, {
    muteHttpExceptions: true,
    headers: {
      'Cookie': cookie,
      'Origin': 'https://www.nicovideo.jp',
      'Referer': 'https://www.nicovideo.jp/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  var blob = res.getBlob();
  return JSON.stringify({
    ct: String(blob.getContentType() || 'application/octet-stream'),
    b64: Utilities.base64Encode(blob.getBytes())
  });
}

// =========================================================================
// PIXIV ARTWORK API (All-Ages / Safe Only + Image CDN Proxy Fallback)
// =========================================================================
var PIXIV_MODES_ = { daily: 1, weekly: 1, monthly: 1, rookie: 1, original: 1, male: 1, female: 1 };
var PIXIV_HEADERS_ = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Accept-Language': 'ja,en;q=0.9',
  'Referer': 'https://www.pixiv.net/'
};

function isPixivImgHost_(rawUrl) {
  var m = String(rawUrl || '').match(/^https?:\/\/([^/:?#]+)/i);
  if (!m) return false;
  var h = m[1].toLowerCase();
  return h === 'i.pximg.net' || h === 's.pximg.net' || h === 'wsrv.nl' || h === 'i0.wp.com' || h === 'i2.wp.com' || /\.pximg\.net$/i.test(h);
}

function pixivRanking(mode, page) {
  var m = PIXIV_MODES_[String(mode || 'daily').toLowerCase()] ? String(mode).toLowerCase() : 'daily';
  var p = Math.max(1, Math.min(10, Number(page) || 1));
  var ck = 'px_rank_' + m + '_' + p;
  var cached = cacheGetStr_(ck);
  if (cached) return cached;

  var res = UrlFetchApp.fetch(
    'https://www.pixiv.net/ranking.php?mode=' + encodeURIComponent(m) + '&content=illust&p=' + p + '&format=json',
    { muteHttpExceptions: true, headers: PIXIV_HEADERS_ }
  );
  if (res.getResponseCode() !== 200) throw new Error('Pixiv ranking HTTP ' + res.getResponseCode());
  var json = JSON.parse(res.getContentText());
  var list = (json.contents || []).filter(function (it) {
    return it && it.illust_id && Number((it.illust_content_type && it.illust_content_type.sexual) || 0) === 0;
  }).map(function (it) {
    return {
      id: String(it.illust_id),
      title: String(it.title || ''),
      userName: String(it.user_name || ''),
      thumbnail: String(it.url || '').replace('/c/240x480/', '/c/540x540_70/'),
      pageCount: Number(it.illust_page_count || 1),
      rank: Number(it.rank || 0)
    };
  });
  var out = JSON.stringify({ mode: m, page: p, artworks: list });
  cachePutStr_(ck, out, 180);
  return out;
}

function pixivSearch(query, page) {
  var q = String(query || '').trim();
  if (!q) return JSON.stringify({ query: '', page: 1, artworks: [] });
  var p = Math.max(1, Math.min(20, Number(page) || 1));
  var ck = 'px_s_' + Utilities.base64EncodeWebSafe(q + '_' + p).slice(0, 40);
  var cached = cacheGetStr_(ck);
  if (cached) return cached;

  var url = 'https://www.pixiv.net/ajax/search/artworks/' + encodeURIComponent(q)
    + '?word=' + encodeURIComponent(q) + '&order=date_d&mode=safe&p=' + p + '&s_mode=s_tag&type=all&lang=ja';
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: PIXIV_HEADERS_ });
  if (res.getResponseCode() !== 200) throw new Error('Pixiv search HTTP ' + res.getResponseCode());
  var json = JSON.parse(res.getContentText());
  var raw = (json.body && json.body.illustManga && json.body.illustManga.data) || [];
  var list = raw.filter(function (it) {
    return it && it.id && Number(it.xRestrict || 0) === 0 && !it.isAdContainer;
  }).map(function (it) {
    return {
      id: String(it.id),
      title: String(it.title || ''),
      userName: String(it.userName || ''),
      thumbnail: String(it.url || '').replace('/c/250x250_80_a2/', '/c/540x540_70/'),
      pageCount: Number(it.pageCount || 1)
    };
  });
  var out = JSON.stringify({ query: q, page: p, artworks: list });
  cachePutStr_(ck, out, 120);
  return out;
}

function pixivIllust(id) {
  var vid = String(id || '').trim();
  if (!/^\d{1,12}$/.test(vid)) throw new Error('Invalid Pixiv ID');
  var ck = 'px_d_' + vid;
  var cached = cacheGetStr_(ck);
  if (cached) return cached;

  var r1 = UrlFetchApp.fetch('https://www.pixiv.net/ajax/illust/' + encodeURIComponent(vid) + '?lang=ja', { muteHttpExceptions: true, headers: PIXIV_HEADERS_ });
  if (r1.getResponseCode() !== 200) throw new Error('Pixiv illust HTTP ' + r1.getResponseCode());
  var b = JSON.parse(r1.getContentText()).body;
  if (!b) throw new Error('Empty illust');
  if (Number(b.xRestrict || 0) !== 0) throw new Error('全年齢以外の作品は表示できません。');

  var pages = [];
  var r2 = UrlFetchApp.fetch('https://www.pixiv.net/ajax/illust/' + encodeURIComponent(vid) + '/pages?lang=ja', { muteHttpExceptions: true, headers: PIXIV_HEADERS_ });
  if (r2.getResponseCode() === 200) {
    var pj = JSON.parse(r2.getContentText()).body || [];
    pages = pj.map(function (p) { return String((p.urls && (p.urls.regular || p.urls.original || p.urls.small)) || ''); }).filter(Boolean);
  }
  if (!pages.length && b.urls) {
    var fb = b.urls.regular || b.urls.original || b.urls.small || '';
    if (fb) pages = [String(fb)];
  }
  var out = JSON.stringify({
    id: String(b.illustId || vid),
    title: String(b.illustTitle || b.title || ''),
    description: stripNicoHtml_(b.illustComment || b.description || ''),
    userName: String(b.userName || ''),
    tags: (b.tags && b.tags.tags ? b.tags.tags : []).map(function (t) { return String(t.tag || ''); }).filter(Boolean),
    pages: pages,
    likeCount: Number(b.likeCount || 0),
    bookmarkCount: Number(b.bookmarkCount || 0),
    viewCount: Number(b.viewCount || 0)
  });
  cachePutStr_(ck, out, 300);
  return out;
}

function pixivImgBase64(rawUrl) {
  var u = String(rawUrl || '').trim();
  if (!isAllowedPublicHttpUrl_(u) || !isPixivImgHost_(u)) throw new Error('Blocked URL');
  var res = UrlFetchApp.fetch(u, {
    muteHttpExceptions: true,
    headers: { 'Referer': 'https://www.pixiv.net/', 'User-Agent': PIXIV_HEADERS_['User-Agent'] }
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  var blob = res.getBlob();
  var ct = String(blob.getContentType() || 'image/jpeg');
  if (ct.indexOf('image/') !== 0) throw new Error('Not an image');
  return 'data:' + ct + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

