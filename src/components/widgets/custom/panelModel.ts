// What a custom widget panel shows and needs, as pure functions of its definition and readings.
//
// A panel is the drawn part of a widget: one display type with its bindings and control settings. A card is made of
// panels plus a header, border and badges. The card reads every panel's bindings on one clock (useBindingReadings)
// and hands each panel its share, so the functions here are what both levels agree on.

import { baseMessageName } from '../../../lib/messageCache';
import { MAX_PANELS } from '../../../lib/widgetValidation';
import {
  evaluateAlert,
  getAllBindings,
  scaleRcInput,
  scaleServoOutput,
  toDisplayUnits,
  type AlertState,
  type BindingReading,
  type UnitSystem,
} from '../../../lib/widgetValues';
import { MAVLINK_MSG_ID } from '../../../mavlink/messages';
import { sortedValueOptions } from '../../../mavlink/paramBits';
import type { ParamMeta } from '../../../mavlink/paramMetadata';
import type { CommandAckInfo } from '../../../store/telemetryStore';
import type {
  CustomWidgetDefinition,
  MultiBarGroupType,
  WidgetDataBinding,
  WidgetDisplayType,
  WidgetParamControl,
} from '../../../types/widget';
import type { ColorScheme } from './palette';

export const TELEMETRY_TYPES: ReadonlySet<WidgetDisplayType> = new Set<WidgetDisplayType>([
  'stat-card',
  'gauge-radial',
  'gauge-linear',
  'indicator-led',
  'text-display',
  'compass-rose',
  'sparkline',
  'value-list',
  'signal-bars',
]);

/** Display types that use bindings after the first. */
export const MULTI_VALUE_TYPES: ReadonlySet<WidgetDisplayType> = new Set<WidgetDisplayType>([
  'sparkline',
  'value-list',
  'gauge-radial',
  'gauge-linear',
  'compass-rose',
]);

/**
 * The panels a card draws, each as a stand-alone definition: a composite card's panels with the card's name, color
 * scheme and stale timeout filled in where a panel sets none, or the card itself for every other type.
 */
export function cardPanels(def: CustomWidgetDefinition): CustomWidgetDefinition[] {
  if (def.displayType !== 'composite') return [def];
  return (def.panels ?? []).slice(0, MAX_PANELS).map((p, i) => {
    const { title, span: _span, ...settings } = p;
    return {
      ...settings,
      id: `${def.id}#${i}`,
      name: title?.trim() || def.name,
      category: def.category,
      colorScheme: p.colorScheme ?? def.colorScheme,
      staleAfterSec: p.staleAfterSec ?? def.staleAfterSec,
    };
  });
}

/** A composite panel's width in twelfths of the card (default: a full row). */
export function panelSpan(def: CustomWidgetDefinition, index: number): number {
  const span = def.displayType === 'composite' ? def.panels?.[index]?.span : undefined;
  return span !== undefined && Number.isFinite(span) ? Math.max(1, Math.min(12, Math.round(span))) : 12;
}

/** The values a panel displays, in order (the first is the primary value). */
export function panelBindings(def: CustomWidgetDefinition): WidgetDataBinding[] {
  if (!TELEMETRY_TYPES.has(def.displayType)) return [];
  const all = getAllBindings(def);
  return MULTI_VALUE_TYPES.has(def.displayType) ? all : all.slice(0, 1);
}

const DO_SET_RELAY = 181;

/** The relay instance (0-15, as in DO_SET_RELAY param1) a toggle switches, if it switches a relay. */
export function relayInstance(def: CustomWidgetDefinition): number | undefined {
  if (def.displayType !== 'toggle-switch' || def.action?.commandId !== DO_SET_RELAY) return undefined;
  const n = def.action.params?.[0];
  return Number.isInteger(n) && n >= 0 && n <= 15 ? n : undefined;
}

