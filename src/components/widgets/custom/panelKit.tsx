// Hooks and small pieces shared by the custom widget panels.

import React, { createContext, useCallback, useContext, useEffect, useId, useState, useSyncExternalStore } from 'react';

import { readBinding, type AlertState, type BindingReading, type UnitSystem } from '../../../lib/widgetValues';
import { mavlinkConnection } from '../../../mavlink/connection';
import { sendTrackedCommand, useTelemetryStore } from '../../../store/telemetryStore';
import type { CustomWidgetDefinition, WidgetDataBinding } from '../../../types/widget';
import type { ColorScheme } from './palette';
import { describeAck, type AckView } from './panelModel';

/** Re-read bound values at this rate (and on unit / definition changes). */
const READ_INTERVAL_MS = 125;

/**
 * Binding readings re-evaluated on a fixed clock, so staleness is noticed even when nothing arrives. `staleAfterSec`
 * is one timeout for all of them, or one per binding.
 */
export function useBindingReadings(
  bindings: WidgetDataBinding[],
  system: UnitSystem,
  staleAfterSec?: number | readonly (number | undefined)[]
): BindingReading[] {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (bindings.length === 0) return;
    const timer = setInterval(() => setTick((t) => (t + 1) % 1_000_000), READ_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [bindings.length]);
  const state = useTelemetryStore.getState();
  const now = Date.now();
  return bindings.map((b, i) =>
    readBinding(b, state, system, typeof staleAfterSec === 'object' ? staleAfterSec[i] : staleAfterSec, now)
  );
}

/** The vehicle's system and component IDs, for addressing commands. */
export function useVehicleTarget() {
  const sysId = useTelemetryStore((s) => s.heartbeat.systemId || 1);
  const compId = useTelemetryStore((s) => s.heartbeat.componentId || 1);
  return { sysId, compId };
}

/**
 * Content width of an element, tracked as it resizes (`null` before first measurement or in non-DOM tests).
 * `ref` is a callback ref, so measuring starts whenever the element mounts, including after a first render
 * that returned something else (an empty state, say).
 */
export function usePanelWidth<T extends HTMLElement>(enabled = true) {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const ref = useCallback((node: T | null) => setEl(node), []);
  useEffect(() => {
    if (!enabled || !el) return;
    if (el.clientWidth > 0) setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled, el]);
  return { ref, width };
}

/**
 * The room a panel's content has: the size of its parent (the panel's body, which a Cockpit pane sizes), tracked as
 * it resizes; null before the first measurement. Small changes (under 2 px) are ignored, so content sized from it
 * settles rather than nudging its own container back and forth.
 */
export function usePanelRoom<T extends HTMLElement>(enabled = true) {
  const [el, setEl] = useState<T | null>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  const ref = useCallback((node: T | null) => setEl(node), []);
  useEffect(() => {
    const parent = el?.parentElement;
    if (!enabled || !parent) return;
    const update = (w: number, h: number) =>
      setRoom((r) => (r && Math.abs(r.w - w) < 2 && Math.abs(r.h - h) < 2 ? r : { w, h }));
    if (parent.clientWidth > 0) update(parent.clientWidth, parent.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => update(entry.contentRect.width, entry.contentRect.height));
    ro.observe(parent);
    return () => ro.disconnect();
  }, [enabled, el]);
  return { ref, room };
}

/**
 * A font size (px) for a line of `ems` em-widths to fill `w` x `h`: as wide as the line fits, and at most
 * `heightShare` of the height (the rest for other lines and padding), within [min, max]. A content whose height
 * follows this font stays smaller than its room, so a panel sized by its content doesn't grow itself.
 */
export function fitFontPx(
  room: { w: number; h: number },
  ems: number,
  { heightShare = 0.55, min = 16, max = 112 }: { heightShare?: number; min?: number; max?: number } = {}
): number {
  const byWidth = (room.w * 0.92) / Math.max(ems, 1);
  const byHeight = room.h * heightShare;
  return Math.round(Math.max(min, Math.min(max, byWidth, byHeight)));
}

