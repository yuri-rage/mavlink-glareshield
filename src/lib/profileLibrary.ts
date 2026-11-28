// The profile library: several dashboards (tabs, widgets, layouts) kept in this browser, one of them active, for
// quick switching (the header's profile menu, Profiles & Backup). A profile can be linked to a kind of vehicle
// and/or a system ID, and is switched to when that vehicle becomes the selected one (useProfileAutoSwitch).
//
// The active profile itself lives where it always has (dashboardStore's own storage key), so a browser with no
// library keeps working, and gets one entry made from it on first load. The library holds every profile; the active
// entry's copy is brought up to date when another is switched to.

import type { VehicleCategory } from '../mavlink/messages';
import { sanitizeVideoStream, type HudVideoStream } from '../store/hudVideoStore';
import type { DashboardProfile } from '../types/widget';

/** Which vehicle a profile is for: a kind of vehicle, a system ID, or both (all must match). */
export interface ProfileLink {
  category?: VehicleCategory;
  systemId?: number;
}

export interface ProfileEntry {
  id: string;
  /** Its name is the profile's own `name`. */
  profile: DashboardProfile;
  link?: ProfileLink;
  /**
   * The HUD video stream that goes with this profile's vehicle (hudVideoStore): saved as the profile is switched
   * away from, brought back when it's switched to. Kept here, not in the profile, so an exported profile file never
   * carries a stream's token.
   */
  video?: HudVideoStream;
}

export interface ProfileLibrary {
  activeId: string;
  entries: ProfileEntry[];
}

const STORAGE_KEY = 'mavlink_glareshield_profile_library_v1';
const CATEGORIES = new Set<VehicleCategory>(['copter', 'plane', 'rover', 'sub', 'tracker', 'generic']);

export const CATEGORY_LABELS: Record<VehicleCategory, string> = {
  copter: 'Copter / heli',
  plane: 'Plane / VTOL',
  rover: 'Rover / boat',
  sub: 'Sub',
  tracker: 'Antenna tracker',
  generic: 'Other vehicle',
};

export function newProfileId(): string {
  return `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** A link with only what's valid in it, or undefined when nothing is. */
export function sanitizeLink(raw: unknown): ProfileLink | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const link: ProfileLink = {};
  if (typeof r.category === 'string' && CATEGORIES.has(r.category as VehicleCategory))
    link.category = r.category as VehicleCategory;
  if (typeof r.systemId === 'number' && Number.isInteger(r.systemId) && r.systemId >= 1 && r.systemId <= 255)
    link.systemId = r.systemId;
  return link.category || link.systemId ? link : undefined;
}

/** A short description of a link, for the lists ("Rover / boat · ID 2"). */
export function linkLabel(link: ProfileLink | undefined): string {
  if (!link) return '';
  return [link.category ? CATEGORY_LABELS[link.category] : '', link.systemId ? `ID ${link.systemId}` : '']
    .filter(Boolean)
    .join(' · ');
}

/**
 * The profile for a vehicle: the linked one that matches it most closely. A system ID match counts more than a
 * kind of vehicle, and a profile linked to both must match both. Unlinked profiles are never picked. null when none
 * matches.
 */
export function pickProfileFor(
  entries: ProfileEntry[],
  vehicle: { systemId: number; category: VehicleCategory }
): ProfileEntry | null {
  let best: ProfileEntry | null = null;
  let bestScore = 0;
  for (const e of entries) {
    const l = e.link;
    if (!l || (!l.category && !l.systemId)) continue;
    if (l.systemId !== undefined && l.systemId !== vehicle.systemId) continue;
    if (l.category !== undefined && l.category !== vehicle.category) continue;
    const score = (l.systemId !== undefined ? 2 : 0) + (l.category !== undefined ? 1 : 0);
    if (score > bestScore) {
      best = e;
      bestScore = score;
    }
  }
  return best;
}

/**
 * A stored library, checked: entries with an id and a profile that has tabs (the profile's own contents are cleaned
 * as they're loaded, by the dashboard store), ids unique, and an active id that names one of them. `active` is the
 * dashboard's current profile: it is the active entry's profile, or becomes the only entry when there's no library.
 */
export function sanitizeLibrary(raw: unknown, active: DashboardProfile): ProfileLibrary {
  const seen = new Set<string>();
  const entries: ProfileEntry[] = [];
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).entries : undefined;
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    const p = r.profile as DashboardProfile | undefined;
    if (typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
    if (!p || typeof p !== 'object' || !Array.isArray(p.tabs) || p.tabs.length === 0) continue;
    seen.add(r.id);
    const link = sanitizeLink(r.link);
    const video = sanitizeVideoStream(r.video);
    entries.push({ id: r.id, profile: p, ...(link ? { link } : {}), ...(video ? { video } : {}) });
  }
  const wanted = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).activeId : undefined;
  const activeEntry = entries.find((e) => e.id === wanted);
  if (!activeEntry) {
    // No library yet (or one that lost its active entry): the current dashboard is the active entry.
    const id = newProfileId();
    return { activeId: id, entries: [{ id, profile: active }, ...entries] };
  }
  activeEntry.profile = active;
  return { activeId: activeEntry.id, entries };
}

/**
 * The library with the active entry holding `profile` (the dashboard as it is now), and `video` (the HUD's stream
 * as it is now) when given.
 */
export function withActiveProfile(
  lib: ProfileLibrary,
  profile: DashboardProfile,
  video?: HudVideoStream
): ProfileLibrary {
  return {
    ...lib,
    entries: lib.entries.map((e) => (e.id === lib.activeId ? { ...e, profile, ...(video ? { video } : {}) } : e)),
  };
}

/** A name not already taken: `name`, or `name (2)`, `name (3)`… */
export function uniqueProfileName(entries: ProfileEntry[], name: string, exceptId?: string): string {
  const base = name.trim() || 'Profile';
  const taken = new Set(entries.filter((e) => e.id !== exceptId).map((e) => e.profile.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}

export function loadLibraryRaw(): unknown {
  try {
    const s = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function saveLibrary(lib: ProfileLibrary) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(lib));
  } catch (e) {
    console.warn('Failed to save the profile library:', e);
  }
}
