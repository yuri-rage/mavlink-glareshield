import { create, type StateCreator } from 'zustand';

import { mavlinkConnection, REPLAY_READ_ONLY } from '../mavlink/connection';
import {
  extractFirmwareVersion,
  getMavCmdName,
  getVehicleModeName,
  isVehicleAutopilotHeartbeat,
  MAV_CMD,
  MAVLINK_MSG_ID,
} from '../mavlink/messages';
import { decodePacket, MavlinkPacket } from '../mavlink/parser';
import { messageRateManager } from '../mavlink/rateManager';
import { flightNow } from '../mavlink/replayClock';
import { observePacket, onActiveVehicleChange, useVehicleRosterStore } from '../mavlink/vehicleRoster';

export interface VehicleHeartbeat {
  type: number;
  autopilot: number;
  baseMode: number;
  customMode: number;
  modeName: string;
  isArmed: boolean;
  systemStatus: number;
  lastHeartbeatTime: number;
  systemId: number;
  componentId: number;
}

export interface VehicleAttitude {
  roll: number; // rad
  pitch: number; // rad
  yaw: number; // rad
  rollDeg: number;
  pitchDeg: number;
  yawDeg: number;
  rollSpeed: number;
  pitchSpeed: number;
  yawSpeed: number;
}

export interface VehicleIMU {
  xacc: number;
  yacc: number;
  zacc: number;
  nz: number; // Normal load factor in G
}

export interface VehiclePosition {
  timeBootMs: number;
  lat: number;
  lon: number;
  alt: number; // m MSL
  relativeAlt: number; // m AGL
  vx: number;
  vy: number;
  vz: number;
  hdg: number;
}

export interface VehicleGPS {
  fixType: number; // 0=No, 2=2D, 3=3D, 4=DGPS, 5=RTK Float, 6=RTK Fixed
  fixLabel: string;
  satellites: number;
  hdop: number;
  vdop: number;
  groundspeed: number;
  cog: number;
  yaw?: number;
  hasYaw?: boolean;
  lastUpdate?: number;
}

export interface VehicleBattery {
  voltage: number;
  current: number;
  remaining: number; // %
  consumedMah: number;
  cellVoltages: number[];
}

/** One battery monitor as BATTERY_STATUS reports it (ArduPilot: id 0 = BATT_, 1 = BATT2_, ...). */
export interface BatteryPack extends VehicleBattery {
  id: number;
  temperature?: number; // degC
  /** When it last reported (ms). */
  at: number;
}

export interface VehicleVFR {
  airspeed: number;
  groundspeed: number;
  heading: number;
  throttle: number;
  alt: number;
  climb: number;
}

export interface VehicleSysStatus {
  load: number; // %
  dropRateComm: number;
  errorsComm: number;
  sensorsPresent: number;
  sensorsEnabled: number;
  sensorsHealth: number;
}

export interface VehicleRC {
  chancount: number;
  rssi: number;
  channels: number[]; // up to 18 channels (PWM us)
}

export interface VehicleServo {
  port: number;
  ports: Record<number, number[]>;
  servos: number[]; // up to 32 servo outputs (PWM us)
}

export interface VehicleNavController {
  navRoll: number;
  navPitch: number;
  navBearing: number;
  targetBearing: number;
  wpDist: number;
  altError: number;
  aspdError: number;
  xtrackError: number;
}

export interface VehicleWind {
  direction: number; // deg
  speed: number; // m/s
  speedZ: number; // m/s
}

export interface VehicleVibration {
  vibrationX: number;
  vibrationY: number;
  vibrationZ: number;
  clipping0: number;
  clipping1: number;
  clipping2: number;
}

export interface VehicleEKF {
  flags: number;
  velocityVariance: number;
  posHorizVariance: number;
  posVertVariance: number;
  compassVariance: number;
  terrainAltVariance: number;
  airspeedVariance: number;
}

export interface VehicleRangefinder {
  distance: number; // m
  voltage: number; // V
  minDistance: number; // m
  maxDistance: number; // m
  signalQuality: number;
}

export interface VehicleRPM {
  rpm1: number;
  rpm2: number;
}

/** ESC telemetry for up to 12 ESCs (ESC_TELEMETRY_1_TO_4, _5_TO_8, _9_TO_12), indexed by ESC number - 1. */
export interface VehicleESC {
  voltage: number[]; // V
  current: number[]; // A
  totalCurrent: number[]; // mAh
  rpm: number[]; // RPM
  temperature: number[]; // degC
  /** How many ESCs report: 4, 8 or 12 (the highest block seen). */
  count: number;
}

const ESC_SLOTS = 12;
const escZeros = () => new Array<number>(ESC_SLOTS).fill(0);

/** EXTENDED_SYS_STATE: whether the vehicle is on the ground or flying, and a VTOL's flight state. */
export interface VehicleExtendedState {
  /** MAV_LANDED_STATE: 0 unknown, 1 on ground, 2 in air, 3 taking off, 4 landing. */
  landedState: number;
  /** MAV_VTOL_STATE: 0 not a VTOL, 1 / 2 transitioning, 3 hover (MC), 4 forward flight (FW). */
  vtolState: number;
  /** When it last arrived (ms epoch); 0 = the vehicle hasn't sent it (Rover doesn't). */
  lastUpdate: number;
}

export interface VehiclePower {
  vcc: number; // V
  vservo: number; // V
  flags: number;
}

export interface VehiclePressure {
  pressAbs: number; // hPa
  pressDiff: number; // hPa
  temperature: number; // degC
}

export interface StatusMessage {
  id: string;
  time: string;
  timestamp?: number;
  severity: number;
  severityLabel: string;
  text: string;
  count?: number;
}

export interface MissionWaypoint {
  seq: number;
  command: number;
  lat: number;
  lon: number;
  alt: number;
  current: boolean;
  frame?: number;
  param1?: number;
  param2?: number;
  param3?: number;
  param4?: number;
  /** As the vehicle sent it; undefined when the source doesn't carry it (mission.dat). ArduPilot ignores it. */
  autocontinue?: number;
}

export interface FencePoint {
  seq: number;
  command: number;
  lat: number;
  lon: number;
  alt?: number;
  param1?: number;
  vertexCount?: number;
  radius?: number;
  inclusion?: boolean;
}

export type RallySupport = 'unknown' | 'supported' | 'unsupported';

/** MAV_PROTOCOL_CAPABILITY_MISSION_RALLY in AUTOPILOT_VERSION.capabilities. */
export const CAPABILITY_MISSION_RALLY = 32768;

export interface RallyPoint {
  seq: number;
  lat: number;
  lon: number;
  alt: number;
  /** Altitude frame as the vehicle sent it (MAV_FRAME); undefined in older caches, read as relative to home. */
  frame?: number;
}

export interface CommandAckInfo {
  command: number;
  result: number;
  resultText: string;
  reason?: string;
  time: number;
}

export interface CommandFeedbackInfo {
  id: number;
  command: number;
  cmdName: string;
  label: string;
  targetKey?: string;
  status: 'pending' | 'accepted' | 'denied' | 'timeout' | 'failed';
  result?: number;
  resultText?: string;
  reason?: string;
  time: number;
}

export interface HomePositionInfo {
  lat: number;
  lon: number;
  alt: number;
  distanceM: number | null;
  bearingDeg: number | null;
  source: 'home_msg' | 'wp0' | 'arm_pos' | 'none';
}

export interface BaseStationPosition {
  lat: number;
  lon: number;
  alt?: number;
}

interface TelemetryState {
  heartbeat: VehicleHeartbeat;
  attitude: VehicleAttitude;
  imu: VehicleIMU;
  position: VehiclePosition;
  gps: VehicleGPS;
  gps2: VehicleGPS | null;
  /** The primary battery (id 0, and SYS_STATUS's voltage): what widgets, bindings and alerts use. */
  battery: VehicleBattery;
  /** Every battery monitor by id, the primary included. Others never touch `battery`. */
  batteries: Record<number, BatteryPack>;
  vfr: VehicleVFR;
  sysStatus: VehicleSysStatus;
  /** FENCE_STATUS (sent only while the fence is enabled): breached now, how often, the latest breach's kind
   *  (0 none, 1 min alt, 2 max alt, 3 boundary), and when it was received (ms, 0 = never). */
  fenceStatus: { breached: boolean; breachCount: number; breachType: number; receivedAt: number };
  rc: VehicleRC;
  servo: VehicleServo;
  navController: VehicleNavController;
  wind: VehicleWind;
  vibration: VehicleVibration;
  ekf: VehicleEKF;
  rangefinder: VehicleRangefinder;
  rpm: VehicleRPM;
  esc: VehicleESC;
  extendedState: VehicleExtendedState;
  power: VehiclePower;
  pressure: VehiclePressure;
  homePosition: HomePositionInfo;
  /**
   * Where home was when the app was last open, for centering the map before a fix. Never the live home: a saved
   * home could be another site or vehicle, so it must not stand in for what the vehicle reports.
   */
  lastKnownHome: { lat: number; lon: number } | null;
  /** homePosition came from the vehicle this session (HOME_POSITION, arming, a downloaded item 0), not from the
   *  cached mission. Only such a home replaces the saved last known home. */
  homeFromVehicle: boolean;
  /**
   * Whether the vehicle takes rally points: 'supported' once it says so (AUTOPILOT_VERSION capability, or it
   * accepts them), 'unsupported' once it answers a rally transfer with MAV_MISSION_UNSUPPORTED, else 'unknown'.
   * A missing capability bit alone never means unsupported: not every firmware sets it.
   */
  rallySupport: RallySupport;
  statusMessages: StatusMessage[];
  firmwareVersion: string | null;
  firmwareRaw?: string;
  parameters: Record<string, { value: number; type: number; index: number; defaultValue?: number }>;
  missionWaypoints: MissionWaypoint[];
  currentWaypointSeq: number;
  /** MISSION_CURRENT's mission_state: 1 = no mission on the vehicle, 0 = not reported (older firmware). */
  missionState: number;
  lastReachedWaypointSeq: number;
  /** When the last MISSION_ITEM_REACHED arrived (ms epoch), so reaching the same waypoint again is still an event. */
  lastReachedAt: number;
  /** True once the autopilot has sent any MISSION_ITEM_REACHED (it reports arrivals itself). */
  missionItemReachedSeen: boolean;
  /** The last waypoint change requested from this GCS (Next / Go / Restart), so it is not mistaken for an arrival. */
  manualWaypointJump: { seq: number; time: number } | null;
  fencePoints: FencePoint[];
  rallyPoints: RallyPoint[];
  /**
   * The flight trail, appended in place (copying up to TRACE_MAX_POINTS points per fix was the cost of a long
   * flight): watch traceVersion for changes, and traceResets for a trim or a clear (redraw it all).
   */
  flightTrace: [number, number][];
  traceVersion: number;
  traceResets: number;
  lastCommandAck?: CommandAckInfo;
  commandFeedback?: CommandFeedbackInfo;
  baseStationPosition: BaseStationPosition | null;
  hasConnectedInSession: boolean;
  armedStartedAt: number | null;
  accumulatedArmedMs: number;

