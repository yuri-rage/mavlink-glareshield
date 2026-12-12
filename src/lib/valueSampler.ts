// Fixed-rate history of bound widget values, for time-series charts.
//
// Every registered binding is sampled on one clock (10 Hz) into a ring buffer holding the last ten minutes, so a
// chart has a real time axis, a steady value still draws a line, history survives a widget remounting (switching
// dashboard tabs), and widgets bound to the same field share one buffer. Values are stored in the binding's base
// units; charts convert to display units when drawing, so changing unit system rescales the whole history.

import type { WidgetDataBinding } from '../types/widget';
import { onMessageCacheReset } from './messageCache';
import { SAMPLE_INTERVAL_MS, SampleRing } from './sampleRing';
import { applyBindingTransform, bindingKey, isStale, resolveRawValue } from './widgetValues';

interface SeriesEntry {
  binding: WidgetDataBinding;
  ring: SampleRing;
  refs: number;
  staleAfterSec?: number;
}

type StateGetter = () => any;

class ValueSampler {
  private series = new Map<string, SeriesEntry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private getState: StateGetter = () => ({});

  /** Where values are read from (the telemetry store); set once by the app, or by tests. */
  setStateGetter(getter: StateGetter) {
    this.getState = getter;
  }

  /** The ring for a binding, created if needed. Does not start sampling; see acquire(). */
  seriesFor(binding: WidgetDataBinding, staleAfterSec?: number): { key: string; ring: SampleRing } {
    const key = bindingKey(binding);
    let entry = this.series.get(key);
    if (!entry) {
      entry = { binding: { ...binding }, ring: new SampleRing(), refs: 0, staleAfterSec };
      this.series.set(key, entry);
    }
    if (staleAfterSec !== undefined) entry.staleAfterSec = staleAfterSec;
    return { key, ring: entry.ring };
  }

  /** Start recording a binding. Returns its ring and a release function; history is kept after release. */
  acquire(binding: WidgetDataBinding, staleAfterSec?: number): { key: string; ring: SampleRing; release: () => void } {
    const { key, ring } = this.seriesFor(binding, staleAfterSec);
    const entry = this.series.get(key)!;
    entry.refs++;
    this.ensureTimer();
    let released = false;
    return {
      key,
      ring,
      release: () => {
        if (released) return;
        released = true;
        entry.refs = Math.max(0, entry.refs - 1);
        if (![...this.series.values()].some((e) => e.refs > 0)) this.stopTimer();
      },
    };
  }

  /** Subscribers per series (tests). */
  refCount(key: string): number {
    return this.series.get(key)?.refs ?? 0;
  }

  getRing(key: string): SampleRing | undefined {
    return this.series.get(key)?.ring;
  }

  /** Take one sample of every binding that has a subscriber (exposed for tests). */
  sampleNow(now = Date.now()) {
    const state = this.getState();
    for (const entry of this.series.values()) {
      if (entry.refs === 0) continue;
      const raw = resolveRawValue(entry.binding, state);
      let value = NaN;
      if (typeof raw === 'number' && Number.isFinite(raw)) value = applyBindingTransform(raw, entry.binding);
      else if (typeof raw === 'string' && Number.isFinite(parseFloat(raw))) {
        value = applyBindingTransform(parseFloat(raw), entry.binding);
      }
      if (isStale(entry.binding, entry.staleAfterSec, now).stale) value = NaN;
      entry.ring.push(now, value);
    }
  }

  /** Every series' history dropped; subscriptions stay. */
  clearHistory() {
    for (const entry of this.series.values()) entry.ring.clear();
  }

  reset() {
    this.stopTimer();
    this.series.clear();
  }

  private ensureTimer() {
    if (this.timer || typeof setInterval === 'undefined') return;
    this.timer = setInterval(() => this.sampleNow(), SAMPLE_INTERVAL_MS);
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export const valueSampler = new ValueSampler();

// The values start over (another vehicle, a replay started or stopped, a new connection): so does their history, or
// a chart would join the new line onto the old one. A link that dropped and came back by itself keeps it (the gap
// shows the dropout), as the link-quality history does.
onMessageCacheReset(({ keepLinkHistory }) => {
  if (!keepLinkHistory) valueSampler.clearHistory();
});