/**
 * The field a toggle switch reads its real state from, if it has one: its `feedback`, or for a relay toggle without
 * one, that relay's bit of RELAY_STATUS.on.
 */
export function feedbackBinding(def: CustomWidgetDefinition): WidgetDataBinding | undefined {
  if (def.displayType !== 'toggle-switch') return undefined;
  if (def.feedback?.messageName) return def.feedback;
  const relay = relayInstance(def);
  if (relay === undefined) return undefined;
  return { messageName: 'RELAY_STATUS', fieldName: 'on', bit: relay, decimals: 0, label: `RELAY${relay + 1}` };
}

/** True when a toggle follows RELAY_STATUS on its own (a relay toggle with no explicit feedback). */
export function followsRelayStatus(def: CustomWidgetDefinition): boolean {
  return !def.feedback?.messageName && relayInstance(def) !== undefined;
}

/** A toggle's feedback is "on" above this: the configured threshold, or 0 for a relay bit. */
export function feedbackThreshold(def: CustomWidgetDefinition): number {
  return followsRelayStatus(def) ? 0 : (def.stateThreshold ?? 0);
}

export function isMultiGauge(def: CustomWidgetDefinition): boolean {
  return (def.displayType === 'gauge-radial' || def.displayType === 'gauge-linear') && def.gauge?.layout === 'multiple';
}

export function seriesLabel(binding: WidgetDataBinding): string {
  return binding.label?.trim() || binding.fieldName;
}

/** Binding with min/max/thresholds converted from base units to display units. */
export function displayBinding(
  binding: WidgetDataBinding | undefined,
  system: UnitSystem
): WidgetDataBinding | undefined {
  if (!binding) return undefined;
  const conv = (v: number | undefined) => (v === undefined ? undefined : toDisplayUnits(v, binding, system));
  return {
    ...binding,
    min: conv(binding.min),
    max: conv(binding.max),
    warnThreshold: conv(binding.warnThreshold),
    critThreshold: conv(binding.critThreshold),
  };
}

/** Bars a signal-bars panel draws. */
export const SIGNAL_BARS = 5;

/**
 * How many of a signal-bars panel's bars are lit for `value` on its min..max scale: none at or below min (or with no
 * value), all at or above max, and one more for each fifth of the range begun.
 */
export function signalLevel(value: number | null, min: number, max: number, bars = SIGNAL_BARS): number {
  if (value === null || !Number.isFinite(value) || !(max > min) || value <= min) return 0;
  return Math.max(0, Math.min(bars, Math.ceil(((value - min) / (max - min)) * bars)));
}

export function worstAlert(levels: AlertState[]): AlertState {
  return levels.includes('crit') ? 'crit' : levels.includes('warn') ? 'warn' : 'normal';
}

/** Alert level of each value of a multiple-gauge panel. */
export function gaugeLevels(bindings: WidgetDataBinding[], readings: BindingReading[]): AlertState[] {
  return bindings.map((b, i) => evaluateAlert(readings[i]?.base ?? null, b));
}

/**
 * A panel's alert: the worst value of a multiple-gauge panel or a value list (each row colors itself), otherwise its
 * primary value against its thresholds.
 */
export function panelAlert(
  def: CustomWidgetDefinition,
  bindings: WidgetDataBinding[],
  readings: BindingReading[]
): AlertState {
  if (isMultiGauge(def) || def.displayType === 'value-list') return worstAlert(gaugeLevels(bindings, readings));
  // An LED that alerts when off (a health flag): only on a received, fresh value ("--" or stale never alerts).
  if (def.displayType === 'indicator-led' && def.offAlert) {
    const r = readings[0];
    if (r && r.base !== null && !r.stale && !(r.base > (def.stateThreshold ?? 0))) return def.offAlert;
    return evaluateAlert(r?.base ?? null, def.binding);
  }
  return evaluateAlert(readings[0]?.base ?? null, def.binding);
}

