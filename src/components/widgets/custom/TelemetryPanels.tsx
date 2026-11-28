// Read-only custom widget panels: numbers, lists, gauges, charts, compass, bars and LEDs.

import React, { useEffect, useMemo, useRef } from 'react';

import { valueSampler } from '../../../lib/valueSampler';
import { evaluateAlert, reservedChars, toDisplayUnits, type BindingReading } from '../../../lib/widgetValues';
import { useTelemetryStore } from '../../../store/telemetryStore';
import type { WidgetDataBinding } from '../../../types/widget';
import { useInPane } from '../../dashboard/paneContext';
import { GaugeGrid, type GridGauge } from './GaugeGrid';
import { LinearGauge } from './LinearGauge';
import { ACCENT_HEX, SERIES_HEX, useChromeColors, type ColorScheme } from './palette';
import { fitFontPx, usePanelRoom, useSharedFont, type PanelProps } from './panelKit';
import {
  displayBinding,
  extractMultiBarItems,
  gaugeLevels,
  isMultiGauge,
  multiBarGroup,
  multiBarItemsEqual,
  seriesLabel,
  SIGNAL_BARS,
  signalLevel,
  type MultiBarItem,
} from './panelModel';
import { RadialGauge, VIEW_HEIGHT } from './RadialGauge';
import { TimeSeriesChart, type ChartSeries } from './TimeSeriesChart';

/** The primary value in display units, with its range (min / max are configured in base units). */
function primaryView({ def, readings, system }: PanelProps) {
  const primary = readings[0];
  const pb = displayBinding(def.binding, system);
  return {
    primary,
    pb,
    unit: primary?.unit ?? def.binding?.unit ?? '',
    min: pb?.min ?? 0,
    max: pb?.max ?? 100,
    numVal: primary?.value ?? null,
    boundText: primary?.text ?? '--',
  };
}

/** The first extra value, drawn as a marker on single gauges and the compass rose. */
function secondaryView(bindings: WidgetDataBinding[], readings: BindingReading[]) {
  return bindings.length > 1 && readings[1]
    ? {
        value: readings[1].value,
        text: `${readings[1].text} ${readings[1].unit}`.trim(),
        label: seriesLabel(bindings[1]),
      }
    : null;
}

/** One gauge per value, each on its own scale (falling back to the first value's range). */
function gaugeItems({ def, bindings, readings, system }: PanelProps): GridGauge[] {
  const levels = gaugeLevels(bindings, readings);
  return bindings.map((b, i) => {
    const r = readings[i];
    const scaled = displayBinding({ ...b, min: b.min ?? def.binding?.min, max: b.max ?? def.binding?.max }, system);
    const level = levels[i];
    return {
      key: `${b.messageName}.${b.fieldName}.${i}`,
      label: seriesLabel(b),
      value: r?.value ?? null,
      text: r?.text ?? '--',
      unit: r?.unit ?? '',
      min: scaled?.min ?? 0,
      max: scaled?.max ?? 100,
      zoneBinding: scaled,
      accent:
        level === 'crit'
          ? ACCENT_HEX.red
          : level === 'warn'
            ? ACCENT_HEX.amber
            : b.color || ACCENT_HEX[(def.colorScheme || 'default') as ColorScheme],
      dimmed: Boolean(r?.stale),
    };
  });
}

/**
 * The widest text seen so far, and at least `reserved` (the width the value can reach: reservedChars), so a size
 * fitted to it holds as the value changes rather than overflowing when a digit is added.
 */
function useWidestChars(text: string, reserved = 0): number {
  const widest = useRef(0);
  widest.current = Math.max(widest.current, text.length, reserved);
  return widest.current;
}

/** Monospace glyph width, in em. */
const MONO_EM = 0.62;