  // Actions
  processPacket: (packet: MavlinkPacket) => void;
  clearMessages: () => void;
  clearCommandFeedback: () => void;
  addTracePoint: (lat: number, lon: number) => void;
  clearTrace: () => void;
  setBaseStationPosition: (pos: BaseStationPosition | null) => void;
}

const COMMAND_ACK_RESULTS: Record<number, string> = {
  0: 'ACCEPTED',
  1: 'TEMPORARILY_REJECTED',
  2: 'DENIED',
  3: 'UNSUPPORTED',
  4: 'FAILED',
  5: 'IN_PROGRESS',
  6: 'CANCELLED',
  7: 'COMMAND_LONG_ONLY',
  8: 'COMMAND_INT_ONLY',
  9: 'COMMAND_UNSUPPORTED_MAV_FRAME',
};

/** Spacing between recorded trace points: fine enough to show path-tracking deviations of a few tens of cm. */
export const TRACE_MIN_SPACING_M = 0.25;
/** Points kept in the trace (about 1.4 h at 5 Hz while moving). */
export const TRACE_MAX_POINTS = 25000;

/** Approximate ground distance in meters between two nearby lat/lon points (equirectangular). */
function nearDistanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.hypot(x, y) * 6371000;
}

/** At the cap, the oldest tenth is dropped at once: a rare trim instead of a shift on every point. */
export const TRACE_TRIM_POINTS = Math.round(TRACE_MAX_POINTS / 10);

/**
 * Append a point to the trace, in place, when it is at least TRACE_MIN_SPACING_M from the last one. Returns what
 * happened: 'none' (skipped), 'appended', or 'trimmed' (appended after dropping the oldest TRACE_TRIM_POINTS).
 */
export function appendTracePoint(trace: [number, number][], lat: number, lon: number): 'none' | 'appended' | 'trimmed' {
  if (lat === 0 && lon === 0) return 'none';
  if (trace.length > 0) {
    const last = trace[trace.length - 1];
    if (nearDistanceM(last[0], last[1], lat, lon) < TRACE_MIN_SPACING_M) return 'none';
  }
  let trimmed = false;
  if (trace.length >= TRACE_MAX_POINTS) {
    trace.splice(0, TRACE_TRIM_POINTS);
    trimmed = true;
  }
  trace.push([lat, lon]);
  return trimmed ? 'trimmed' : 'appended';
}

/** The store fields after a trace change. */
function traceChange(state: { traceVersion: number; traceResets: number }, what: 'none' | 'appended' | 'trimmed') {
  if (what === 'none') return {};
  return what === 'trimmed'
    ? { traceVersion: state.traceVersion + 1, traceResets: state.traceResets + 1 }
    : { traceVersion: state.traceVersion + 1 };
}

/** Heartbeat gap after which the vehicle counts as re-acquired (rates and home are requested again). */
export const VEHICLE_REACQUIRE_GAP_MS = 5000;
export function isVehicleReacquired(lastHeartbeatTime: number, now: number): boolean {
  return lastHeartbeatTime > 0 && now - lastHeartbeatTime > VEHICLE_REACQUIRE_GAP_MS;
}

const HANDLED_MESSAGE_IDS = new Set<number>([
  MAVLINK_MSG_ID.HEARTBEAT,
  MAVLINK_MSG_ID.FENCE_STATUS,
  MAVLINK_MSG_ID.EXTENDED_SYS_STATE,
  MAVLINK_MSG_ID.ATTITUDE,
  MAVLINK_MSG_ID.RAW_IMU,
  MAVLINK_MSG_ID.SCALED_IMU,
  MAVLINK_MSG_ID.HIGHRES_IMU,
  MAVLINK_MSG_ID.SCALED_PRESSURE,
  MAVLINK_MSG_ID.GLOBAL_POSITION_INT,
  MAVLINK_MSG_ID.GPS_RAW_INT,
  MAVLINK_MSG_ID.GPS2_RAW,
  MAVLINK_MSG_ID.SYS_STATUS,
  MAVLINK_MSG_ID.POWER_STATUS,
  MAVLINK_MSG_ID.BATTERY_STATUS,
  MAVLINK_MSG_ID.VFR_HUD,
  MAVLINK_MSG_ID.RC_CHANNELS,
  MAVLINK_MSG_ID.RC_CHANNELS_RAW,
  MAVLINK_MSG_ID.SERVO_OUTPUT_RAW,
  MAVLINK_MSG_ID.NAV_CONTROLLER_OUTPUT,
  MAVLINK_MSG_ID.WIND,
  MAVLINK_MSG_ID.RANGEFINDER,
  MAVLINK_MSG_ID.DISTANCE_SENSOR,
  MAVLINK_MSG_ID.EKF_STATUS_REPORT,
  MAVLINK_MSG_ID.RPM,
  MAVLINK_MSG_ID.VIBRATION,
  MAVLINK_MSG_ID.ESC_TELEMETRY_1_TO_4,
  MAVLINK_MSG_ID.ESC_TELEMETRY_5_TO_8,
  MAVLINK_MSG_ID.ESC_TELEMETRY_9_TO_12,
  MAVLINK_MSG_ID.AUTOPILOT_VERSION,
  MAVLINK_MSG_ID.STATUSTEXT,
  MAVLINK_MSG_ID.PARAM_VALUE,
  MAVLINK_MSG_ID.MISSION_ITEM,
  MAVLINK_MSG_ID.MISSION_ITEM_INT,
  MAVLINK_MSG_ID.MISSION_CURRENT,
  // Without this the REACHED case below never ran: arrivals were only inferred from MISSION_CURRENT.
  MAVLINK_MSG_ID.MISSION_ITEM_REACHED,
  MAVLINK_MSG_ID.COMMAND_ACK,
  MAVLINK_MSG_ID.HOME_POSITION,
]);

export function computeDistanceAndBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): { distanceM: number; bearingDeg: number } {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const distanceM = R * c;

  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  const bearingDeg = (toDeg(Math.atan2(y, x)) + 360) % 360;

  return { distanceM, bearingDeg };
}

export interface PreArmReadiness {
  isReady: boolean;
  prearmBitPresent: boolean;
  prearmBitHealthy: boolean;
  failedSubsystems: string[];
  activePreArmErrors: string[];
}

const SENSOR_SUBSYSTEM_CHECKS: { mask: number; label: string }[] = [
  { mask: 0x01, label: '3D Gyro' },
  { mask: 0x02, label: '3D Accel' },
  { mask: 0x04, label: '3D Mag' },
  { mask: 0x08, label: 'Baro' },
  { mask: 0x20, label: 'GPS' },
  { mask: 0x10000, label: 'RC Input' },
  { mask: 0x200000, label: 'AHRS' },
  { mask: 0x400000, label: 'Terrain' },
  { mask: 0x1000000, label: 'Logging' },
  { mask: 0x2000000, label: 'Battery' },
];

export function evaluatePreArmReadiness(
  sysStatus: VehicleSysStatus,
  statusMessages: StatusMessage[],
  isArmed: boolean
): PreArmReadiness {
  const PREARM_BIT = 0x10000000; // MAV_SYS_STATUS_PREARM_CHECK (268435456)
  const prearmBitPresent =
    (sysStatus.sensorsPresent & PREARM_BIT) !== 0 || (sysStatus.sensorsEnabled & PREARM_BIT) !== 0;
  const prearmBitHealthy = (sysStatus.sensorsHealth & PREARM_BIT) !== 0;

  const failedSubsystems: string[] = [];
  for (const sub of SENSOR_SUBSYSTEM_CHECKS) {
    const enabled = (sysStatus.sensorsEnabled & sub.mask) !== 0;
    const healthy = (sysStatus.sensorsHealth & sub.mask) !== 0;
    if (enabled && !healthy) {
      failedSubsystems.push(sub.label);
    }
  }

  const seenErrors = new Set<string>();
  const activePreArmErrors: string[] = [];
  const now = Date.now();
  for (const msg of statusMessages) {
    // Age out PreArm messages older than 30 seconds
    if (msg.timestamp && now - msg.timestamp > 30000) continue;
    const txt = msg.text.trim();
    if (/^(PreArm:|Arm:)/i.test(txt)) {
      // Ignore positive / clearance checks
      if (/PreArm:\s*(Passed|All checks passing|OK|Healthy|Good)/i.test(txt)) {
        continue;
      }
      if (!seenErrors.has(txt)) {
        seenErrors.add(txt);
        activePreArmErrors.push(txt);
      }
      if (activePreArmErrors.length >= 6) break;
    }
  }

  const isReady = isArmed
    ? true
    : prearmBitPresent
      ? prearmBitHealthy && failedSubsystems.length === 0
      : failedSubsystems.length === 0 && activePreArmErrors.length === 0;

  return {
    isReady,
    prearmBitPresent,
    prearmBitHealthy,
    failedSubsystems,
    activePreArmErrors,
  };
}

const SEVERITY_LABELS: Record<number, string> = {
  0: 'EMERGENCY',
  1: 'ALERT',
  2: 'CRITICAL',
  3: 'ERROR',
  4: 'WARNING',
  5: 'NOTICE',
  6: 'INFO',
  7: 'DEBUG',
};

/** How many recent lines, and how recent, an informational repeat is looked for in (appendStatusMessage). */
const REPEAT_LOOKBACK = 8;
const REPEAT_WINDOW_MS = 10_000;

export function appendStatusMessage(
  existing: StatusMessage[],
  msg: { severity: number; severityLabel: string; text: string },
  now: number
): StatusMessage[] {
  const time = new Date().toLocaleTimeString('en-GB', { hour12: false });
  const first = existing[0];
  if (first && first.text === msg.text && first.severity === msg.severity) {
    const updated: StatusMessage = {
      ...first,
      time,
      timestamp: now,
      count: (first.count ?? 1) + 1,
    };
    return [updated, ...existing.slice(1)];
  }
  // A repeated informational line from a few lines back: the version banner (several lines) comes again whenever the
  // parameter file is opened by MAVFTP, besides when asked for. Counted on the earlier copy, in place, rather than
  // listed again. Warnings and worse always come to the top.
  if (msg.severity >= 5) {
    const i = existing
      .slice(0, REPEAT_LOOKBACK)
      .findIndex(
        (m) =>
          m.text === msg.text &&
          m.severity === msg.severity &&
          m.timestamp !== undefined &&
          now - m.timestamp <= REPEAT_WINDOW_MS
      );
    if (i > 0) {
      const next = existing.slice();
      next[i] = { ...existing[i], count: (existing[i].count ?? 1) + 1 };
      return next;
    }
  }
  const newMsg: StatusMessage = {
    id: `${now}-${Math.random()}`,
    time,
    timestamp: now,
    severity: msg.severity,
    severityLabel: msg.severityLabel,
    text: msg.text,
    count: 1,
  };
  return [newMsg, ...existing.slice(0, 99)];
}