export interface StaleSummary {
  /** Readings whose message has stopped arriving. */
  count: number;
  /** Every displayed reading is stale (the panel dims). */
  all: boolean;
  /** Messages that have stopped. */
  messages: string[];
  /** Oldest stale reading, in seconds. */
  ageSec: number;
}

export function staleSummary(bindings: WidgetDataBinding[], readings: BindingReading[]): StaleSummary {
  const stale = readings.filter((r) => r.stale);
  return {
    count: stale.length,
    all: readings.length > 0 && stale.length === readings.length,
    messages: [...new Set(bindings.filter((_, i) => readings[i]?.stale).map((b) => b.messageName))],
    ageSec: stale.length ? Math.round(Math.max(...stale.map((r) => r.ageMs ?? 0)) / 1000) : 0,
  };
}

/** The color scheme a panel draws in: red or amber while alerting, otherwise its own. */
export function effectiveScheme(alert: AlertState, scheme: ColorScheme | undefined): ColorScheme {
  return alert === 'crit' ? 'red' : alert === 'warn' ? 'amber' : scheme || 'default';
}

// ---------------------------------------------------------------------------------------------------------------
// Multi-bar groups
// ---------------------------------------------------------------------------------------------------------------

export interface MultiBarItem {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  displayValue?: string;
  warnAbove?: number;
  critAbove?: number;
}

/** Whether two bar lists would draw the same (so a panel can skip re-rendering). */
export function multiBarItemsEqual(a: MultiBarItem[], b: MultiBarItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.label !== y.label ||
      x.value !== y.value ||
      x.min !== y.min ||
      x.max !== y.max ||
      x.unit !== y.unit ||
      x.displayValue !== y.displayValue ||
      x.warnAbove !== y.warnAbove ||
      x.critAbove !== y.critAbove
    ) {
      return false;
    }
  }
  return true;
}

