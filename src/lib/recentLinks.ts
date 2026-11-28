// Recent links: the last few links that connected (a bridge URL, a UDP port, a TCP host:port, a desktop serial port
// and its baud rate), newest first, for the Link settings' Recent list. Recorded when a link connects, not when
// Connect is pressed, so an address that never worked isn't kept. A browser's serial device isn't kept: its port
// picker can't be filled in, and serialDevices.ts already remembers the chosen device.

import { maskToken } from './pairing';

export type RecentLink =
  | { kind: 'websocket'; url: string; at: number }
  | { kind: 'udp'; port: number; at: number }
  | { kind: 'tcp'; target: string; at: number }
  | { kind: 'serial'; path: string; baud: number; at: number };

export const MAX_RECENT_LINKS = 8;
const STORAGE_KEY = 'mavlink_glareshield_recent_links';

/** What makes two entries the same link (a serial port's baud rate is a setting of it, not another link). */
export function recentLinkKey(l: RecentLink): string {
  switch (l.kind) {
    case 'websocket':
      return `ws ${l.url}`;
    case 'udp':
      return `udp ${l.port}`;
    case 'tcp':
      return `tcp ${l.target}`;
    case 'serial':
      return `serial ${l.path}`;
  }
}

/** The list with `link` first (replacing the same link's older entry), at most MAX_RECENT_LINKS long. */
export function addRecentLink(list: RecentLink[], link: RecentLink): RecentLink[] {
  const key = recentLinkKey(link);
  return [link, ...list.filter((l) => recentLinkKey(l) !== key)].slice(0, MAX_RECENT_LINKS);
}

/** A short label for the list (a pairing token masked). */
export function recentLinkLabel(l: RecentLink): string {
  switch (l.kind) {
    case 'websocket':
      return maskToken(l.url);
    case 'udp':
      return `UDP port ${l.port}`;
    case 'tcp':
      return `TCP ${l.target}`;
    case 'serial':
      return `${l.path} @ ${l.baud}`;
  }
}

/** Only well-formed entries, and the native links (UDP, TCP, serial by path) only where they can open. */
export function sanitizeRecentLinks(raw: unknown, native: boolean): RecentLink[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentLink[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0;
    if (r.kind === 'websocket' && typeof r.url === 'string' && r.url.trim()) {
      out.push({ kind: 'websocket', url: r.url.trim(), at });
    } else if (!native) {
      continue;
    } else if (r.kind === 'udp' && Number.isInteger(r.port) && r.port > 0 && r.port < 65536) {
      out.push({ kind: 'udp', port: r.port, at });
    } else if (r.kind === 'tcp' && typeof r.target === 'string' && r.target.trim()) {
      out.push({ kind: 'tcp', target: r.target.trim(), at });
    } else if (r.kind === 'serial' && typeof r.path === 'string' && r.path && Number.isInteger(r.baud) && r.baud > 0) {
      out.push({ kind: 'serial', path: r.path, baud: r.baud, at });
    }
  }
  // Duplicates (a hand-edited list) collapse to their first, newest, entry.
  return out.reduceRight<RecentLink[]>((acc, l) => addRecentLink(acc, l), []).slice(0, MAX_RECENT_LINKS);
}

export function loadRecentLinks(native: boolean): RecentLink[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return raw ? sanitizeRecentLinks(JSON.parse(raw), native) : [];
  } catch {
    return [];
  }
}

export function saveRecentLinks(list: RecentLink[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (list.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

/**
 * How well `query` matches `text` as a fuzzy find: its characters in order, not necessarily together (case ignored).
 * Higher is better: runs of adjacent characters and a match at the start or after a separator (`/`, `:`, `.`) count
 * extra, and a shorter text wins a tie. null when they don't all appear in order; an empty query matches everything.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  let score = 0;
  let at = 0;
  let prev = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    score += 1;
    if (i === prev + 1) score += 2;
    if (i === 0 || '/:.@ '.includes(t[i - 1])) score += 1.5;
    prev = i;
    at = i + 1;
  }
  return score - t.length * 0.01;
}

/** The entries matching `query`, best first (all of them, newest first, for an empty query). */
export function fuzzyFilter<T>(items: T[], query: string, text: (item: T) => string): T[] {
  if (!query.trim()) return items;
  return items
    .map((item, i) => ({ item, i, score: fuzzyScore(query, text(item)) }))
    .filter((m): m is { item: T; i: number; score: number } => m.score !== null)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((m) => m.item);
}