let lastVersionPollTime = 0;
let versionPollAttempts = 0;

const GPS_FIX_LABELS: Record<number, string> = {
  0: 'No GPS',
  1: 'No Fix',
  2: '2D Fix',
  3: '3D Fix',
  4: 'DGPS Fix',
  5: 'RTK Float',
  6: 'RTK Fixed',
};

function resolveModeName(type: number, customMode: number): string {
  return getVehicleModeName(type, customMode);
}

const STORAGE_KEY_NAV = 'mavlink_glareshield_nav_cache';

interface NavCache {
  missionWaypoints?: MissionWaypoint[];
  fencePoints?: FencePoint[];
  rallyPoints?: RallyPoint[];
  /** The last known home, so the map can open there before reconnecting (see lastKnownHome). */
  home?: { lat: number; lon: number };
}

/** A position worth using: finite numbers, in range, not 0,0. */
function validHome(h: unknown): { lat: number; lon: number } | null {
  if (!h || typeof h !== 'object') return null;
  const { lat, lon } = h as { lat?: unknown; lon?: unknown };
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

function loadInitialNavCache(): NavCache {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY_NAV);
      if (raw) {
        return JSON.parse(raw);
      }
    }
  } catch (e) {
    console.warn('Failed to load nav cache:', e);
  }
  return {};
}

function saveNavCache(cache: NavCache) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_NAV, JSON.stringify(cache));
    }
  } catch (e) {
    console.warn('Failed to save nav cache:', e);
  }
}

const initialNav = loadInitialNavCache();

/** True while a packet's update is applied: its subscriber notifications are batched (batchedNotify). */
let packetUpdate = false;
/** How long packet updates are gathered before subscribers hear of them: about a frame. */
const NOTIFY_BATCH_MS = 16;

/**
 * Packets arrive tens to hundreds of times a second, each a store update; notifying every subscriber (and React)
 * for each was most of the telemetry cost. The state itself is still updated at once (getState() is always
 * current, so code reading it right after a packet sees it); only the notifications for packet updates are gathered
 * and delivered once per NOTIFY_BATCH_MS, as one change from the state before the batch to the state after. Any
 * other update (an action, a setState) notifies at once, after delivering what was gathered, so the order holds.
 * A subscriber may therefore see several packets' changes at once, never a stale or reordered state.
 */
