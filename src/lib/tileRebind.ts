// Rebinding a tile: picking a value a custom widget's tile shows (in a composite, one panel; or a single widget)
// without opening the full widget editor. A tile with several values (a value list, several gauges, a chart's series)
// changes one of them at a time. From a right-click on the tile (TileContextMenu: every tile has one, a tile without
// values offers the editor only), or a click on it in Edit Mode (through the panes' edit overlays). The change is to
// the widget's definition, so it shows wherever the widget is placed.

import { create } from 'zustand';

import type { CustomWidgetDefinition, WidgetDataBinding, WidgetPanelDefinition } from '../types/widget';

/**
 * A tile: the widget, and the panel in a composite (null for a single widget itself). `value` picks one of a
 * multi-value tile's values (a value list's row) to start on.
 */
export interface TileRef {
  widgetId: string;
  panelIndex: number | null;
  value?: number;
}

/** Panel types that show values from their bindings, which a rebind can change. */
const ONE_VALUE_TYPES = new Set(['stat-card', 'text-display', 'indicator-led', 'signal-bars']);
const MULTI_VALUE_TYPES = new Set(['gauge-radial', 'gauge-linear', 'sparkline', 'compass-rose', 'value-list']);

type ValueSource = Pick<WidgetPanelDefinition | CustomWidgetDefinition, 'displayType' | 'binding' | 'bindings'>;

/** One value a tile shows: its binding, and where it is kept (0: `binding`, n: `bindings[n - 1]`). */
export interface TileValue {
  slot: number;
  binding: WidgetDataBinding;
}

/** The values a panel (or a single widget) shows, in order, as the panel draws them (unset ones left out). */
export function panelValues(p: ValueSource | undefined): TileValue[] {
  if (!p) return [];
  const multi = MULTI_VALUE_TYPES.has(p.displayType);
  if (!multi && !ONE_VALUE_TYPES.has(p.displayType)) return [];
  const slots = multi ? [p.binding, ...(p.bindings ?? [])] : [p.binding];
  return slots.flatMap((b, slot) => (b?.messageName ? [{ slot, binding: b }] : []));
}

/** Whether a panel (or a single widget) shows any value a rebind can change. */
export function isRebindable(p: ValueSource | undefined): boolean {
  return panelValues(p).length > 0;
}

/** The tile's values and title, or null when it shows none. */
export function tileValue(
  def: CustomWidgetDefinition | undefined,
  panelIndex: number | null
): { values: TileValue[]; title: string; displayType: string } | null {
  if (!def) return null;
  if (panelIndex === null) {
    if (def.displayType === 'composite') return null;
    const values = panelValues(def);
    return values.length ? { values, title: def.name, displayType: def.displayType } : null;
  }
  const p = def.panels?.[panelIndex];
  const values = panelValues(p);
  return values.length ? { values, title: p!.title ?? '', displayType: p!.displayType } : null;
}

/** The panel (or widget) with `binding` in `slot`. */
function withBinding<T extends ValueSource>(p: T, slot: number, binding: WidgetDataBinding): T {
  if (slot === 0) return { ...p, binding };
  const bindings = [...(p.bindings ?? [])];
  bindings[slot - 1] = binding;
  return { ...p, bindings };
}

/** The widget with the tile's value in `slot` showing `binding` (and the tile titled `title`); the rest as it was. */
export function rebindTile(
  def: CustomWidgetDefinition,
  panelIndex: number | null,
  slot: number,
  binding: WidgetDataBinding,
  title: string
): CustomWidgetDefinition {
  if (panelIndex === null) return { ...withBinding(def, slot, binding), name: title.trim() || def.name };
  const panels = (def.panels ?? []).map((p, i) =>
    i === panelIndex ? { ...withBinding(p, slot, binding), title: title.trim() || undefined } : p
  );
  return { ...def, panels };
}

/** A tile under an element: its widget and panel (data-rebind-*), the value row under it, whether it shows values. */
function tileOf(el: Element): (TileRef & { hasValues: boolean }) | null {
  const tile = (el as HTMLElement).closest?.('[data-rebind-widget]') as HTMLElement | null;
  if (!tile) return null;
  const idx = tile.dataset.rebindPanel;
  const row = (el as HTMLElement).closest?.('[data-rebind-value]') as HTMLElement | null;
  const value = row && tile.contains(row) ? Number(row.dataset.rebindValue) : undefined;
  return {
    widgetId: tile.dataset.rebindWidget!,
    panelIndex: idx === undefined || idx === '' ? null : Number(idx),
    ...(value !== undefined && Number.isInteger(value) ? { value } : {}),
    hasValues: tile.dataset.rebindValues === 'true',
  };
}

/** The tile under an element (a right-click's target). */
export function tileFrom(el: EventTarget | null): (TileRef & { hasValues: boolean }) | null {
  return el instanceof Element ? tileOf(el) : null;
}

/** The tile at a point on the screen (under an edit overlay too), from its data-rebind-* attributes. */
export function tileAt(x: number, y: number): (TileRef & { hasValues: boolean }) | null {
  if (typeof document === 'undefined' || !document.elementsFromPoint) return null;
  for (const el of document.elementsFromPoint(x, y)) {
    const t = tileOf(el);
    if (t) return t;
  }
  return null;
}

interface RebindState {
  /** The tile whose value is being changed (the dialog is open). */
  editing: TileRef | null;
  /** The right-click menu: where, and for which tile. */
  menu: { x: number; y: number; tile: TileRef } | null;
  /** Opens the full widget editor (registered by the app), on a composite's panel when one is given. */
  openEditor: ((widgetId: string, panelIndex?: number | null) => void) | null;
}
export const useRebindStore = create<RebindState>(() => ({ editing: null, menu: null, openEditor: null }));

const ref = ({ widgetId, panelIndex, value }: TileRef): TileRef => ({
  widgetId,
  panelIndex,
  ...(value !== undefined ? { value } : {}),
});
export const openRebind = (tile: TileRef) => useRebindStore.setState({ editing: ref(tile), menu: null });
export const closeRebind = () => useRebindStore.setState({ editing: null });
export const openTileMenu = (x: number, y: number, tile: TileRef) =>
  useRebindStore.setState({ menu: { x, y, tile: ref(tile) } });
export const closeTileMenu = () => useRebindStore.setState({ menu: null });

/**
 * For an Edit Mode overlay (which covers the widget so it can be dragged): a click on a value tile under it opens the
 * dialog, a right-click on any tile the menu, and the pointer shows over a value tile.
 */
export const tileEditHandlers = {
  onClick: (e: { clientX: number; clientY: number }) => {
    const t = tileAt(e.clientX, e.clientY);
    if (t?.hasValues) openRebind(t);
  },
  onContextMenu: (e: { clientX: number; clientY: number; preventDefault: () => void }) => {
    const t = tileAt(e.clientX, e.clientY);
    if (!t) return;
    e.preventDefault();
    openTileMenu(e.clientX, e.clientY, t);
  },
  onMouseMove: (e: { clientX: number; clientY: number; currentTarget: EventTarget }) => {
    (e.currentTarget as HTMLElement).style.cursor = tileAt(e.clientX, e.clientY)?.hasValues ? 'pointer' : '';
  },
};