/**
 * For panels with many small fixed sizes (controls, a text readout): in a Cockpit pane, the whole panel is zoomed
 * (CSS zoom) to fill the room its panel has, between 1 and `maxZoom`, and no further than leaves it `minWidth` px
 * wide (in its own px). The content's natural height (what a ResizeObserver reports for a zoomed element) sets it:
 * the zoomed panel takes at most 92% of the room's height, so it never grows its own pane. Changes under 0.05 are
 * ignored, so a panel that wraps differently when zoomed settles. `outerRef` goes on a wrapper, `innerRef` (with
 * `zoom`) on the element inside it.
 */
export function usePaneZoom(enabled: boolean, { maxZoom = 1.6, minWidth = 240 } = {}) {
  const { ref: outerRef, room } = usePanelRoom<HTMLDivElement>(enabled);
  const [inner, setInner] = useState<HTMLDivElement | null>(null);
  const innerRef = useCallback((node: HTMLDivElement | null) => setInner(node), []);
  const [natural, setNatural] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) =>
      setNatural((h) => (h !== null && Math.abs(h - e.contentRect.height) < 2 ? h : e.contentRect.height))
    );
    ro.observe(inner);
    return () => ro.disconnect();
  }, [enabled, inner]);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    if (!enabled || !room || !natural) return;
    const target = Math.max(1, Math.min(maxZoom, room.w / minWidth, (room.h * 0.92) / natural));
    setZoom((z) => (Math.abs(z - target) < 0.05 ? z : Math.round(target * 20) / 20));
  }, [enabled, room, natural, maxZoom, minWidth]);
  return { outerRef, innerRef, zoom: enabled ? zoom : 1 };
}

/**
 * One text size for a card's main values (stat cards, LED words, gauge and compass readouts): each panel reports the
 * size it fits, and all use the smallest, so values in a card read at one height rather than each as large as its
 * own tile allows. One per card (CustomWidgetRenderer).
 */
export class FontShare {
  private sizes = new Map<string, number>();
  private subs = new Set<() => void>();
  private current: number | null = null;
  set(id: string, px: number | null) {
    if (px === null) this.sizes.delete(id);
    else this.sizes.set(id, px);
    const min = this.sizes.size ? Math.min(...this.sizes.values()) : null;
    if (min === this.current) return;
    this.current = min;
    this.subs.forEach((f) => f());
  }
  get = () => this.current;
  subscribe = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };
}

export const FontShareContext = createContext<FontShare | null>(null);
const noSubscribe = () => () => {};

/**
 * The value size to draw at: the panel's own fit (`px`), no larger than the card's shared size. `report: false` reads
 * the shared size without setting it (an LED's words, which may be a long phrase, follow the values but don't shrink
 * them). null when `px` is.
 */
export function useSharedFont(px: number | null, report = true): number | null {
  const share = useContext(FontShareContext);
  const id = useId();
  useEffect(() => {
    if (!share || !report) return;
    share.set(id, px);
    return () => share.set(id, null);
  }, [share, id, px, report]);
  const shared = useSyncExternalStore(share?.subscribe ?? noSubscribe, () => share?.get() ?? null);
  if (px === null) return null;
  return shared === null ? px : Math.min(px, shared);
}

/** Sends a command and tracks the vehicle's COMMAND_ACK (or timeout) for display under the control. */
export function useCommandSender() {
  const [ack, setAck] = useState<AckView | null>(null);
  /** `onResult` hears the outcome (accepted / in progress / rejected, which includes no response). */
  const send = (packet: Uint8Array, label: string, onResult?: (status: AckView['status']) => void) => {
    setAck({ status: 'pending', text: 'Sent, awaiting acknowledgment', time: Date.now() });
    void sendTrackedCommand(packet, { label }).then((info) => {
      const view = describeAck(info);
      setAck(view);
      onResult?.(view.status);
    });
  };
  /** A message the vehicle doesn't acknowledge (e.g. SYSTEM_TIME): send it and say so. */
  const sendUnacknowledged = (packet: Uint8Array, note: string) => {
    const sent = mavlinkConnection.send(packet);
    setAck(
      sent
        ? { status: 'accepted', text: `Sent (${note})`, time: Date.now() }
        : { status: 'rejected', text: 'Not sent (link down)', time: Date.now() }
    );
  };
  return { ack, send, sendUnacknowledged };
}

