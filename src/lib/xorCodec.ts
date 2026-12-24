/**
 * Compact URL codec helper for the `see` web viewer.
 */
export function xorEncode(input: string): string {
  if (!input) return '';
  const encoded = encodeURIComponent(input);
  let out = '';
  for (let i = 0; i < encoded.length; i++) {
    const ch = encoded[i];
    if (i % 2 === 1) {
      out += String.fromCharCode(ch.charCodeAt(0) ^ 2);
    } else {
      out += ch;
    }
  }
  return encodeURIComponent(out);
}

export function xorDecode(input: string): string {
  if (!input) return '';
  try {
    const unescaped = decodeURIComponent(input);
    let out = '';
    for (let i = 0; i < unescaped.length; i++) {
      const ch = unescaped[i];
      if (i % 2 === 1) {
        out += String.fromCharCode(ch.charCodeAt(0) ^ 2);
      } else {
        out += ch;
      }
    }
    return decodeURIComponent(out);
  } catch {
    return '';
  }
}

export type SearchEngineId = 'duckduckgo' | 'google' | 'bing' | 'brave' | 'startpage' | 'wikipedia';

export const SEARCH_ENGINES: Record<SearchEngineId, { name: string; template: (q: string) => string }> = {
  duckduckgo: {
    name: 'DuckDuckGo',
    template: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
  },
  google: {
    name: 'Google',
    template: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  bing: {
    name: 'Bing',
    template: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  brave: {
    name: 'Brave',
    template: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
  },
  startpage: {
    name: 'Startpage',
    template: (q) => `https://www.startpage.com/sp/search?query=${encodeURIComponent(q)}`,
  },
  wikipedia: {
    name: 'Wikipedia',
    template: (q) => `https://ja.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  },
};

export function resolveOmniboxInput(raw: string, engine: SearchEngineId = 'duckduckgo'): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(trimmed) && !trimmed.includes(' ')) {
    return `https://${trimmed}`;
  }
  return (SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo).template(trimmed);
}

export function buildProxyUrl(targetUrl: string, useXor = true): string {
  if (!targetUrl) return '';
  if (useXor) {
    return `/api/proxy?u=${encodeURIComponent(xorEncode(targetUrl))}&codec=xor`;
  }
  return `/api/proxy?url=${encodeURIComponent(targetUrl)}&codec=plain`;
}
