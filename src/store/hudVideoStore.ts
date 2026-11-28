// The HUD's video background settings (the stream under the symbology), shared by every HUD on screen and kept in
// this browser. The stream itself (HudVideoStream: on or off, address, transport, token, fit, snapshot rate) belongs
// to the vehicle, so each profile keeps its own and a profile switch brings it along (dashboardStore.switchProfile);
// how the video is shown (opacity, darken, symbology brightness) is the operator's and stays as it is.

import { create } from 'zustand';

export interface HudVideoConfig {
  enabled: boolean;
  url: string;
  type: 'mjpeg' | 'snapshot' | 'video' | 'whep';
  /** WHEP: bearer token for the endpoint, if it needs one. */
  whepToken?: string;
  fit: 'cover' | 'contain';
  opacity: number;
  darken: number;
  snapshotIntervalMs: number;
  symbologyBrightness: number;
}

/** The part of the config that is the vehicle's stream (kept per profile). */
export type HudVideoStream = Pick<
  HudVideoConfig,
  'enabled' | 'url' | 'type' | 'whepToken' | 'fit' | 'snapshotIntervalMs'
>;

const STORAGE_KEY = 'glareshield_hud_video_config';
const TYPES = new Set(['mjpeg', 'snapshot', 'video', 'whep']);

export const DEFAULT_HUD_VIDEO_CONFIG: HudVideoConfig = {
  enabled: false,
  url: '',
  type: 'mjpeg',
  fit: 'cover',
  opacity: 1.0,
  darken: 0.2,
  snapshotIntervalMs: 200,
  symbologyBrightness: 1.0,
  whepToken: '',
};

/** A stored stream, checked: only valid fields kept, or undefined when it isn't one. */
export function sanitizeVideoStream(raw: unknown): HudVideoStream | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled !== 'boolean' || typeof r.url !== 'string') return undefined;
  return {
    enabled: r.enabled,
    url: r.url,
    type: typeof r.type === 'string' && TYPES.has(r.type) ? (r.type as HudVideoConfig['type']) : 'mjpeg',
    whepToken: typeof r.whepToken === 'string' ? r.whepToken : '',
    fit: r.fit === 'contain' ? 'contain' : 'cover',
    snapshotIntervalMs:
      typeof r.snapshotIntervalMs === 'number' && r.snapshotIntervalMs > 0
        ? r.snapshotIntervalMs
        : DEFAULT_HUD_VIDEO_CONFIG.snapshotIntervalMs,
  };
}

export function streamOf(cfg: HudVideoConfig): HudVideoStream {
  const { enabled, url, type, whepToken, fit, snapshotIntervalMs } = cfg;
  return { enabled, url, type, whepToken, fit, snapshotIntervalMs };
}

function loadHudVideoConfig(): HudVideoConfig {
  if (typeof localStorage === 'undefined') return DEFAULT_HUD_VIDEO_CONFIG;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_HUD_VIDEO_CONFIG;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_HUD_VIDEO_CONFIG,
      ...parsed,
      symbologyBrightness:
        typeof parsed.symbologyBrightness === 'number'
          ? Math.max(0.1, Math.min(2.0, parsed.symbologyBrightness))
          : DEFAULT_HUD_VIDEO_CONFIG.symbologyBrightness,
    };
  } catch {
    return DEFAULT_HUD_VIDEO_CONFIG;
  }
}

function saveHudVideoConfig(cfg: HudVideoConfig) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {}
}

export const useHudVideo = create<{ config: HudVideoConfig }>(() => ({ config: loadHudVideoConfig() }));

/** Changes the HUD video settings (and saves them). */
export function updateHudVideo(updates: Partial<HudVideoConfig>) {
  const config = { ...useHudVideo.getState().config, ...updates };
  saveHudVideoConfig(config);
  useHudVideo.setState({ config });
}