export const StatPanel: React.FC<PanelProps> = (props) => {
  const { boundText, unit, pb } = primaryView(props);
  // The value fills the room its panel has: in a Cockpit pane its width and height (a large pane reads at a
  // glance), in a Flow card its width (the card's height follows its content), to a Flow-sized maximum. The card's
  // values share one size (useSharedFont).
  const inPane = useInPane();
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const chars = useWidestChars(boundText, reservedChars(pb));
  // The value in mono, then a gap and its unit at 0.4 em.
  const ems = (chars + 1) * MONO_EM + unit.length * 0.4 * MONO_EM;
  const desc = props.def.description;
  const fontPx = useSharedFont(
    !room
      ? null
      : inPane
        ? fitFontPx(room, ems, { heightShare: desc ? 0.45 : 0.6, min: 20 })
        : fitFontPx({ w: room.w, h: Infinity }, ems, { min: 20, max: 48 })
  );
  return (
    <div ref={ref} className={`py-1 text-center transition-opacity ${props.staleAll ? 'opacity-40' : ''}`}>
      <div
        className={`${fontPx ? '' : inPane ? 'text-2xl' : 'text-3xl'} font-mono font-bold leading-tight ${props.scheme.valueText}`}
        style={fontPx ? { fontSize: fontPx } : undefined}
      >
        {boundText}
        {/* A gap of its own, not a space at the value's size (which would be wide in a large pane). */}
        <span
          className={`${fontPx ? '' : 'text-sm'} ml-[0.4em] font-normal text-zinc-400`}
          style={fontPx ? { fontSize: Math.max(12, Math.round(fontPx * 0.4)) } : undefined}
        >
          {unit}
        </span>
      </div>
      {desc && (
        <p
          className={`mt-1 ${fontPx ? '' : 'text-[11px]'} text-zinc-500`}
          style={fontPx ? { fontSize: Math.max(11, Math.min(16, Math.round(fontPx * 0.22))) } : undefined}
        >
          {desc}
        </p>
      )}
    </div>
  );
};

export const TextPanel: React.FC<PanelProps> = (props) => {
  const { boundText, unit } = primaryView(props);
  return (
    <div
      className={`rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5 font-mono text-xs text-zinc-300 transition-opacity ${props.staleAll ? 'opacity-40' : ''}`}
    >
      {props.def.description || 'Raw output'}: <b className={props.scheme.icon}>{boundText}</b> {unit}
    </div>
  );
};

export const RadialGaugePanel: React.FC<PanelProps> = (props) => {
  const inPane = useInPane();
  const multi = isMultiGauge(props.def);
  const items = multi ? gaugeItems(props) : [];
  const { numVal, boundText, unit, min, max, pb } = primaryView(props);
  // One dial's height is its width times the viewBox's proportions: in a narrow tile (a composite panel, a size
  // container) it asks for no more height than the dial can use, not a flat 190 px with empty space above and below.
  // Outside a container cqw is the viewport's, so the 190 px applies as before.
  const sweep = props.def.gauge?.sweep ?? 240;
  const dialRatio = (VIEW_HEIGHT[sweep] ?? 160) / 232;
  // The readout follows the card's value size (it doesn't set it: a small dial mustn't shrink the card's numbers),
  // up to as large as the dial has room for between its pivot and the arc's ends (32 units, 28 for a half circle).
  // On screen a viewBox unit is the dial's scale: the box's width over 232, or its height over the viewBox's.
  const { ref, room } = usePanelRoom<HTMLDivElement>(!multi);
  const unitPx = room ? Math.min(room.w / 232, room.h / (VIEW_HEIGHT[sweep] ?? 160)) : null;
  const maxUnits = sweep === 180 ? 28 : 32;
  const readoutPx = useSharedFont(unitPx ? maxUnits * unitPx : null, false);
  const readoutSize = unitPx && readoutPx ? Math.max(20, readoutPx / unitPx) : null;
  return (
    // The dial is absolutely positioned so it fits the card instead of sizing it: the card's height comes from its
    // row (neighboring widgets, or the row-height setting), with a modest minimum.
    <div
      ref={ref}
      className={`relative flex-1 ${multi && items.length > 4 ? 'min-h-[240px]' : ''}`}
      // In a Cockpit pane (fixed height) it may shrink further when space is short; with room it still grows.
      style={
        multi && items.length > 4
          ? undefined
          : { minHeight: `min(${inPane ? 80 : 190}px, ${(dialRatio * 100).toFixed(1)}cqw)` }
      }
    >
      {multi ? (
        <GaugeGrid gauges={items} config={props.def.gauge} />
      ) : (
        <RadialGauge
          value={numVal}
          text={boundText}
          unit={unit}
          min={min}
          max={max}
          zoneBinding={pb}
          config={props.def.gauge}
          accent={props.accentHex}
          secondary={secondaryView(props.bindings, props.readings)}
          dimmed={props.staleAll}
          readoutSize={readoutSize}
        />
      )}
    </div>
  );
};