export function extractMultiBarItems(group: MultiBarGroupType, state: any): MultiBarItem[] {
  switch (group) {
    case 'rc-8': {
      const ch = state.rc?.channels ?? [];
      const chancount = state.rc?.chancount ?? 8;
      const count = Math.max(0, Math.min(8, chancount));
      return Array.from({ length: count }, (_, i) => {
        const val = ch[i];
        const isUnused = val === 65535 || val === undefined;
        return {
          label: `CH${i + 1}`,
          value: isUnused ? 0 : val,
          min: 1000,
          max: 2000,
          unit: 'µs',
          displayValue: isUnused ? '--' : `${val} µs`,
        };
      });
    }
    case 'rc-8-scaled': {
      const ch = state.rc?.channels ?? [];
      const chancount = state.rc?.chancount ?? 8;
      const count = Math.max(0, Math.min(8, chancount));
      return Array.from({ length: count }, (_, i) => {
        const val = ch[i];
        const isUnused = val === 65535 || val === undefined || val === 0;
        const chNum = i + 1;
        const scaled = isUnused ? 0 : scaleRcInput(val, chNum, state.parameters);
        return {
          label: `CH${chNum}`,
          value: Number(scaled.toFixed(2)),
          min: -1,
          max: 1,
          unit: '',
          displayValue: isUnused ? '--' : scaled.toFixed(2),
        };
      });
    }
    case 'servo-8': {
      const sv = state.servo?.servos ?? [];
      return Array.from({ length: 8 }, (_, i) => {
        const val = sv[i];
        const isUnused = val === 0 || val === 65535 || val === undefined;
        return {
          label: `S${i + 1}`,
          value: isUnused ? 0 : val,
          min: 1000,
          max: 2000,
          unit: 'µs',
          displayValue: isUnused ? '--' : `${val} µs`,
        };
      });
    }
    case 'servo-8-scaled': {
      const sv = state.servo?.servos ?? [];
      return Array.from({ length: 8 }, (_, i) => {
        const val = sv[i];
        const isUnused = val === 0 || val === 65535 || val === undefined;
        const svNum = i + 1;
        const scaled = isUnused ? 0 : scaleServoOutput(val, svNum, state.parameters);
        return {
          label: `S${svNum}`,
          value: Number(scaled.toFixed(2)),
          min: -1,
          max: 1,
          unit: '',
          displayValue: isUnused ? '--' : scaled.toFixed(2),
        };
      });
    }
    case 'esc-rpm': {
      const rpm = state.esc?.rpm ?? [0, 0, 0, 0];
      return Array.from({ length: escCount(state) }, (_, i) => ({
        label: `ESC${i + 1}`,
        value: rpm[i] ?? 0,
        min: 0,
        max: 12000,
        unit: 'RPM',
      }));
    }
    case 'esc-temp': {
      const temp = state.esc?.temperature ?? [0, 0, 0, 0];
      return Array.from({ length: escCount(state) }, (_, i) => ({
        label: `ESC${i + 1}`,
        value: temp[i] ?? 0,
        min: 0,
        max: 110,
        unit: '°C',
        warnAbove: 70,
        critAbove: 90,
      }));
    }
    case 'esc-current': {
      const curr = state.esc?.current ?? [0, 0, 0, 0];
      return Array.from({ length: escCount(state) }, (_, i) => ({
        label: `ESC${i + 1}`,
        value: Number((curr[i] ?? 0).toFixed(1)),
        min: 0,
        max: 60,
        unit: 'A',
        warnAbove: 40,
        critAbove: 50,
      }));
    }
    case 'vibration-xyz': {
      const v = state.vibration ?? { vibrationX: 0, vibrationY: 0, vibrationZ: 0 };
      return [
        {
          label: 'Vibe X',
          value: Number((v.vibrationX ?? 0).toFixed(1)),
          min: 0,
          max: 60,
          unit: 'm/s²',
          warnAbove: 30,
          critAbove: 60,
        },
        {
          label: 'Vibe Y',
          value: Number((v.vibrationY ?? 0).toFixed(1)),
          min: 0,
          max: 60,
          unit: 'm/s²',
          warnAbove: 30,
          critAbove: 60,
        },
        {
          label: 'Vibe Z',
          value: Number((v.vibrationZ ?? 0).toFixed(1)),
          min: 0,
          max: 60,
          unit: 'm/s²',
          warnAbove: 30,
          critAbove: 60,
        },
      ];
    }
    case 'ekf-variances': {
      const e = state.ekf ?? {};
      return [
        {
          label: 'Vel',
          value: Number((e.velocityVariance ?? 0).toFixed(2)),
          min: 0,
          max: 1.0,
          unit: '',
          warnAbove: 0.5,
          critAbove: 0.8,
        },
        {
          label: 'Pos H',
          value: Number((e.posHorizVariance ?? 0).toFixed(2)),
          min: 0,
          max: 1.0,
          unit: '',
          warnAbove: 0.5,
          critAbove: 0.8,
        },
        {
          label: 'Pos V',
          value: Number((e.posVertVariance ?? 0).toFixed(2)),
          min: 0,
          max: 1.0,
          unit: '',
          warnAbove: 0.5,
          critAbove: 0.8,
        },
        {
          label: 'Mag',
          value: Number((e.compassVariance ?? 0).toFixed(2)),
          min: 0,
          max: 1.0,
          unit: '',
          warnAbove: 0.5,
          critAbove: 0.8,
        },
      ];
    }
    case 'battery-cells': {
      const cells: number[] = state.battery?.cellVoltages ?? [];
      if (cells.length === 0) {
        return [
          { label: 'Pack V', value: Number((state.battery?.voltage ?? 0).toFixed(2)), min: 10, max: 25.2, unit: 'V' },
        ];
      }
      return cells.map((cv, i) => ({
        label: `C${i + 1}`,
        value: Number(cv.toFixed(2)),
        min: 3.0,
        max: 4.25,
        unit: 'V',
      }));
    }
    default:
      return [];
  }
}