export const AckChip: React.FC<{ ack: AckView | null }> = ({ ack }) => {
  if (!ack) return null;
  const tone =
    ack.status === 'accepted'
      ? 'text-emerald-400 bg-emerald-950/40 border-emerald-800/40'
      : ack.status === 'rejected'
        ? 'text-red-400 bg-red-950/40 border-red-800/40'
        : 'text-amber-400 bg-amber-950/40 border-amber-800/40';
  return (
    <p
      className={`rounded border px-1.5 py-0.5 text-center font-mono text-[10px] ${tone} ${ack.status === 'pending' ? 'animate-pulse' : ''}`}
    >
      {ack.text} · {new Date(ack.time).toLocaleTimeString()}
    </p>
  );
};

export interface SchemeClasses {
  icon: string;
  stroke: string;
  bg: string;
  button: string;
  accent: string;
  toggleActive: string;
  ledActive: string;
  valueText: string;
}

export const SCHEME_CLASSES: Record<ColorScheme, SchemeClasses> = {
  default: {
    icon: 'text-sky-400',
    stroke: 'stroke-sky-500',
    bg: 'bg-sky-500',
    button: 'bg-sky-600 hover:bg-sky-700',
    accent: 'accent-sky-500',
    toggleActive: 'border-sky-500 bg-sky-950/60 text-sky-400',
    ledActive: 'bg-emerald-400 border-emerald-300 shadow-emerald-500/50',
    valueText: 'text-zinc-100',
  },
  blue: {
    icon: 'text-sky-400',
    stroke: 'stroke-sky-500',
    bg: 'bg-sky-500',
    button: 'bg-sky-600 hover:bg-sky-700',
    accent: 'accent-sky-500',
    toggleActive: 'border-sky-500 bg-sky-950/60 text-sky-400',
    ledActive: 'bg-sky-400 border-sky-300 shadow-sky-500/50',
    valueText: 'text-sky-100',
  },
  green: {
    icon: 'text-emerald-400',
    stroke: 'stroke-emerald-500',
    bg: 'bg-emerald-500',
    button: 'bg-emerald-600 hover:bg-emerald-700',
    accent: 'accent-emerald-500',
    toggleActive: 'border-emerald-500 bg-emerald-950/60 text-emerald-400',
    ledActive: 'bg-emerald-400 border-emerald-300 shadow-emerald-500/50',
    valueText: 'text-emerald-100',
  },
  amber: {
    icon: 'text-amber-400',
    stroke: 'stroke-amber-500',
    bg: 'bg-amber-500',
    button: 'bg-amber-600 hover:bg-amber-700',
    accent: 'accent-amber-500',
    toggleActive: 'border-amber-500 bg-amber-950/60 text-amber-400',
    ledActive: 'bg-amber-400 border-amber-300 shadow-amber-500/50',
    valueText: 'text-amber-300',
  },
  red: {
    icon: 'text-red-400',
    stroke: 'stroke-red-500',
    bg: 'bg-red-500',
    button: 'bg-red-600 hover:bg-red-700',
    accent: 'accent-red-500',
    toggleActive: 'border-red-500 bg-red-950/60 text-red-400',
    ledActive: 'bg-red-400 border-red-300 shadow-red-500/50',
    valueText: 'text-red-300',
  },
};

/** What every panel receives from its card. */
export interface PanelProps {
  /** The panel's own settings (for a single-panel card, the whole widget definition). */
  def: CustomWidgetDefinition;
  /** The values the panel displays (panelBindings), in order. */
  bindings: WidgetDataBinding[];
  /** Current readings of `bindings`. */
  readings: BindingReading[];
  /** Reading of the toggle feedback field, if any. */
  feedback?: BindingReading;
  system: UnitSystem;
  alert: AlertState;
  /** Every displayed reading is stale. */
  staleAll: boolean;
  /** Color scheme after alerts, as Tailwind classes and an accent hex. */
  scheme: SchemeClasses;
  accentHex: string;
}