export const LinearGaugePanel: React.FC<PanelProps> = (props) => {
  // In a Cockpit pane the readout (and with it the bar) grows with the room: a single bar by the panel's height and
  // width, a stack of bars by the height each row gets. Elsewhere the usual sizes.
  const inPane = useInPane();
  const multi = isMultiGauge(props.def);
  const items = multi ? gaugeItems(props) : [];
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const { numVal, boundText, unit, min, max, pb } = primaryView(props);
  const chars = useWidestChars(boundText, reservedChars(pb));
  // A single bar: about 2.4 times its readout tall (readout, bar, labels); the readout no wider than half the row. In
  // a Flow card by width only, to a Flow-sized maximum.
  const ems = ((chars + 1) * MONO_EM + unit.length * 0.4 * MONO_EM) * 2;
  const own =
    !room || multi
      ? null
      : inPane
        ? fitFontPx(room, ems, { heightShare: 0.36, min: 24, max: 72 })
        : fitFontPx({ w: room.w, h: Infinity }, ems, { min: 24, max: 48 });
  const valuePx = useSharedFont(own);
  // A stack: each row about 3 times its readout tall.
  const rowPx =
    inPane && multi && room && items.length
      ? Math.max(14, Math.min(32, Math.round(room.h / items.length / 3.2)))
      : null;
  if (multi) {
    return (
      <div ref={ref} className="space-y-2.5">
        {items.map((g) => (
          <LinearGauge
            key={g.key}
            label={g.label}
            value={g.value}
            text={g.text}
            unit={g.unit}
            min={g.min}
            max={g.max}
            zoneBinding={g.zoneBinding}
            config={props.def.gauge}
            accent={g.accent}
            dimmed={g.dimmed}
            compact
            valuePx={rowPx}
          />
        ))}
      </div>
    );
  }
  return (
    <div ref={ref}>
      <LinearGauge
        value={numVal}
        text={boundText}
        unit={unit}
        min={min}
        max={max}
        zoneBinding={pb}
        config={props.def.gauge}
        accent={props.accentHex}
        valueClass={props.scheme.valueText}
        secondary={secondaryView(props.bindings, props.readings)}
        dimmed={props.staleAll}
        valuePx={valuePx}
      />
    </div>
  );
};