/** ESCs to show: as many as report (4, 8 or 12). */
const escCount = (state: { esc?: { count?: number } }) => Math.min(12, Math.max(4, state.esc?.count ?? 4));

const ESC_BLOCKS = [
  MAVLINK_MSG_ID.ESC_TELEMETRY_1_TO_4,
  MAVLINK_MSG_ID.ESC_TELEMETRY_5_TO_8,
  MAVLINK_MSG_ID.ESC_TELEMETRY_9_TO_12,
];

/** The messages each multi-bar group needs (ESC groups: every block; the vehicle sends only those it has). */
const MULTI_BAR_MSG_ID: Record<MultiBarGroupType, number | number[]> = {
  'rc-8': MAVLINK_MSG_ID.RC_CHANNELS,
  'rc-8-scaled': MAVLINK_MSG_ID.RC_CHANNELS,
  'servo-8': MAVLINK_MSG_ID.SERVO_OUTPUT_RAW,
  'servo-8-scaled': MAVLINK_MSG_ID.SERVO_OUTPUT_RAW,
  'esc-rpm': ESC_BLOCKS,
  'esc-temp': ESC_BLOCKS,
  'esc-current': ESC_BLOCKS,
  'vibration-xyz': MAVLINK_MSG_ID.VIBRATION,
  'ekf-variances': MAVLINK_MSG_ID.EKF_STATUS_REPORT,
  'battery-cells': MAVLINK_MSG_ID.BATTERY_STATUS,
};

export function multiBarGroup(def: CustomWidgetDefinition): MultiBarGroupType {
  return def.multiBarConfig?.group ?? 'rc-8';
}

/** MAVLink message IDs a card needs the vehicle to stream (every panel's, for a composite card). */
export function requiredMessageIds(def: CustomWidgetDefinition): number[] {
  if (def.displayType === 'composite') return [...new Set(cardPanels(def).flatMap(requiredMessageIds))];
  if (def.displayType === 'multi-bar') {
    const id = MULTI_BAR_MSG_ID[multiBarGroup(def)];
    return id === undefined ? [] : Array.isArray(id) ? [...id] : [id];
  }
  const fb = feedbackBinding(def);
  const ids = new Set<number>();
  for (const b of [...panelBindings(def), ...(fb ? [fb] : [])]) {
    const name = baseMessageName(b.messageName);
    // PID_TUNING_ROLL, PID_TUNING_STEER, …: one axis of PID_TUNING. BATTERY_STATUS_2, _3 …: another battery's.
    const id = name.startsWith('PID_TUNING_')
      ? MAVLINK_MSG_ID.PID_TUNING
      : /^BATTERY_STATUS_\d+$/.test(name)
        ? MAVLINK_MSG_ID.BATTERY_STATUS
        : (MAVLINK_MSG_ID as Record<string, number>)[name];
    if (id !== undefined) ids.add(id);
  }
  return [...ids];
}

// ---------------------------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------------------------

export type AckView = { status: 'pending' | 'accepted' | 'progress' | 'rejected'; text: string; time: number };

export function describeAck(info: CommandAckInfo): AckView {
  if (info.result === 0) return { status: 'accepted', text: 'Accepted', time: info.time };
  if (info.result === 5) return { status: 'progress', text: 'In progress', time: info.time };
  if (info.result === -1) return { status: 'rejected', text: 'No response (timeout)', time: info.time };
  if (info.result === -2) return { status: 'rejected', text: 'Not sent (link down)', time: info.time };
  const text = info.resultText.replace(/_/g, ' ').toLowerCase();
  return { status: 'rejected', text: text.charAt(0).toUpperCase() + text.slice(1), time: info.time };
}

type Params7 = [number, number, number, number, number, number, number];

/** MAV_FRAMEs whose x/y are latitude/longitude (GLOBAL, GLOBAL_RELATIVE_ALT, their _INT and terrain variants). */
export const GLOBAL_FRAMES = new Set([0, 3, 5, 6, 10, 11]);