function batchedNotify(config: StateCreator<TelemetryState>): StateCreator<TelemetryState> {
  return (set, get, api) => {
    type Listener = (state: TelemetryState, prev: TelemetryState) => void;
    const listeners = new Set<Listener>();
    let batchPrev: TelemetryState | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deliver = (state: TelemetryState, prev: TelemetryState) => listeners.forEach((l) => l(state, prev));
    const flush = () => {
      timer = null;
      if (batchPrev === null) return;
      const prev = batchPrev;
      batchPrev = null;
      deliver(api.getState(), prev);
    };
    api.subscribe((state, prev) => {
      if (packetUpdate) {
        if (batchPrev === null) {
          batchPrev = prev;
          timer = setTimeout(flush, NOTIFY_BATCH_MS);
        }
        return;
      }
      if (batchPrev !== null) {
        // Gathered packet changes and this update, delivered together from the state before the batch.
        const from = batchPrev;
        batchPrev = null;
        if (timer) clearTimeout(timer);
        timer = null;
        deliver(state, from);
        return;
      }
      deliver(state, prev);
    });
    // React's hook and every other subscriber go through this.
    api.subscribe = (listener: Listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    return config(set, get, api);
  };
}

export const useTelemetryStore = create<TelemetryState>()(
  batchedNotify((set) => ({
    heartbeat: {
      type: 0,
      autopilot: 0,
      baseMode: 0,
      customMode: 0,
      modeName: 'DISCONNECTED',
      isArmed: false,
      systemStatus: 0,
      lastHeartbeatTime: 0,
      systemId: 1,
      componentId: 1,
    },
    attitude: {
      roll: 0,
      pitch: 0,
      yaw: 0,
      rollDeg: 0,
      pitchDeg: 0,
      yawDeg: 0,
      rollSpeed: 0,
      pitchSpeed: 0,
      yawSpeed: 0,
    },
    imu: {
      xacc: 0,
      yacc: 0,
      zacc: -1000,
      nz: 1.0,
    },
    position: {
      timeBootMs: 0,
      lat: 0,
      lon: 0,
      alt: 0,
      relativeAlt: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      hdg: 0,
    },
    gps: {
      fixType: 0,
      fixLabel: 'No GPS',
      satellites: 0,
      hdop: 99.9,
      vdop: 99.9,
      groundspeed: 0,
      cog: 0,
      hasYaw: false,
    },
    gps2: null,
    battery: {
      voltage: 0,
      current: 0,
      // -1: unknown (as MAVLink reports it), apart from a real 0%.
      remaining: -1,
      consumedMah: 0,
      cellVoltages: [],
    },
    batteries: {},
    vfr: {
      airspeed: 0,
      groundspeed: 0,
      heading: 0,
      throttle: 0,
      alt: 0,
      climb: 0,
    },
    fenceStatus: { breached: false, breachCount: 0, breachType: 0, receivedAt: 0 },
    sysStatus: {
      load: 0,
      dropRateComm: 0,
      errorsComm: 0,
      sensorsPresent: 0,
      sensorsEnabled: 0,
      sensorsHealth: 0,
    },
    rc: {
      chancount: 8,
      rssi: 0,
      channels: [1500, 1500, 1000, 1500, 1500, 1500, 1500, 1500, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    servo: {
      port: 0,
      ports: {
        0: [1100, 1100, 1100, 1100, 1500, 1500, 1500, 1500, 0, 0, 0, 0, 0, 0, 0, 0],
      },
      servos: [1100, 1100, 1100, 1100, 1500, 1500, 1500, 1500, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    navController: {
      navRoll: 0,
      navPitch: 0,
      navBearing: 0,
      targetBearing: 0,
      wpDist: 0,
      altError: 0,
      aspdError: 0,
      xtrackError: 0,
    },
    wind: {
      direction: 0,
      speed: 0,
      speedZ: 0,
    },
    vibration: {
      vibrationX: 0,
      vibrationY: 0,
      vibrationZ: 0,
      clipping0: 0,
      clipping1: 0,
      clipping2: 0,
    },
    ekf: {
      flags: 0,
      velocityVariance: 0,
      posHorizVariance: 0,
      posVertVariance: 0,
      compassVariance: 0,
      terrainAltVariance: 0,
      airspeedVariance: 0,
    },
    rangefinder: {
      distance: 0,
      voltage: 0,
      minDistance: 0,
      maxDistance: 0,
      signalQuality: 0,
    },
    rpm: {
      rpm1: 0,
      rpm2: 0,
    },
    esc: {
      voltage: escZeros(),
      current: escZeros(),
      totalCurrent: escZeros(),
      rpm: escZeros(),
      temperature: escZeros(),
      count: 4,
    },
    extendedState: { landedState: 0, vtolState: 0, lastUpdate: 0 },
    power: {
      vcc: 5.0,
      vservo: 5.0,
      flags: 0,
    },
    pressure: {
      pressAbs: 1013.25,
      pressDiff: 0,
      temperature: 25.0,
    },
    homePosition: (() => {
      const wp0 = initialNav.missionWaypoints?.find((w) => w.seq === 0 && (w.lat !== 0 || w.lon !== 0));
      if (wp0) {
        return {
          lat: wp0.lat,
          lon: wp0.lon,
          alt: wp0.alt,
          distanceM: null,
          bearingDeg: null,
          source: 'wp0' as const,
        };
      }
      return {
        lat: 0,
        lon: 0,
        alt: 0,
        distanceM: null,
        bearingDeg: null,
        source: 'none' as const,
      };
    })(),
    lastKnownHome: validHome(initialNav.home),
    homeFromVehicle: false,
    rallySupport: 'unknown',
    statusMessages: [],
    firmwareVersion: null,
    firmwareRaw: undefined,
    parameters: {},
    missionWaypoints: initialNav.missionWaypoints ?? [],
    currentWaypointSeq: 0,
    missionState: 0,
    lastReachedWaypointSeq: 0,
    lastReachedAt: 0,
    missionItemReachedSeen: false,
    manualWaypointJump: null,
    fencePoints: initialNav.fencePoints ?? [],
    rallyPoints: initialNav.rallyPoints ?? [],
    flightTrace: [],
    traceVersion: 0,
    traceResets: 0,
    baseStationPosition: null,
    hasConnectedInSession: false,
    armedStartedAt: null,
    accumulatedArmedMs: 0,

    clearMessages: () => set({ statusMessages: [] }),
    clearCommandFeedback: () => set({ commandFeedback: undefined }),
    setBaseStationPosition: (pos: BaseStationPosition | null) => set({ baseStationPosition: pos }),

    addTracePoint: (lat: number, lon: number) => {
      set((state) => {
        const what = appendTracePoint(state.flightTrace, lat, lon);
        return what === 'none' ? state : traceChange(state, what);
      });
    },

    clearTrace: () =>
      set((s) => ({ flightTrace: [], traceVersion: s.traceVersion + 1, traceResets: s.traceResets + 1 })),

    processPacket: (packet: MavlinkPacket) => {
      // Early filter: skip unhandled packets to avoid unnecessary subscriber notifications
      if (!HANDLED_MESSAGE_IDS.has(packet.messageId)) {
        return;
      }

      const data = decodePacket(packet);
      // The list of vehicles hears every packet; it says which vehicle is active (and may switch to another first).
      const active = observePacket(packet, data);

      packetUpdate = true;
      try {
        set((state) => {
          const now = Date.now();

          // Autopilot lock-on and multi-system filtering
          if (packet.messageId === MAVLINK_MSG_ID.HEARTBEAT) {
            // Only accept heartbeats from true vehicle autopilots (reject GCS, tracker, gimbal, companion)
            if (!isVehicleAutopilotHeartbeat(data.type, data.autopilot, packet.componentId)) {
              return state;
            }

            // Only the active vehicle (vehicleRoster: the first heard, or the one switched to); others are only listed.
            if (packet.systemId !== active) {
              return state;
            }

            const isArmed = (data.base_mode & 0x80) !== 0;
            const modeName = resolveModeName(data.type, data.custom_mode);
            messageRateManager.setTarget(packet.systemId, packet.componentId);

            // The vehicle is back after a silence (reboot, radio dropout) while our link stayed up. A rebooted
            // autopilot has forgotten the stream rates we asked for, so ask again, and re-request home.
            // (Not during a replay: there is no vehicle to ask, and the log has what was sent.)
            const replaying = mavlinkConnection.isReplaying();
            if (
              !replaying &&
              isVehicleReacquired(state.heartbeat.lastHeartbeatTime, now) &&
              state.heartbeat.systemId === packet.systemId
            ) {
              messageRateManager.resetCache();
              const encoder = mavlinkConnection.getEncoder();
              mavlinkConnection.send(
                encoder.createRequestMessage(packet.systemId, packet.componentId, MAVLINK_MSG_ID.HOME_POSITION)
              );
            }

            // Poll for firmware version / version banner if not yet resolved
            if (!state.firmwareVersion) {
              if (versionPollAttempts < 5 && !replaying) {
                if (now - lastVersionPollTime >= 2500) {
                  lastVersionPollTime = now;
                  versionPollAttempts++;
                  const encoder = mavlinkConnection.getEncoder();
                  mavlinkConnection.send(encoder.createRequestBanner(packet.systemId, packet.componentId));
                  mavlinkConnection.send(
                    encoder.createRequestMessage(packet.systemId, packet.componentId, MAVLINK_MSG_ID.AUTOPILOT_VERSION)
                  );
                  if (versionPollAttempts === 1) {
                    mavlinkConnection.send(
                      encoder.createRequestMessage(packet.systemId, packet.componentId, MAVLINK_MSG_ID.HOME_POSITION)
                    );
                  }
                  // No PARAM_REQUEST_LIST here (ArduPilot sends its banner on one): it would pull every parameter
                  // (1,000+ PARAM_VALUE, seconds of a SiK link) unasked, outside paramManager. AUTOPILOT_VERSION
                  // and DO_SEND_BANNER are what current ArduPilot answers.
                }
              }
            } else {
              versionPollAttempts = 0;
            }

            // Track armed flight time and arm-position fallback for Home
            // (On the flight's clock: a replay's own time, so flight time keeps pace with the log.)
            let armedStartedAt = state.armedStartedAt;
            let accumulatedArmedMs = state.accumulatedArmedMs;
            const flightMs = flightNow();
            if (isArmed && !state.heartbeat.isArmed) {
              armedStartedAt = flightMs;
            } else if (!isArmed && state.heartbeat.isArmed && state.armedStartedAt !== null) {
              accumulatedArmedMs += Math.max(0, flightMs - state.armedStartedAt);
              armedStartedAt = null;
            }

            let updatedHome = state.homePosition;
            if (
              isArmed &&
              !state.heartbeat.isArmed &&
              state.homePosition.source === 'none' &&
              (state.position.lat !== 0 || state.position.lon !== 0)
            ) {
              updatedHome = {
                lat: state.position.lat,
                lon: state.position.lon,
                alt: state.position.alt,
                distanceM: 0,
                bearingDeg: 0,
                source: 'arm_pos',
              };
            }

            return {
              hasConnectedInSession: true,
              armedStartedAt,
              accumulatedArmedMs,
              // Another vehicle, or the same one back after a silence (rebooted, reflashed, another SITL binary): what we
              // learned about rally support may no longer hold.
              ...(packet.systemId !== state.heartbeat.systemId ||
              isVehicleReacquired(state.heartbeat.lastHeartbeatTime, now)
                ? { rallySupport: 'unknown' as const }
                : {}),
              ...(updatedHome !== state.homePosition ? { homePosition: updatedHome, homeFromVehicle: true } : {}),
              heartbeat: {
                type: data.type,
                autopilot: data.autopilot,
                baseMode: data.base_mode,
                customMode: data.custom_mode,
                modeName,
                isArmed,
                systemStatus: data.system_status,
                lastHeartbeatTime: now,
                systemId: packet.systemId,
                componentId: packet.componentId,
              },
            };
          }

          // A vehicle that is no longer active answering a command sent to it (the takeoff sequence standing it down
          // after a switch): whoever sent it gets the answer, rather than a timeout and a needless follow-up. The
          // feedback, toasts and messages stay the active vehicle's.
          if (packet.messageId === MAVLINK_MSG_ID.COMMAND_ACK && active !== null && packet.systemId !== active) {
            const gcsSys = mavlinkConnection.getEncoder().getSystemId();
            if (data.target_system !== 0 && data.target_system !== gcsSys) return state;
            const list = pendingCommands.get(data.command);
            const at = list ? matchPendingAck(list, packet) : -1;
            if (list && at >= 0 && data.result !== 5) {
              const done = list.splice(at, 1)[0];
              clearTimeout(done.timer);
              if (list.length === 0) pendingCommands.delete(data.command);
              const resultText = COMMAND_ACK_RESULTS[data.result] ?? `CODE_${data.result}`;
              done.resolve?.({ command: data.command, result: data.result, resultText, time: now });
              // Its own toast (shown when it was sent) is finished, not left pending; another command's is left alone.
              if (state.commandFeedback?.id === done.id) {
                return {
                  commandFeedback: {
                    ...state.commandFeedback,
                    status: data.result === 0 ? 'accepted' : 'denied',
                    result: data.result,
                    resultText,
                    time: now,
                  },
                };
              }
            }
            return state;
          }

          // For all other messages: once a vehicle is active, only its packets.
          if (active !== null && packet.systemId !== active) {
            return state;
          }

          switch (packet.messageId) {
            case MAVLINK_MSG_ID.ATTITUDE: {
              const rollDeg = (data.roll * 180) / Math.PI;
              const pitchDeg = (data.pitch * 180) / Math.PI;
              let yawDeg = (data.yaw * 180) / Math.PI;
              if (yawDeg < 0) yawDeg += 360;

              return {
                attitude: {
                  roll: data.roll,
                  pitch: data.pitch,
                  yaw: data.yaw,
                  rollDeg,
                  pitchDeg,
                  yawDeg,
                  rollSpeed: data.rollspeed,
                  pitchSpeed: data.pitchspeed,
                  yawSpeed: data.yawspeed,
                },
              };
            }

            case MAVLINK_MSG_ID.RAW_IMU:
            case MAVLINK_MSG_ID.SCALED_IMU:
            case MAVLINK_MSG_ID.HIGHRES_IMU: {
              return {
                imu: {
                  xacc: data.xacc,
                  yacc: data.yacc,
                  zacc: data.zacc,
                  nz: data.nz,
                },
              };
            }

            case MAVLINK_MSG_ID.GLOBAL_POSITION_INT: {
              const traceWhat = appendTracePoint(state.flightTrace, data.lat, data.lon);

              let updatedHome = state.homePosition;
              if (
                state.homePosition.source !== 'none' &&
                (data.lat !== 0 || data.lon !== 0) &&
                (state.homePosition.lat !== 0 || state.homePosition.lon !== 0)
              ) {
                const { distanceM, bearingDeg } = computeDistanceAndBearing(
                  data.lat,
                  data.lon,
                  state.homePosition.lat,
                  state.homePosition.lon
                );
                updatedHome = {
                  ...state.homePosition,
                  distanceM,
                  bearingDeg,
                };
              }

              return {
                position: {
                  timeBootMs: data.time_boot_ms ?? 0,
                  lat: data.lat,
                  lon: data.lon,
                  alt: data.alt,
                  relativeAlt: data.relative_alt,
                  vx: data.vx,
                  vy: data.vy,
                  vz: data.vz,
                  hdg: data.rawHdg === 65535 ? 65535 : data.hdg,
                },
                ...traceChange(state, traceWhat),
                ...(updatedHome !== state.homePosition ? { homePosition: updatedHome } : {}),
              };
            }

            case MAVLINK_MSG_ID.GPS_RAW_INT: {
              const rawYaw = data.raw_yaw ?? 0;
              const hasYaw = Boolean(state.gps.hasYaw || rawYaw > 0);
              const yaw = rawYaw === 65535 ? undefined : hasYaw ? data.yaw : undefined;
              return {
                gps: {
                  fixType: data.fix_type,
                  fixLabel: GPS_FIX_LABELS[data.fix_type] ?? `Fix ${data.fix_type}`,
                  satellites: data.satellites_visible,
                  hdop: data.eph,
                  vdop: data.epv,
                  groundspeed: data.vel,
                  cog: data.cog,
                  yaw,
                  hasYaw,
                  lastUpdate: Date.now(),
                },
              };
            }

            case MAVLINK_MSG_ID.GPS2_RAW: {
              const rawYaw = data.raw_yaw ?? 0;
              const hasYaw = Boolean(state.gps2?.hasYaw || rawYaw > 0);
              const yaw = rawYaw === 65535 ? undefined : hasYaw ? data.yaw : undefined;
              return {
                gps2: {
                  fixType: data.fix_type,
                  fixLabel: GPS_FIX_LABELS[data.fix_type] ?? `Fix ${data.fix_type}`,
                  satellites: data.satellites_visible,
                  hdop: data.eph,
                  vdop: data.epv,
                  groundspeed: data.vel,
                  cog: data.cog,
                  yaw,
                  hasYaw,
                  lastUpdate: Date.now(),
                },
              };
            }

            case MAVLINK_MSG_ID.FENCE_STATUS: {
              return {
                fenceStatus: {
                  breached: data.breach_status !== 0,
                  breachCount: data.breach_count ?? 0,
                  breachType: data.breach_type ?? 0,
                  receivedAt: Date.now(),
                },
              };
            }

            case MAVLINK_MSG_ID.SYS_STATUS: {
              return {
                battery: {
                  ...state.battery,
                  voltage: data.voltage_battery > 0 ? data.voltage_battery : state.battery.voltage,
                  current: data.current_battery !== undefined ? data.current_battery : state.battery.current,
                  remaining: data.battery_remaining >= 0 ? data.battery_remaining : state.battery.remaining,
                },
                sysStatus: {
                  load: data.load ?? state.sysStatus.load,
                  dropRateComm: data.drop_rate_comm ?? state.sysStatus.dropRateComm,
                  errorsComm: data.errors_comm ?? state.sysStatus.errorsComm,
                  sensorsPresent: data.onboard_control_sensors_present ?? state.sysStatus.sensorsPresent,
                  sensorsEnabled: data.onboard_control_sensors_enabled ?? state.sysStatus.sensorsEnabled,
                  sensorsHealth: data.onboard_control_sensors_health ?? state.sysStatus.sensorsHealth,
                },
              };
            }

            case MAVLINK_MSG_ID.SCALED_PRESSURE: {
              return {
                pressure: {
                  pressAbs: data.press_abs,
                  pressDiff: data.press_diff,
                  temperature: data.temperature,
                },
              };
            }

            case MAVLINK_MSG_ID.RC_CHANNELS: {
              return {
                rc: {
                  chancount: data.chancount !== undefined ? data.chancount : 18,
                  rssi: data.rssi,
                  channels: data.channels,
                },
              };
            }

            case MAVLINK_MSG_ID.RC_CHANNELS_RAW: {
              const merged = [...state.rc.channels];
              for (let i = 0; i < 8; i++) {
                merged[i] = data.channels[i];
              }
              return {
                rc: {
                  chancount: Math.max(state.rc.chancount, 8),
                  rssi: data.rssi,
                  channels: merged,
                },
              };
            }

            case MAVLINK_MSG_ID.SERVO_OUTPUT_RAW: {
              const port = data.port ?? 0;
              const ports = {
                ...(state.servo.ports ?? {}),
                [port]: data.servos,
              };
              const baseIndex = port * 16;
              const merged = [...(state.servo.servos ?? [])];
              for (let i = 0; i < data.servos.length; i++) {
                merged[baseIndex + i] = data.servos[i];
              }
              return {
                servo: {
                  port,
                  ports,
                  servos: merged,
                },
              };
            }

            case MAVLINK_MSG_ID.NAV_CONTROLLER_OUTPUT: {
              return {
                navController: {
                  navRoll: data.nav_roll,
                  navPitch: data.nav_pitch,
                  navBearing: data.nav_bearing,
                  targetBearing: data.target_bearing,
                  wpDist: data.wp_dist,
                  altError: data.alt_error,
                  aspdError: data.aspd_error,
                  xtrackError: data.xtrack_error,
                },
              };
            }

            case MAVLINK_MSG_ID.POWER_STATUS: {
              return {
                power: {
                  vcc: data.Vcc,
                  vservo: data.Vservo,
                  flags: data.flags,
                },
              };
            }

            case MAVLINK_MSG_ID.WIND: {
              return {
                wind: {
                  direction: ((data.direction % 360) + 360) % 360,
                  speed: data.speed,
                  speedZ: data.speed_z,
                },
              };
            }

            case MAVLINK_MSG_ID.RANGEFINDER: {
              return {
                rangefinder: {
                  ...state.rangefinder,
                  distance: data.distance,
                  voltage: data.voltage,
                },
              };
            }

            case MAVLINK_MSG_ID.DISTANCE_SENSOR: {
              // Only downward-facing readings (orientation 25 = MAV_SENSOR_ROTATION_PITCH_270) belong in rangefinder
              if (data.orientation !== 25) {
                return state;
              }
              return {
                rangefinder: {
                  ...state.rangefinder,
                  distance: data.current_distance,
                  minDistance: data.min_distance,
                  maxDistance: data.max_distance,
                  signalQuality: data.signal_quality,
                },
              };
            }

            case MAVLINK_MSG_ID.EKF_STATUS_REPORT: {
              return {
                ekf: {
                  flags: data.flags,
                  velocityVariance: data.velocity_variance,
                  posHorizVariance: data.pos_horiz_variance,
                  posVertVariance: data.pos_vert_variance,
                  compassVariance: data.compass_variance,
                  terrainAltVariance: data.terrain_alt_variance,
                  airspeedVariance: data.airspeed_variance,
                },
              };
            }

            case MAVLINK_MSG_ID.RPM: {
              return {
                rpm: {
                  rpm1: data.rpm1,
                  rpm2: data.rpm2,
                },
              };
            }

            case MAVLINK_MSG_ID.VIBRATION: {
              return {
                vibration: {
                  vibrationX: data.vibration_x,
                  vibrationY: data.vibration_y,
                  vibrationZ: data.vibration_z,
                  clipping0: data.clipping_0,
                  clipping1: data.clipping_1,
                  clipping2: data.clipping_2,
                },
              };
            }

            case MAVLINK_MSG_ID.EXTENDED_SYS_STATE:
              return { extendedState: { landedState: data.landed_state, vtolState: data.vtol_state, lastUpdate: now } };

            case MAVLINK_MSG_ID.ESC_TELEMETRY_1_TO_4:
            case MAVLINK_MSG_ID.ESC_TELEMETRY_5_TO_8:
            case MAVLINK_MSG_ID.ESC_TELEMETRY_9_TO_12: {
              // Each block is four ESCs: put it at its place (ESC 5 is index 4), keeping the other blocks.
              const at =
                packet.messageId === MAVLINK_MSG_ID.ESC_TELEMETRY_1_TO_4
                  ? 0
                  : packet.messageId === MAVLINK_MSG_ID.ESC_TELEMETRY_5_TO_8
                    ? 4
                    : 8;
              const put = (prev: number[], block: number[]) => {
                const next = prev.length === ESC_SLOTS ? [...prev] : escZeros().map((z, i) => prev[i] ?? z);
                block.forEach((v, i) => (next[at + i] = v));
                return next;
              };
              return {
                esc: {
                  voltage: put(state.esc.voltage, data.voltage),
                  current: put(state.esc.current, data.current),
                  totalCurrent: put(state.esc.totalCurrent, data.totalcurrent),
                  rpm: put(state.esc.rpm, data.rpm),
                  temperature: put(state.esc.temperature, data.temperature),
                  count: Math.max(state.esc.count ?? 4, at + 4),
                },
              };
            }

            case MAVLINK_MSG_ID.BATTERY_STATUS: {
              const sumCellVoltage =
                data.voltages && data.voltages.length > 0
                  ? data.voltages.reduce((a: number, b: number) => a + b, 0)
                  : 0;
              // Each monitor reports with its id: keep them apart, so two packs don't overwrite each other.
              const id: number = data.id ?? 0;
              const prev = state.batteries[id];
              const pack: BatteryPack = {
                id,
                voltage: sumCellVoltage > 0 ? sumCellVoltage : (prev?.voltage ?? 0),
                current: data.current_battery !== undefined ? data.current_battery : (prev?.current ?? 0),
                consumedMah: data.current_consumed !== undefined ? data.current_consumed : (prev?.consumedMah ?? 0),
                remaining: data.battery_remaining >= 0 ? data.battery_remaining : (prev?.remaining ?? -1),
                cellVoltages: data.voltages && data.voltages.length > 0 ? data.voltages : (prev?.cellVoltages ?? []),
                temperature: data.temperature,
                at: Date.now(),
              };
              const batteries = { ...state.batteries, [id]: pack };
              if (id !== 0) return { batteries };
              return {
                batteries,
                battery: {
                  ...state.battery,
                  voltage:
                    state.battery.voltage > 0
                      ? state.battery.voltage
                      : sumCellVoltage > 0
                        ? sumCellVoltage
                        : state.battery.voltage,
                  current: data.current_battery !== undefined ? data.current_battery : state.battery.current,
                  consumedMah: data.current_consumed !== undefined ? data.current_consumed : state.battery.consumedMah,
                  remaining: data.battery_remaining >= 0 ? data.battery_remaining : state.battery.remaining,
                  cellVoltages: data.voltages && data.voltages.length > 0 ? data.voltages : state.battery.cellVoltages,
                },
              };
            }

            case MAVLINK_MSG_ID.VFR_HUD: {
              return {
                vfr: {
                  airspeed: data.airspeed,
                  groundspeed: data.groundspeed,
                  heading: data.heading,
                  throttle: data.throttle,
                  alt: data.alt,
                  climb: data.climb,
                },
              };
            }

            case MAVLINK_MSG_ID.AUTOPILOT_VERSION: {
              // The capability bit confirms rally support; its absence proves nothing, and an explicit "unsupported"
              // answer from the vehicle stands.
              const rallyCap =
                typeof data.capabilities === 'number' && (data.capabilities & CAPABILITY_MISSION_RALLY) !== 0;
              return {
                firmwareVersion: data.versionStr || state.firmwareVersion,
                firmwareRaw: data.versionStr ? `v${data.versionStr}` : state.firmwareRaw,
                ...(rallyCap && state.rallySupport === 'unknown' ? { rallySupport: 'supported' as const } : {}),
              };
            }

            case MAVLINK_MSG_ID.STATUSTEXT: {
              const version = extractFirmwareVersion(data.text);
              const trimmedText = (data.text ?? '').trim();
              const isExplanatory =
                Boolean(trimmedText) &&
                !version &&
                (data.severity <= 4 ||
                  /^(PreArm:|Arm:|Takeoff|Mode|Guided|RTL|Land|Auto|Fence|Mission|Command|Disarm|Failed|Unable|Requires)/i.test(
                    trimmedText
                  ));

              if (isExplanatory) {
                lastRecentExplanatoryStatus = { text: trimmedText, time: now };
              }

              let updatedLastAck = state.lastCommandAck;
              let updatedFeedback = state.commandFeedback;

              if (
                isExplanatory &&
                state.lastCommandAck &&
                state.lastCommandAck.result !== 0 &&
                state.lastCommandAck.result !== 5 &&
                now - state.lastCommandAck.time <= 1200 &&
                !state.lastCommandAck.reason
              ) {
                updatedLastAck = {
                  ...state.lastCommandAck,
                  reason: trimmedText,
                };
              }

              if (
                isExplanatory &&
                state.commandFeedback &&
                (state.commandFeedback.status === 'denied' || state.commandFeedback.status === 'pending') &&
                now - state.commandFeedback.time <= 1200 &&
                !state.commandFeedback.reason
              ) {
                updatedFeedback = {
                  ...state.commandFeedback,
                  reason: trimmedText,
                };
              }

              return {
                statusMessages: appendStatusMessage(
                  state.statusMessages,
                  {
                    severity: data.severity,
                    severityLabel: SEVERITY_LABELS[data.severity] ?? `SEV_${data.severity}`,
                    text: data.text,
                  },
                  now
                ),
                ...(version ? { firmwareVersion: version, firmwareRaw: data.text } : {}),
                ...(updatedLastAck !== state.lastCommandAck ? { lastCommandAck: updatedLastAck } : {}),
                ...(updatedFeedback !== state.commandFeedback ? { commandFeedback: updatedFeedback } : {}),
              };
            }

            case MAVLINK_MSG_ID.PARAM_VALUE: {
              const prev = state.parameters[data.param_id];
              return {
                parameters: {
                  ...state.parameters,
                  [data.param_id]: {
                    value: data.param_value,
                    type: data.param_type,
                    index: data.param_index,
                    defaultValue: prev?.defaultValue,
                  },
                },
              };
            }

            case MAVLINK_MSG_ID.MISSION_ITEM:
            case MAVLINK_MSG_ID.MISSION_ITEM_INT: {
              const missionType = data.mission_type ?? 0;

              if (missionType === 1) {
                // Geofence item (MAV_MISSION_TYPE_FENCE)
                const isCircle =
                  data.command === 5004 || data.command === 5005 || (data.command === 5003 && data.param1 > 0);
                const isInclusion =
                  data.command === 5001 || data.command === 5005 || (data.command === 5003 && data.param1 > 0);
                const fp: FencePoint = {
                  seq: data.seq,
                  command: data.command,
                  lat: data.x,
                  lon: data.y,
                  alt: data.z,
                  param1: data.param1,
                  radius: isCircle ? data.param1 : undefined,
                  vertexCount: !isCircle ? Math.round(data.param1) : undefined,
                  inclusion: isInclusion,
                };
                const existingIdx = state.fencePoints.findIndex((f) => f.seq === data.seq);
                const updated = [...state.fencePoints];
                if (existingIdx >= 0) updated[existingIdx] = fp;
                else updated.push(fp);
                updated.sort((a, b) => a.seq - b.seq);
                return { fencePoints: updated };
              }

              if (missionType === 2) {
                // Rally point (MAV_MISSION_TYPE_RALLY)
                const rp: RallyPoint = {
                  seq: data.seq,
                  lat: data.x,
                  lon: data.y,
                  alt: data.z,
                  frame: data.frame,
                };
                const existingIdx = state.rallyPoints.findIndex((r) => r.seq === data.seq);
                const updated = [...state.rallyPoints];
                if (existingIdx >= 0) updated[existingIdx] = rp;
                else updated.push(rp);
                updated.sort((a, b) => a.seq - b.seq);
                return { rallyPoints: updated };
              }

              // Only missionType === 0 (MAV_MISSION_TYPE_MISSION) updates mission waypoints
              const existingIdx = state.missionWaypoints.findIndex((w) => w.seq === data.seq);
              const isCurrent = data.current === 1;
              const wp: MissionWaypoint = {
                seq: data.seq,
                command: data.command,
                lat: data.x,
                lon: data.y,
                alt: data.z,
                current: isCurrent,
                frame: data.frame,
                param1: data.param1,
                param2: data.param2,
                param3: data.param3,
                param4: data.param4,
                autocontinue: data.autocontinue,
              };
              const updatedWps = [...state.missionWaypoints];
              if (existingIdx >= 0) {
                updatedWps[existingIdx] = wp;
              } else {
                updatedWps.push(wp);
                updatedWps.sort((a, b) => a.seq - b.seq);
              }

              let updatedHome = state.homePosition;
              if (data.seq === 0 && (data.x !== 0 || data.y !== 0) && state.homePosition.source !== 'home_msg') {
                const hasPos = state.position.lat !== 0 || state.position.lon !== 0;
                const distBrg = hasPos
                  ? computeDistanceAndBearing(state.position.lat, state.position.lon, data.x, data.y)
                  : null;
                updatedHome = {
                  lat: data.x,
                  lon: data.y,
                  alt: data.z,
                  distanceM: distBrg ? distBrg.distanceM : null,
                  bearingDeg: distBrg ? distBrg.bearingDeg : null,
                  source: 'wp0',
                };
              }

              return {
                missionWaypoints: updatedWps,
                ...(isCurrent ? { currentWaypointSeq: data.seq } : {}),
                ...(updatedHome !== state.homePosition ? { homePosition: updatedHome, homeFromVehicle: true } : {}),
              };
            }

            case MAVLINK_MSG_ID.MISSION_CURRENT: {
              const feedback = state.commandFeedback;
              const isMatchingNavFeedback =
                feedback &&
                feedback.targetKey === `action:wp:${data.seq}` &&
                (feedback.status === 'pending' || feedback.status === 'denied' || feedback.status === 'failed');

              // Vehicles repeat MISSION_CURRENT several times a second. Rebuild the mission only when the active item
              // actually changes: a new array re-renders the map and rewrites the whole mission to localStorage.
              const currentChanged = state.missionWaypoints.some((w) => w.current !== (w.seq === data.seq));
              return {
                currentWaypointSeq: data.seq,
                missionState: data.mission_state ?? 0,
                ...(currentChanged
                  ? { missionWaypoints: state.missionWaypoints.map((w) => ({ ...w, current: w.seq === data.seq })) }
                  : {}),
                ...(isMatchingNavFeedback
                  ? {
                      commandFeedback: {
                        ...feedback,
                        status: 'accepted',
                        result: 0,
                        resultText: 'ACCEPTED',
                        reason: undefined,
                      },
                    }
                  : {}),
              };
            }

            case MAVLINK_MSG_ID.MISSION_ITEM_REACHED: {
              return {
                lastReachedWaypointSeq: data.seq,
                lastReachedAt: now,
                missionItemReachedSeen: true,
              };
            }

            case MAVLINK_MSG_ID.HOME_POSITION: {
              if (data.latitude === 0 && data.longitude === 0) {
                return state;
              }
              const hasPos = state.position.lat !== 0 || state.position.lon !== 0;
              const distBrg = hasPos
                ? computeDistanceAndBearing(state.position.lat, state.position.lon, data.latitude, data.longitude)
                : null;
              return {
                homePosition: {
                  lat: data.latitude,
                  lon: data.longitude,
                  alt: data.altitude ?? 0,
                  distanceM: distBrg ? distBrg.distanceM : null,
                  bearingDeg: distBrg ? distBrg.bearingDeg : null,
                  source: 'home_msg',
                },
                homeFromVehicle: true,
              };
            }

            case MAVLINK_MSG_ID.COMMAND_ACK: {
              // An ACK for another ground station's command (a GCS with another system ID on this link): not ours.
              const gcsSys = mavlinkConnection.getEncoder().getSystemId();
              if (data.target_system !== 0 && data.target_system !== gcsSys) return state;
              let matchedPending: PendingCommand | undefined;
              const pendingList = pendingCommands.get(data.command);
              // Only the component the command went to answers it: a gimbal or camera ACKing the same command ID
              // isn't the autopilot's answer.
              const at = pendingList ? matchPendingAck(pendingList, packet) : -1;
              // MAV_RESULT_IN_PROGRESS is not the answer: the command stays pending (with a longer wait) until the
              // final ACCEPTED / FAILED / … ACK arrives.
              const inProgress = data.result === 5;
              if (pendingList && at >= 0) {
                if (inProgress) {
                  matchedPending = pendingList[at];
                  clearTimeout(matchedPending.timer);
                  matchedPending.timer = setTimeout(matchedPending.onTimeout, IN_PROGRESS_TIMEOUT_MS);
                } else {
                  matchedPending = pendingList.splice(at, 1)[0];
                  clearTimeout(matchedPending.timer);
                  if (pendingList.length === 0) {
                    pendingCommands.delete(data.command);
                  }
                }
              }
              const cmdName = getMavCmdName(data.command);
              const resultText = COMMAND_ACK_RESULTS[data.result] ?? `CODE_${data.result}`;
              const isError = data.result !== 0 && data.result !== 5; // not ACCEPTED or IN_PROGRESS
              const isHousekeeping =
                data.command === MAV_CMD.SET_MESSAGE_INTERVAL ||
                data.command === MAV_CMD.REQUEST_MESSAGE ||
                data.command === MAV_CMD.REQUEST_AUTOPILOT_CAPABILITIES ||
                data.command === MAV_CMD.DO_SEND_BANNER;

              let reason: string | undefined;
              if (isError && lastRecentExplanatoryStatus && now - lastRecentExplanatoryStatus.time <= 600) {
                reason = lastRecentExplanatoryStatus.text;
              }

              const ackInfo: CommandAckInfo = {
                command: data.command,
                result: data.result,
                resultText,
                reason,
                time: now,
              };

              if (matchedPending?.resolve && !inProgress) {
                matchedPending.resolve(ackInfo);
              }

              const isUserTracked = Boolean(matchedPending?.label);
              const ackMsg =
                isError && (!isHousekeeping || isUserTracked)
                  ? {
                      severity: data.result === 1 ? 4 : 3, // WARNING or ERROR
                      severityLabel: data.result === 1 ? 'WARNING' : 'ERROR',
                      text: `CMD ${cmdName}: ${resultText}${data.result_param2 ? ` (${data.result_param2})` : ''}${reason ? ` — ${reason}` : ''}`,
                    }
                  : null;

              // Another component answering a command ID we're still waiting on (a gimbal): the operator's feedback
              // stays on the pending command.
              const foreign = !matchedPending && Boolean(pendingList?.length);
              const shouldUpdateFeedback = !foreign && (!isHousekeeping || Boolean(matchedPending?.label));
              const updatedFeedback: CommandFeedbackInfo | undefined = shouldUpdateFeedback
                ? {
                    id: matchedPending?.id ?? nextPendingId++,
                    command: data.command,
                    cmdName,
                    label: matchedPending?.label ?? cmdName,
                    targetKey: matchedPending?.targetKey,
                    status: isError ? 'denied' : inProgress ? 'pending' : 'accepted',
                    result: data.result,
                    resultText,
                    reason,
                    time: now,
                  }
                : state.commandFeedback;

              return {
                lastCommandAck: ackInfo,
                ...(shouldUpdateFeedback ? { commandFeedback: updatedFeedback } : {}),
                ...(ackMsg ? { statusMessages: appendStatusMessage(state.statusMessages, ackMsg, now) } : {}),
              };
            }

            default:
              return state;
          }
        });
      } finally {
        packetUpdate = false;
      }
    },
  }))
);

// Wire up global packet listener
mavlinkConnection.onPacket((packet) => {
  useTelemetryStore.getState().processPacket(packet);
});

// Automatic command timeout tracking (5s timeout for commands missing COMMAND_ACK)
interface PendingCommand {
  id: number;
  commandId: number;
  cmdName: string;
  label?: string;
  targetKey?: string;
  sentAt: number;
  /** Who the command went to (its target_system / target_component; 0: any). Only their ACK answers it. */
  targetSys: number;
  targetComp: number;
  timer: any;
  /** What happens when no final ACK arrives; re-armed (longer) after a MAV_RESULT_IN_PROGRESS ACK. */
  onTimeout: () => void;
  resolve?: (ack: CommandAckInfo) => void;
}
/** After MAV_RESULT_IN_PROGRESS, how long to keep waiting for the final ACK. */
const IN_PROGRESS_TIMEOUT_MS = 30_000;
let nextPendingId = 1;
const pendingCommands = new Map<number, PendingCommand[]>();
let lastRecentExplanatoryStatus: { text: string; time: number } | null = null;
/**
 * What sendTrackedCommand knows of a packet it sends (label, where its feedback shows, who waits on its ACK), for the
 * send listener below, which sees the same packet. Keyed by the packet: nothing lingers for another send to pick up.
 */
const trackedSendMeta = new WeakMap<
  Uint8Array,
  { label?: string; targetKey?: string; resolve?: (ack: CommandAckInfo) => void }
>();

/** The pending command an ACK answers: the first one sent to the component that answered (0: to any). */
export function matchPendingAck<T extends { targetSys: number; targetComp: number }>(
  list: T[],
  from: { systemId: number; componentId: number }
): number {
  return list.findIndex(
    (p) =>
      (p.targetSys === 0 || p.targetSys === from.systemId) && (p.targetComp === 0 || p.targetComp === from.componentId)
  );
}

/** Settle every command still waiting for its ACK as not sent (the link went, or the vehicle was switched). */
function settlePendingCommands(now: number) {
  for (const [cmdId, list] of pendingCommands.entries()) {
    for (const item of list) {
      clearTimeout(item.timer);
      if (item.resolve) {
        item.resolve({
          command: cmdId,
          result: -2,
          resultText: 'NOT_SENT',
          time: now,
        });
      }
    }
  }
  pendingCommands.clear();
}

/**
 * What the store knew at start, for the fields that describe a vehicle: a switch to another vehicle puts them back,
 * so nothing of the old one (position, mission, parameters, home, firmware, trace) shows as the new one's.
 */
const VEHICLE_FIELDS = [
  'heartbeat',
  'attitude',
  'imu',
  'position',
  'gps',
  'battery',
  'batteries',
  'vfr',
  'sysStatus',
  'fenceStatus',
  'rc',
  'servo',
  'navController',
  'wind',
  'vibration',
  'ekf',
  'rangefinder',
  'rpm',
  'esc',
  'extendedState',
  'power',
  'pressure',
  'homePosition',
  'homeFromVehicle',
  'rallySupport',
  'firmwareVersion',
  'firmwareRaw',
  'parameters',
  'currentWaypointSeq',
  'lastReachedWaypointSeq',
  'lastReachedAt',
  'missionItemReachedSeen',
  'manualWaypointJump',
  'lastCommandAck',
  'armedStartedAt',
  'accumulatedArmedMs',
  'missionState',
  'gps2',
] as const satisfies readonly (keyof TelemetryState)[];
const initialVehicleState = (() => {
  const st = useTelemetryStore.getState();
  const snapshot = Object.fromEntries(VEHICLE_FIELDS.map((k) => [k, st[k]])) as Pick<
    TelemetryState,
    (typeof VEHICLE_FIELDS)[number]
  >;
  // At start, home may come from the saved mission's item 0 (offline planning). A switched-to vehicle or a replay
  // (both empty the mission) has no home until it gives one: not the saved mission's.
  return {
    ...snapshot,
    homePosition: { lat: 0, lon: 0, alt: 0, distanceM: null, bearingDeg: null, source: 'none' as const },
    homeFromVehicle: false,
  };
})();

/**
 * The saved mission, fence, rally points and home back in the store, as when the app starts (after a replay, which
 * showed the log's and saved none of it).
 */
export function restoreSavedNav(): void {
  const nav = loadInitialNavCache();
  const wp0 = nav.missionWaypoints?.find((w) => w.seq === 0 && (w.lat !== 0 || w.lon !== 0));
  useTelemetryStore.setState({
    missionWaypoints: nav.missionWaypoints ?? [],
    fencePoints: nav.fencePoints ?? [],
    rallyPoints: nav.rallyPoints ?? [],
    homePosition: wp0
      ? { lat: wp0.lat, lon: wp0.lon, alt: wp0.alt, distanceM: null, bearingDeg: null, source: 'wp0' }
      : { lat: 0, lon: 0, alt: 0, distanceM: null, bearingDeg: null, source: 'none' },
    lastKnownHome: validHome(nav.home),
    homeFromVehicle: false,
  });
}

/**
 * Everything learned about a vehicle dropped, as before the first connection: values, mission, trace, messages and
 * pending commands. A replay starts (or starts over, or stops) with this, so nothing from a live vehicle or another
 * point in the log is mixed in.
 */
export function resetVehicleState(): void {
  lastVersionPollTime = 0;
  versionPollAttempts = 0;
  lastRecentExplanatoryStatus = null;
  settlePendingCommands(Date.now());
  useTelemetryStore.setState((state) => ({
    ...initialVehicleState,
    missionWaypoints: [],
    fencePoints: [],
    rallyPoints: [],
    flightTrace: [],
    traceVersion: state.traceVersion + 1,
    traceResets: state.traceResets + 1,
    statusMessages: [],
    commandFeedback: undefined,
    armedStartedAt: null,
    accumulatedArmedMs: 0,
  }));
}

onActiveVehicleChange((to, from) => {
  const now = Date.now();
  lastVersionPollTime = 0;
  versionPollAttempts = 0;
  settlePendingCommands(now);
  // Stream rates are asked of the new vehicle now (not after its next heartbeat: the request would go to the old one).
  const compId = useVehicleRosterStore.getState().vehicles[to]?.compId ?? 1;
  messageRateManager.setTarget(to, compId);
  lastRecentExplanatoryStatus = null;
  useTelemetryStore.setState((state) => ({
    ...initialVehicleState,
    // The new vehicle's ID at once (not 0 until its next heartbeat): a command sent meanwhile goes to it, never to
    // the default system 1, which may be the old vehicle.
    heartbeat: { ...initialVehicleState.heartbeat, systemId: to, componentId: compId },
    missionWaypoints: [],
    fencePoints: [],
    rallyPoints: [],
    flightTrace: [],
    traceVersion: state.traceVersion + 1,
    traceResets: state.traceResets + 1,
    commandFeedback:
      state.commandFeedback?.status === 'pending'
        ? {
            ...state.commandFeedback,
            status: 'failed',
            result: -2,
            resultText: 'NOT_SENT',
            reason: 'Switched to another vehicle',
            time: now,
          }
        : state.commandFeedback,
    statusMessages: appendStatusMessage(
      state.statusMessages,
      {
        severity: 5,
        severityLabel: 'NOTICE',
        text: `Now commanding vehicle ${to}${from !== null ? ` (was ${from})` : ''}`,
      },
      now
    ),
  }));
});

// Reset vehicle heartbeat state when disconnected
mavlinkConnection.onStatus((status) => {
  if (status === 'disconnected') {
    lastVersionPollTime = 0;
    versionPollAttempts = 0;
    const now = Date.now();

    settlePendingCommands(now);

    const isManual = mavlinkConnection.isManualDisconnect;

    useTelemetryStore.setState((state) => ({
      firmwareVersion: null,
      firmwareRaw: undefined,
      // The next connection may be another vehicle.
      rallySupport: 'unknown',
      armedStartedAt: null,
      ...(isManual ? { hasConnectedInSession: false } : {}),
      commandFeedback:
        state.commandFeedback?.status === 'pending'
          ? {
              ...state.commandFeedback,
              status: 'failed',
              result: -2,
              resultText: 'NOT_SENT',
              reason: 'Connection disconnected',
              time: now,
            }
          : state.commandFeedback,
      heartbeat: {
        ...state.heartbeat,
        type: 0,
        autopilot: 0,
        modeName: 'DISCONNECTED',
        isArmed: false,
        lastHeartbeatTime: 0,
      },
      // The next vehicle may be another: its flight state, battery monitors and ESCs start over (a QuadPlane's VTOL
      // state would otherwise make a fixed-wing plane look like a VTOL; an 8-ESC vehicle's count would stick).
      extendedState: { landedState: 0, vtolState: 0, lastUpdate: 0 },
      batteries: {},
      // The next vehicle's pack: a remaining % it doesn't report must not be the last vehicle's.
      battery: initialVehicleState.battery,
      esc: {
        voltage: escZeros(),
        current: escZeros(),
        totalCurrent: escZeros(),
        rpm: escZeros(),
        temperature: escZeros(),
        count: 4,
      },
    }));
  }
});

/** How recently a vehicle heartbeat must have arrived for a background request's timeout to be worth logging. */
const HOUSEKEEPING_VEHICLE_WINDOW_MS = 6000;

export function sendTrackedCommand(
  packet: Uint8Array,
  meta?: { label?: string; targetKey?: string }
): Promise<CommandAckInfo> {
  return new Promise<CommandAckInfo>((resolve) => {
    let cmdId = 0;
    let isCommand = false;
    if (packet.length >= 12 && packet[0] === 0xfd) {
      const payloadLen = packet[1];
      const msgId = packet[7] | (packet[8] << 8) | (packet[9] << 16);
      if (msgId === MAVLINK_MSG_ID.COMMAND_LONG || msgId === MAVLINK_MSG_ID.COMMAND_INT) {
        isCommand = true;
        const b0 = payloadLen > 28 && packet.length > 38 ? packet[38] : 0;
        const b1 = payloadLen > 29 && packet.length > 39 ? packet[39] : 0;
        cmdId = b0 | (b1 << 8);
      }
    }
    const cmdName = getMavCmdName(cmdId);
    // Only a COMMAND_LONG/INT gets an ACK to wait for (onSend below settles it): anything else would never resolve.
    if (!isCommand) {
      resolve({ command: 0, result: -2, resultText: 'NOT_A_COMMAND', time: Date.now() });
      return;
    }

    trackedSendMeta.set(packet, { label: meta?.label, targetKey: meta?.targetKey, resolve });
    let sent = false;
    try {
      sent = mavlinkConnection.send(packet);
    } catch {
      sent = false;
    } finally {
      if (!sent) trackedSendMeta.delete(packet);
    }

    if (!sent) {
      const now = Date.now();
      const notSentAck: CommandAckInfo = {
        command: cmdId,
        result: -2,
        resultText: 'NOT_SENT',
        time: now,
      };
      if (meta?.label || cmdId !== 0) {
        useTelemetryStore.setState({
          commandFeedback: {
            id: nextPendingId++,
            command: cmdId,
            cmdName,
            label: meta?.label ?? cmdName,
            targetKey: meta?.targetKey,
            status: 'failed',
            result: -2,
            resultText: 'NOT_SENT',
            reason: mavlinkConnection.isReplaying() ? REPLAY_READ_ONLY : 'Link disconnected (packet not sent)',
            time: now,
          },
        });
      }
      resolve(notSentAck);
    }
  });
}

mavlinkConnection.onSend((data) => {
  if (data.length >= 12 && data[0] === 0xfd) {
    const payloadLen = data[1];
    const msgId = data[7] | (data[8] << 8) | (data[9] << 16);
    if (msgId === MAVLINK_MSG_ID.COMMAND_LONG || msgId === MAVLINK_MSG_ID.COMMAND_INT) {
      // Command ID is at payload offset 28..29 (bytes 38..39 in packet); zero-pad safe if trimmed
      const b0 = payloadLen > 28 && data.length > 38 ? data[38] : 0;
      const b1 = payloadLen > 29 && data.length > 39 ? data[39] : 0;
      const cmdId = b0 | (b1 << 8);
      const cmdName = getMavCmdName(cmdId);
      const entryId = nextPendingId++;
      const meta = trackedSendMeta.get(data);
      trackedSendMeta.delete(data);
      // target_system / target_component: payload bytes 30 and 31 (COMMAND_LONG and COMMAND_INT alike).
      const targetSys = payloadLen > 30 && data.length > 40 ? data[40] : 0;
      const targetComp = payloadLen > 31 && data.length > 41 ? data[41] : 0;

      const isHousekeeping =
        cmdId === MAV_CMD.SET_MESSAGE_INTERVAL ||
        cmdId === MAV_CMD.REQUEST_MESSAGE ||
        cmdId === MAV_CMD.REQUEST_AUTOPILOT_CAPABILITIES ||
        cmdId === MAV_CMD.DO_SEND_BANNER;

      const sentNow = Date.now();
      if (!isHousekeeping || meta?.label) {
        useTelemetryStore.setState({
          commandFeedback: {
            id: entryId,
            command: cmdId,
            cmdName,
            label: meta?.label ?? cmdName,
            targetKey: meta?.targetKey,
            status: 'pending',
            time: sentNow,
          },
        });
      }

      const onTimeout = () => {
        const list = pendingCommands.get(cmdId);
        let timedOutEntry: PendingCommand | undefined;
        if (list) {
          const idx = list.findIndex((item) => item.id === entryId);
          if (idx >= 0) {
            timedOutEntry = list[idx];
            list.splice(idx, 1);
          }
          if (list.length === 0) pendingCommands.delete(cmdId);
        }
        const now = Date.now();
        // A background request into a link with no vehicle on it (bridge up, autopilot off or out of range) is
        // expected to go unanswered; logging each one buries the console. Losing the vehicle is reported by the
        // heartbeat watchdog, not here, and commands the person sent are always reported.
        const hb = useTelemetryStore.getState().heartbeat;
        const vehicleHeard = hb.lastHeartbeatTime > 0 && now - hb.lastHeartbeatTime < HOUSEKEEPING_VEHICLE_WINDOW_MS;
        const logTimeout = !isHousekeeping || Boolean(timedOutEntry?.label) || vehicleHeard;
        const timeoutMsg = {
          severity: isHousekeeping ? 6 : 4, // INFO for background housekeeping, WARNING for user commands
          severityLabel: isHousekeeping ? 'INFO' : 'WARNING',
          text: `CMD ${cmdName}: NO ACK (TIMEOUT)`,
        };
        const timeoutAck: CommandAckInfo = {
          command: cmdId,
          result: -1,
          resultText: 'TIMEOUT',
          time: now,
        };
        if (timedOutEntry?.resolve) {
          timedOutEntry.resolve(timeoutAck);
        }
        useTelemetryStore.setState((s) => ({
          lastCommandAck: timeoutAck,
          ...(!isHousekeeping || timedOutEntry?.label
            ? {
                commandFeedback: {
                  id: entryId,
                  command: cmdId,
                  cmdName,
                  label: timedOutEntry?.label ?? cmdName,
                  targetKey: timedOutEntry?.targetKey,
                  status: 'timeout',
                  result: -1,
                  resultText: 'TIMEOUT',
                  reason: 'No COMMAND_ACK received from vehicle in time',
                  time: now,
                },
              }
            : {}),
          ...(logTimeout ? { statusMessages: appendStatusMessage(s.statusMessages, timeoutMsg, now) } : {}),
        }));
      };
      const timer = setTimeout(onTimeout, 5000);

      const list = pendingCommands.get(cmdId) ?? [];
      list.push({
        id: entryId,
        commandId: cmdId,
        cmdName,
        label: meta?.label,
        targetKey: meta?.targetKey,
        sentAt: sentNow,
        targetSys,
        targetComp,
        timer,
        onTimeout,
        resolve: meta?.resolve,
      });
      pendingCommands.set(cmdId, list);
    }
  }
});

// Auto-persist waypoints, fences, and rally points across page reloads
let lastWps: MissionWaypoint[] | null = null;
let lastFp: FencePoint[] | null = null;
let lastRp: RallyPoint[] | null = null;
/** Home as last seen here. Its distance and bearing change with every position update; only a move of home itself is
 *  worth a write. Plain fields, compared directly: this runs on every telemetry update. */
let lastHomeLat = NaN;
let lastHomeLon = NaN;
let lastHomeSource = '';
let lastHomeFromVehicle = false;
/** The home to save when the vehicle hasn't given one this session: the latest saved, starting with last session's. */
let savedHome: { lat: number; lon: number } | null = validHome(initialNav.home);

useTelemetryStore.subscribe((state) => {
  // A replayed log's mission, fence, rally points and home are the log's, not this vehicle's: never saved (and the
  // replay's start and stop, which empty them, don't erase what is saved). restoreSavedNav() brings them back after.
  if (mavlinkConnection.isReplaying()) return;
  const h = state.homePosition;
  const homeSame =
    h.lat === lastHomeLat &&
    h.lon === lastHomeLon &&
    h.source === lastHomeSource &&
    state.homeFromVehicle === lastHomeFromVehicle;
  if (state.missionWaypoints === lastWps && state.fencePoints === lastFp && state.rallyPoints === lastRp && homeSame) {
    return;
  }
  lastWps = state.missionWaypoints;
  lastFp = state.fencePoints;
  lastRp = state.rallyPoints;
  lastHomeLat = h.lat;
  lastHomeLon = h.lon;
  lastHomeSource = h.source;
  lastHomeFromVehicle = state.homeFromVehicle;

  // A mission download changes the list once per item; write the cache once it settles, not per item (each
  // write serializes the whole mission into localStorage).
  if (navSaveTimer) clearTimeout(navSaveTimer);
  navSaveTimer = setTimeout(flushNavCache, 400);
});

let navSaveTimer: ReturnType<typeof setTimeout> | null = null;
function flushNavCache() {
  navSaveTimer = null;
  // A save due from before a replay started would write the log's state.
  if (mavlinkConnection.isReplaying()) return;
  const state = useTelemetryStore.getState();
  // A home the vehicle gave this session; otherwise keep the latest saved one. A home that only came from the cached
  // mission's item 0 never replaces it (it may be an old mission), and a session with no vehicle keeps it.
  const live = state.homeFromVehicle && state.homePosition.source !== 'none' ? validHome(state.homePosition) : null;
  if (live) savedHome = live;
  const home = savedHome ?? undefined;
  saveNavCache({
    missionWaypoints: state.missionWaypoints,
    fencePoints: state.fencePoints,
    rallyPoints: state.rallyPoints,
    home,
  });
}
// Don't lose a pending write when the page closes.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (navSaveTimer) {
      clearTimeout(navSaveTimer);
      flushNavCache();
    }
  });
}

/**
 * Take home from a downloaded mission's item 0, as the MISSION_ITEM_INT handler does for a streamed download: a
 * MAVFTP download (mission.dat, whose item 0 ArduPilot fills with its current home) never passes through that
 * handler. Never overrides a home from HOME_POSITION.
 */
export function applyHomeFromMissionItem0(waypoints: MissionWaypoint[]): void {
  const wp0 = waypoints.find((w) => w.seq === 0);
  if (!wp0 || !validHome({ lat: wp0.lat, lon: wp0.lon })) return;
  useTelemetryStore.setState((state) => {
    if (state.homePosition.source === 'home_msg') return {};
    const hasPos = state.position.lat !== 0 || state.position.lon !== 0;
    const distBrg = hasPos ? computeDistanceAndBearing(state.position.lat, state.position.lon, wp0.lat, wp0.lon) : null;
    return {
      homePosition: {
        lat: wp0.lat,
        lon: wp0.lon,
        alt: wp0.alt,
        distanceM: distBrg ? distBrg.distanceM : null,
        bearingDeg: distBrg ? distBrg.bearingDeg : null,
        source: 'wp0',
      },
      homeFromVehicle: true,
    };
  });
}

/**
 * Commands the autopilot to navigate immediately to a specified waypoint sequence.
 * Sends MAVLink MISSION_SET_CURRENT (Msg 41) and tracked MAV_CMD_DO_SET_MISSION_CURRENT (324).
 */
/**
 * Make `seq` the active mission item. `onAck` receives the vehicle's answer to the accompanying
 * DO_SET_MISSION_CURRENT (or a NOT_SENT result when the link is down).
 */
export async function setMissionCurrentWaypoint(seq: number, onAck?: (ack: CommandAckInfo) => void): Promise<boolean> {
  const hb = useTelemetryStore.getState().heartbeat;
  const sysId = hb.systemId > 0 ? hb.systemId : 1;
  const compId = hb.componentId > 0 ? hb.componentId : 1;

  const encoder = mavlinkConnection.getEncoder();
  const pkt = encoder.createMissionSetCurrent(sysId, compId, seq);
  const sent = mavlinkConnection.send(pkt);

  if (sent) {
    // Optimistically set current waypoint in store for responsive UI feedback (only when it went out: no link, or a
    // replay, and the vehicle's current waypoint is what it was)
    useTelemetryStore.setState((s) => ({
      manualWaypointJump: { seq, time: Date.now() },
      currentWaypointSeq: seq,
      missionWaypoints: s.missionWaypoints.map((w) => ({
        ...w,
        current: w.seq === seq,
      })),
    }));

    // Also send tracked MAV_CMD_DO_SET_MISSION_CURRENT (224) for command confirmation toast
    const cmdPkt = encoder.createCommandLong(sysId, compId, MAV_CMD.DO_SET_MISSION_CURRENT, [seq, 0, 0, 0, 0, 0, 0]);
    sendTrackedCommand(cmdPkt, {
      label: `Nav to WP ${seq}`,
      targetKey: `action:wp:${seq}`,
    })
      .then((ack) => onAck?.(ack))
      .catch(() => {});
  } else {
    onAck?.({ command: MAV_CMD.DO_SET_MISSION_CURRENT, result: -2, resultText: 'NOT_SENT', time: Date.now() });
  }

  return sent;
}