export const ValueListPanel: React.FC<PanelProps> = ({ bindings, readings, system }) => {
  const inPane = useInPane();
  const { ref, rowPx, width } = useRowScale(inPane, bindings.length);
  // A row's width in em: its label (up to 10 characters; a longer one truncates), its value at the widest it can be
  // (reservedChars, or the widest seen), the unit at 0.8 em, and the gap. The text never outgrows it, so a large
  // value doesn't push its label out (a narrow pane) or overflow when it gains a digit.
  const labelChars = Math.min(10, Math.max(0, ...bindings.map((b) => seriesLabel(b).length)));
  const valueChars = useWidestChars(
    readings.map((r) => r?.text ?? '--').reduce((a, t) => (t.length > a.length ? t : a), ''),
    Math.max(0, ...bindings.map((b) => reservedChars(displayBinding(b, system))))
  );
  const unitChars = Math.max(0, ...readings.map((r) => (r?.unit ?? '').length));
  const rowEms = (labelChars + valueChars + 1 + unitChars * 0.8) * MONO_EM + 1;
  const byWidth = width ? (width * 0.95) / rowEms : Infinity;
  // By height: a row is one line of text (and its gap), up to about half the row's height. In a Flow card, a little
  // larger as the card widens (to 18 px), so a list beside large values isn't fine print.
  const byHeight = rowPx ? Math.min(28, rowPx * 0.45) : width ? Math.min(18, width / 24) : null;
  const textPx = byHeight === null ? null : Math.round(Math.max(12, Math.min(byHeight, byWidth)));
  return (
    <div
      ref={ref}
      className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 font-mono ${textPx ? '' : 'text-xs'}`}
      style={textPx ? { fontSize: textPx } : undefined}
    >
      {bindings.map((b, i) => {
        const r = readings[i];
        const level = evaluateAlert(r?.base ?? null, b);
        return (
          <React.Fragment key={`${b.messageName}.${b.fieldName}.${i}`}>
            {/* data-rebind-value: a right-click on the row changes this value (tileRebind). */}
            <span
              data-rebind-value={i}
              className={`truncate text-zinc-400 ${r?.stale ? 'opacity-40' : ''}`}
              title={`${b.messageName}.${b.fieldName}`}
            >
              {seriesLabel(b)}
            </span>
            <span
              data-rebind-value={i}
              className={`text-right font-bold ${r?.stale ? 'opacity-40' : ''} ${
                level === 'crit' ? 'text-red-400' : level === 'warn' ? 'text-amber-300' : 'text-zinc-100'
              }`}
            >
              {r?.text ?? '--'}{' '}
              <span className={`${textPx ? 'text-[0.8em]' : 'text-[11px]'} font-normal text-zinc-500`}>{r?.unit}</span>
            </span>
          </React.Fragment>
        );
      })}
      {bindings.length === 0 && <span className="col-span-2 text-zinc-500">No values configured.</span>}
    </div>
  );
};

/**
 * In a Cockpit pane, a list's text and bars grow with the height each row has (a tall pane, a few rows), up to a
 * size that still reads as a list; null elsewhere (the usual sizes).
 */
function useRowScale(inPane: boolean, rows: number) {
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const width = room?.w ?? null;
  if (!inPane || !room || rows === 0) return { ref, rowPx: null, width };
  return { ref, rowPx: room.h / rows, width };
}

export const MultiBarPanel: React.FC<PanelProps> = ({ def, scheme }) => {
  const inPane = useInPane();
  const group = multiBarGroup(def);
  // The bars are built fresh from the store each time; handing back the previous list while it draws the same
  // keeps this panel from re-rendering on every telemetry packet (attitude alone arrives many times a second).
  const last = useRef<MultiBarItem[] | null>(null);
  const items = useTelemetryStore((s) => {
    const next = extractMultiBarItems(group, s);
    if (last.current && multiBarItemsEqual(last.current, next)) return last.current;
    last.current = next;
    return next;
  });
  const { ref, rowPx } = useRowScale(inPane, items.length);
  // A row: its label line and its bar, with a gap; about 3.2 times the text size at the usual 11 px.
  const textPx = rowPx ? Math.max(11, Math.min(18, Math.round(rowPx * 0.3))) : null;
  const barPx = rowPx ? Math.max(8, Math.min(16, Math.round(rowPx * 0.2))) : null;
  return (
    // A little tighter in a Cockpit pane (fixed height).
    <div
      ref={ref}
      className={`${inPane ? 'space-y-1' : 'space-y-1.5'} py-0.5`}
      style={textPx ? { fontSize: textPx } : undefined}
    >
      {items.map((item) => {
        const isUnused = item.displayValue === '--';
        const barPct =
          isUnused || (item.value === 0 && item.min >= 0)
            ? 0
            : item.max > item.min
              ? Math.max(0, Math.min(100, ((item.value - item.min) / (item.max - item.min)) * 100))
              : 0;
        const isCrit = !isUnused && item.critAbove !== undefined && item.value >= item.critAbove;
        const isWarn = !isUnused && !isCrit && item.warnAbove !== undefined && item.value >= item.warnAbove;
        const barColor = isCrit ? 'bg-red-500' : isWarn ? 'bg-amber-500' : scheme.bg;
        return (
          <div key={item.label} className="space-y-0.5">
            <div className={`flex items-center justify-between font-mono ${textPx ? '' : 'text-[11px]'}`}>
              <span className="font-semibold text-zinc-400">{item.label}</span>
              <span
                className={isCrit ? 'font-bold text-red-400' : isWarn ? 'font-bold text-amber-300' : 'text-zinc-200'}
              >
                {item.displayValue ?? `${item.value} ${item.unit}`.trim()}
              </span>
            </div>
            <div
              className={`relative ${barPx ? '' : 'h-2'} w-full overflow-hidden rounded border border-zinc-800/80 bg-zinc-900`}
              style={barPx ? { height: barPx } : undefined}
            >
              {item.min < 0 && (
                <div className="absolute bottom-0 left-1/2 top-0 z-10 w-0.5 -translate-x-1/2 bg-zinc-600/80" />
              )}
              <div className={`h-full ${barColor} transition-all duration-150`} style={{ width: `${barPct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const CompassPanel: React.FC<PanelProps> = (props) => {
  const chrome = useChromeColors();
  const { def, staleAll, scheme, accentHex } = props;
  const { numVal, boundText, unit, pb } = primaryView(props);
  const secondary = secondaryView(props.bindings, props.readings);
  // The dial sizes to the room: in a Cockpit pane, beside the readout when the panel is wide, above it when tall;
  // in a Flow card, by width (its height follows). The readout grows with the dial, within the card's shared size.
  const inPane = useInPane();
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const chars = useWidestChars(boundText, reservedChars(pb));
  // The readout's small lines (the second value, the field's name, a description).
  const extraLines = (secondary ? 1 : 0) + 1 + (def.description ? 1 : 0);
  let dial = 96;
  let stacked = false;
  if (room) {
    if (inPane) {
      stacked = room.w < room.h * 1.25;
      // Stacked: what's left of the height after the readout (its value about 0.5 of the dial tall, its small lines
      // about 18 px each, and the gap), with a margin, so the panel never asks for more than it has. Beside: the
      // readout takes about half the width.
      dial = stacked
        ? Math.min(room.w * 0.9, ((room.h - 20 - extraLines * 18) / 1.5) * 0.92)
        : Math.min(room.h * 0.9 - 8, room.w * 0.5);
    } else {
      stacked = room.w < 240;
      dial = stacked ? Math.min(room.w * 0.8, 200) : Math.min(room.w * 0.42, 200);
    }
    dial = Math.round(Math.max(72, dial));
  }
  const valuePx = useSharedFont(
    room
      ? Math.round(
          Math.max(
            20,
            Math.min(inPane ? 64 : 48, dial * 0.4, (room.w * (stacked ? 0.9 : 0.45)) / ((chars + 1.5) * MONO_EM))
          )
        )
      : null
  );
  const smallPx = valuePx ? Math.max(10, Math.min(14, Math.round(valuePx * 0.36))) : null;
  return (
    <div
      ref={ref}
      className={`flex items-center gap-3 py-1 transition-opacity ${stacked ? 'flex-col justify-center' : 'justify-around'} ${
        staleAll ? 'opacity-40' : ''
      }`}
    >
      <div className="relative shrink-0" style={{ width: dial, height: dial }}>
        <svg viewBox="0 0 100 100" className="h-full w-full">
          <circle cx="50" cy="50" r="44" stroke={chrome.track} fill={chrome.panel} strokeWidth="2" />
          {Array.from({ length: 36 }, (_, i) => {
            const a = (i * 10 * Math.PI) / 180;
            const r1 = i % 9 === 0 ? 36 : i % 3 === 0 ? 39 : 41;
            return (
              <line
                key={i}
                x1={50 + r1 * Math.sin(a)}
                y1={50 - r1 * Math.cos(a)}
                x2={50 + 43 * Math.sin(a)}
                y2={50 - 43 * Math.cos(a)}
                stroke={i % 9 === 0 ? chrome.tick : chrome.tickMinor}
                strokeWidth={i % 9 === 0 ? 1.4 : 0.7}
              />
            );
          })}
          <text x="50" y="22" textAnchor="middle" className="fill-sky-400 font-mono text-[9px] font-bold">
            N
          </text>
          <text x="80" y="53" textAnchor="middle" fill={chrome.label} className="font-mono text-[8px]">
            E
          </text>
          <text x="50" y="84" textAnchor="middle" fill={chrome.label} className="font-mono text-[8px]">
            S
          </text>
          <text x="20" y="53" textAnchor="middle" fill={chrome.label} className="font-mono text-[8px]">
            W
          </text>
          {secondary?.value !== null && secondary?.value !== undefined && (
            <g transform={`rotate(${secondary.value} 50 50)`}>
              <polygon points="50,6 46,14 54,14" fill="#d946ef" />
            </g>
          )}
          <g transform={`rotate(${numVal ?? 0} 50 50)`}>
            <polygon points="50,18 45,54 50,48 55,54" style={{ fill: accentHex }} />
            <polygon points="50,82 46,54 50,48 54,54" fill={chrome.tickMinor} />
          </g>
          <circle cx="50" cy="50" r="3.5" fill={chrome.pivot} />
        </svg>
      </div>
      <div
        className={`min-w-0 font-mono ${stacked ? 'text-center' : 'text-right'}`}
        style={smallPx ? { fontSize: smallPx } : undefined}
      >
        <div
          className={`${valuePx ? '' : 'text-2xl'} font-bold leading-tight ${scheme.valueText}`}
          style={valuePx ? { fontSize: valuePx } : undefined}
        >
          {boundText}
          <span className="ml-0.5 text-[0.45em] font-normal text-zinc-400">{unit || '°'}</span>
        </div>
        {secondary && (
          <div className={`mt-0.5 truncate ${smallPx ? '' : 'text-[10px]'}`} style={{ color: '#d946ef' }}>
            ▲ {secondary.label} {secondary.text}
          </div>
        )}
        <div className={`mt-0.5 uppercase tracking-wider text-zinc-500 ${smallPx ? '' : 'text-[11px]'}`}>
          {def.binding?.messageName || 'VECTOR'} · {def.binding?.fieldName || 'deg'}
        </div>
        {def.description && (
          <div className={`mt-1 text-zinc-400 ${smallPx ? 'text-[0.9em]' : 'text-[10px]'}`}>{def.description}</div>
        )}
      </div>
    </div>
  );
};

export const ChartPanel: React.FC<PanelProps> = (props) => {
  const { def, bindings, readings, system, staleAll } = props;
  const { min, max } = primaryView(props);

  // One shared sampler ring per bound series.
  const series = useMemo<ChartSeries[]>(
    () =>
      bindings.map((b, i) => {
        const { key, ring } = valueSampler.seriesFor(b, def.staleAfterSec);
        return {
          key,
          ring,
          label: seriesLabel(b),
          color:
            b.color ||
            (i === 0 ? ACCENT_HEX[(def.colorScheme ?? 'default') as ColorScheme] : SERIES_HEX[i % SERIES_HEX.length]),
          unit: readings[i]?.unit ?? b.unit ?? '',
          decimals: b.decimals ?? 1,
          toDisplay: (base: number) => toDisplayUnits(base, b, system),
        };
      }),
    // readings[i].unit only changes with the unit system, which is a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bindings, system, def.colorScheme, def.staleAfterSec]
  );

  useEffect(() => {
    // Sample while mounted; the history itself is kept for when the widget comes back.
    const handles = bindings.map((b) => valueSampler.acquire(b, def.staleAfterSec));
    return () => handles.forEach((h) => h.release());
  }, [bindings, def.staleAfterSec]);

  return (
    <div className="flex min-h-[170px] flex-1 flex-col">
      <TimeSeriesChart
        series={series}
        config={{ yScale: 'auto', ...def.chart }}
        fixedMin={min}
        fixedMax={max}
        dimmed={staleAll}
        // A label the user set is always shown; an unlabeled single series is named by the card title instead.
        legendLabels={bindings.some((b) => Boolean(b.label?.trim()))}
      />
    </div>
  );
};

export const LedPanel: React.FC<PanelProps> = (props) => {
  const { primary, boundText, unit } = primaryView(props);
  const inPane = useInPane();
  const threshold = props.def.stateThreshold ?? 0;
  const labels = props.def.stateLabels;
  const known = primary?.base !== null && primary?.base !== undefined && !primary.stale;
  const on = known && primary!.base! > threshold;
  // Off is an alert for a health flag (offAlert): red or amber, like a value past its threshold.
  const alert = known && !on ? props.def.offAlert : undefined;
  const ledClass = on
    ? `${props.scheme.ledActive} animate-pulse`
    : alert === 'crit'
      ? 'border-red-400 bg-red-500 shadow-red-500/50 animate-pulse'
      : alert === 'warn'
        ? 'border-amber-400 bg-amber-500 shadow-amber-500/50'
        : 'border-zinc-700 bg-zinc-800';
  const text = primary?.stale
    ? 'NO DATA'
    : !known
      ? '--'
      : on
        ? (labels?.on ?? 'ACTIVE / HIGH')
        : (labels?.off ?? 'INACTIVE / LOW');
  // The words fit the panel's room as a stat card's value does, and are never larger than the card's values (they
  // follow the shared size without setting it: a long phrase mustn't shrink the numbers). The light stays a light:
  // it grows a little with the words, to a cap.
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const chars = useWidestChars(text);
  const ems = chars * MONO_EM + 1.2;
  const fontPx = useSharedFont(
    !room
      ? null
      : inPane
        ? fitFontPx(room, ems, { heightShare: labels ? 0.4 : 0.3, min: 14, max: 64 })
        : fitFontPx({ w: room.w, h: Infinity }, ems, { min: 14, max: 48 }),
    false
  );
  const dotPx = fontPx ? Math.max(14, Math.min(inPane ? 28 : 22, Math.round(fontPx * 0.75))) : null;
  return (
    <div
      ref={ref}
      className={`flex items-center py-1 ${inPane ? 'justify-center' : 'gap-3'}`}
      style={fontPx ? { gap: Math.round(fontPx * 0.5) } : undefined}
    >
      <div
        className={`shrink-0 rounded-full border shadow-lg ${dotPx ? '' : inPane ? 'h-7 w-7' : 'h-5 w-5'} ${ledClass}`}
        style={dotPx ? { width: dotPx, height: dotPx } : undefined}
      />
      <div className="min-w-0">
        <span
          className={`block truncate font-mono font-bold ${fontPx ? '' : inPane ? 'text-xl' : 'text-sm'} ${
            alert === 'crit' ? 'text-red-400' : alert === 'warn' ? 'text-amber-300' : 'text-zinc-200'
          }`}
          style={fontPx ? { fontSize: fontPx, lineHeight: 1.15 } : undefined}
        >
          {text}
        </span>
        {/* The raw value, unless the light has its own words. */}
        {!labels && (
          <span
            className="block font-mono text-[11px] text-zinc-500"
            style={fontPx ? { fontSize: Math.max(11, Math.min(15, Math.round(fontPx * 0.4))) } : undefined}
          >
            Value: {boundText} {unit} · on above {threshold}
          </span>
        )}
      </div>
    </div>
  );
};

/**
 * Signal bars (a link's quality, a radio's RSSI): five rising bars, lit by the value's place on its min..max scale
 * (0 to 100 unless set), beside the value. Past a threshold the lit bars turn amber or red (a signal usually alerts
 * when low: thresholdInvert). Sized like a stat card: its room in a Cockpit pane, its width in a Flow card, at the
 * card's shared value size.
 */
export const SignalBarsPanel: React.FC<PanelProps> = (props) => {
  const chrome = useChromeColors();
  const { primary, numVal, boundText, unit, min, max, pb } = primaryView(props);
  const inPane = useInPane();
  const { ref, room } = usePanelRoom<HTMLDivElement>();
  const chars = useWidestChars(boundText, reservedChars(pb));
  // The value and its unit, then the bars: about 2.1 em of bars and a 0.5 em gap.
  const ems = (chars + 1) * MONO_EM + unit.length * 0.4 * MONO_EM + 2.6;
  const fontPx = useSharedFont(
    !room
      ? null
      : inPane
        ? fitFontPx(room, ems, { heightShare: 0.55, min: 20 })
        : fitFontPx({ w: room.w, h: Infinity }, ems, { min: 20, max: 48 })
  );
  const level = evaluateAlert(primary?.base ?? null, props.def.binding);
  const lit = signalLevel(numVal, min, max);
  const color = level === 'crit' ? ACCENT_HEX.red : level === 'warn' ? ACCENT_HEX.amber : props.accentHex;
  return (
    <div
      ref={ref}
      className={`flex items-end justify-center gap-[0.5em] py-1 font-mono transition-opacity ${fontPx ? '' : 'text-3xl'} ${
        props.staleAll ? 'opacity-40' : ''
      }`}
      style={fontPx ? { fontSize: fontPx } : undefined}
    >
      <div
        className="flex h-[1em] shrink-0 items-end gap-[0.12em]"
        role="img"
        aria-label={`${lit} of ${SIGNAL_BARS} bars`}
      >
        {Array.from({ length: SIGNAL_BARS }, (_, i) => (
          <div
            key={i}
            className="w-[0.32em] rounded-sm transition-colors"
            style={{ height: `${((i + 1) / SIGNAL_BARS) * 100}%`, background: i < lit ? color : chrome.track }}
          />
        ))}
      </div>
      <div className={`whitespace-nowrap font-bold leading-none ${props.scheme.valueText}`}>
        {boundText}
        <span className="ml-[0.4em] text-[0.4em] font-normal text-zinc-400">{unit}</span>
      </div>
    </div>
  );
};