/** COMMAND_INT x/y/z from params 5–7: degrees ×1e7 in a global frame, whole numbers otherwise; z as is. */
export function commandIntParams(params: readonly number[], frame: number): Params7 {
  const global = GLOBAL_FRAMES.has(frame);
  const xy = (v: number) => (global ? Math.round(v * 1e7) : Math.round(v));
  return [params[0], params[1], params[2], params[3], xy(params[4]), xy(params[5]), params[6]];
}

/**
 * The packet a control sends for `action` with these params (a toggle's or slider's already applied): COMMAND_LONG,
 * COMMAND_INT in the action's frame, or for the special 'system-time' action, SYSTEM_TIME.
 */
export function actionPacket(
  encoder: {
    createCommandLong: (s: number, c: number, cmd: number, p: Params7) => Uint8Array;
    createCommandInt: (s: number, c: number, cmd: number, frame: number, p: Params7) => Uint8Array;
    createSystemTime: (unixUs: number, bootMs: number) => Uint8Array;
  },
  sysId: number,
  compId: number,
  action: { commandId: number; send?: 'long' | 'int'; frame?: number; special?: 'system-time' },
  params: readonly number[],
  nowMs: number = Date.now(),
  bootMs: number = typeof performance !== 'undefined' ? performance.now() : 0
): Uint8Array {
  if (action.special === 'system-time') return encoder.createSystemTime(nowMs * 1000, bootMs);
  if (action.send === 'int') {
    const frame = action.frame ?? 3;
    return encoder.createCommandInt(sysId, compId, action.commandId, frame, commandIntParams(params, frame));
  }
  return encoder.createCommandLong(sysId, compId, action.commandId, [...params] as Params7);
}

/**
 * Parameters a toggle sends: DO_SET_RELAY puts on/off in param2, DO_SET_SERVO puts the ON PWM (param2, default 1900)
 * or OFF PWM (param3, default 1100) in param2, and any other command gets 1/0 in param1.
 */
export function toggleParams(commandId: number, params: readonly number[], on: boolean): Params7 {
  const out = [...params] as Params7;
  if (commandId === 181) {
    out[1] = on ? 1 : 0;
  } else if (commandId === 183) {
    const onPwm = params[1] > 0 ? params[1] : 1900;
    const offPwm = params[2] > 0 ? params[2] : 1100;
    out[1] = on ? onPwm : offPwm;
  } else {
    out[0] = on ? 1 : 0;
  }
  return out;
}

/** Parameters a slider sends: DO_CHANGE_SPEED, DO_SET_RELAY and DO_SET_SERVO take the value in param2, others in param1. */
export function sliderParams(commandId: number, params: readonly number[], value: number): Params7 {
  const out = [...params] as Params7;
  if (commandId === 183 || commandId === 181 || commandId === 178) out[1] = value;
  else out[0] = value;
  return out;
}

/**
 * A param-control's settings with the gaps filled from the parameter's metadata. Settings written in the widget
 * always win; named values become the dropdown only when the widget lists no options of its own.
 */
export function effectiveParamControl(
  control: WidgetParamControl | undefined,
  meta: ParamMeta | null
): WidgetParamControl {
  const c: WidgetParamControl = { ...(control ?? { paramId: '' }) };
  if (!meta) return c;
  if (c.min === undefined && meta.min !== undefined) c.min = meta.min;
  if (c.max === undefined && meta.max !== undefined) c.max = meta.max;
  if (c.step === undefined && meta.increment !== undefined) c.step = meta.increment;
  if (!c.unit && meta.units) c.unit = meta.units;
  if ((!c.options || c.options.length === 0) && meta.values && !meta.bitmask) {
    c.options = sortedValueOptions(meta.values).map(([value, label]) => ({ label, value }));
  }
  return c;
}
