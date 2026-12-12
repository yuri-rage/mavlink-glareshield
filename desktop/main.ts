// Glareshield desktop (Electron): the web app in a window, plus what a browser can't do (src/desktop/api.ts).
//
// - The built app (dist/) is served from app://glareshield/, a standard, secure scheme, so the service worker (offline
//   map tiles) and the rest of the app behave as on the web. The web deploy's Content-Security-Policy (dist/_headers)
//   is applied to it here too.
// - UDP (listen; reply to the vehicles heard on it, as Mission Planner does), TCP client and serial (by path) links,
//   for the page over IPC.
// - The page's own Web Serial is left only to the RTK widget's base station (with the page's own port list).
// - NTRIP: the caster reached from here (desktop/ntripClient.ts), its RTCM stream passed to the page.
// - Updates from GitHub Releases (AppImage, NSIS installer), when packaged.

import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, dialog, net as electronNet, ipcMain, protocol, screen, session, shell } from 'electron';
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater';

import { ensureCert, lanAddresses } from './bridgeCert';
import { BridgeServer, newToken } from './bridgeServer';
import { NtripStreams } from './ntripStreams';
import { SettingsFile } from './settings';
import { hasVehicleHeartbeat, UDP_VEHICLE_TIMEOUT_MS } from './udpVehicles';

const SCHEME = 'app';
const HOST = 'glareshield';
const ORIGIN = `${SCHEME}://${HOST}`;
const DIST = path.join(__dirname, '..', '..', 'dist');

/** Whether a URL is this app's page (exactly app://glareshield; not a lookalike such as app://glareshield.evil). */
function isAppUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === `${SCHEME}:` && url.host === HOST;
  } catch {
    return false;
  }
}

/** Permissions the page may use (as on the web, Permissions-Policy: camera and microphone stay off). */
const ALLOWED_PERMISSIONS = new Set(['geolocation', 'serial', 'clipboard-sanitized-write', 'fullscreen']);

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      allowServiceWorkers: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
]);

/** The headers dist/_headers gives every path (/*): the CSP and the rest of the web deploy's. */
function siteHeaders(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const lines = fs.readFileSync(path.join(DIST, '_headers'), 'utf8').split('\n');
    for (let i = lines.indexOf('/*') + 1; i > 0 && i < lines.length && lines[i].startsWith('  '); i++) {
      const at = lines[i].indexOf(':');
      if (at > 0) out[lines[i].slice(0, at).trim()] = lines[i].slice(at + 1).trim();
    }
  } catch {
    /* no headers file: serve without */
  }
  return out;
}

function serveApp() {
  const headers = siteHeaders();
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response('Not found', { status: 404 });
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    let file = path.resolve(DIST, rel);
    // Nothing outside dist/ (not even a sibling such as dist-extra/); an unknown path is the app (as the web host's
    // SPA fallback).
    const inside = path.relative(DIST, file);
    if (inside.startsWith('..') || path.isAbsolute(inside) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      rel = 'index.html';
      file = path.join(DIST, rel);
    }
    // A proper file URL (Windows drive letters and backslashes, # or % in a path).
    const res = await electronNet.fetch(pathToFileURL(file).href);
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(headers)) h.set(k, v);
    if (rel.endsWith('.webmanifest')) h.set('Content-Type', 'application/manifest+json');
    return new Response(res.body, { status: res.status, headers: h });
  });
}

// ---- Links -------------------------------------------------------------------------------------------------------

interface Link {
  send(data: Uint8Array): void;
  /** Resolves once the OS has released the socket or port (a reconnect can then open it again at once). */
  close(): Promise<void>;
}
const links = new Map<string, Link>();
let nextLinkId = 1;
/**
 * Bumped when every link is closed (the page reloaded, crashed or closed): an open still under way then (a serial port
 * opening, a TCP connect, a UDP bind) finishes into an older generation, and closes what it opened instead of keeping
 * it for a page that no longer knows its ID.
 */
let linkGeneration = 0;

/** Packets waiting for a serial port: past this a port that stops draining drops new ones (as bridge.py). */
const SERIAL_QUEUE_MAX = 500;
/** Bytes waiting on a TCP link beyond which new packets are dropped (far more than a draining link ever holds). */
const TCP_QUEUE_MAX_BYTES = 256 * 1024;

function openLink(win: BrowserWindow, config: any): Promise<string> {
  const id = `link-${nextLinkId++}`;
  const generation = linkGeneration;
  const emitData = (data: Uint8Array) => {
    if (!win.isDestroyed()) win.webContents.send('link:data', id, data);
    // Devices paired with this computer's bridge hear the vehicle too.
    bridge?.broadcast(data);
  };
  const emitClosed = (reason: string) => {
    if (!links.has(id)) return;
    links.delete(id);
    if (!win.isDestroyed()) win.webContents.send('link:closed', id, reason);
  };
  /** Keep the opened link, unless the page that asked for it is gone: then close it. */
  const keep = async (link: Link): Promise<string> => {
    if (generation !== linkGeneration || win.isDestroyed()) {
      await link.close();
      throw new Error('The page reloaded before the link opened');
    }
    links.set(id, link);
    return id;
  };

  if (config?.kind === 'udp') {
    const port = Number(config.port);
    if (!(port > 0 && port < 65536)) return Promise.reject(new Error(`Not a UDP port: ${config.port}`));
    return new Promise<Link>((resolve, reject) => {
      // Not shared (no reuseAddr): another program on the port (Mission Planner) is a clear "in use", rather than the
      // two splitting the traffic.
      const sock = dgram.createSocket({ type: 'udp4' });
      // Where our packets go: every endpoint a vehicle's heartbeat came from lately (several vehicles on one port);
      // until one is heard, whoever last sent. Another program's packets on the port don't redirect them.
      const vehicles = new Map<string, { address: string; port: number; at: number }>();
      let lastSender: { address: string; port: number } | null = null;
      sock.on('message', (msg, rinfo) => {
        const ep = { address: rinfo.address, port: rinfo.port };
        if (hasVehicleHeartbeat(msg)) vehicles.set(`${ep.address}:${ep.port}`, { ...ep, at: Date.now() });
        lastSender = ep;
        emitData(new Uint8Array(msg));
      });
      const targets = () => {
        const now = Date.now();
        // Gone quiet: forgotten (endpoints that come and go don't pile up).
        for (const [k, v] of vehicles) if (now - v.at >= UDP_VEHICLE_TIMEOUT_MS) vehicles.delete(k);
        return vehicles.size ? [...vehicles.values()] : lastSender ? [lastSender] : [];
      };
      let closing: Promise<void> | null = null;
      const close = () =>
        (closing ??= new Promise<void>((res) => {
          try {
            sock.close(() => res());
          } catch {
            res(); // already closed
          }
        }));
      sock.once('error', (e: NodeJS.ErrnoException) => {
        void close();
        reject(
          new Error(
            e.code === 'EADDRINUSE'
              ? `UDP port ${port} is in use by another program (Mission Planner, MAVProxy, another Glareshield).`
              : `UDP port ${port}: ${e.message}`
          )
        );
      });
      sock.bind(port, '0.0.0.0', () => {
        sock.removeAllListeners('error');
        sock.on('error', (e) => {
          emitClosed(`UDP error: ${e.message}`);
          void close();
        });
        resolve({
          send: (data) => {
            // A failed send (network unreachable for a moment) is dropped, not the end of the link.
            for (const t of targets()) sock.send(data, t.port, t.address, () => {});
          },
          close,
        });
      });
    }).then(keep);
  }

  if (config?.kind === 'tcp') {
    const port = Number(config.port);
    const host = String(config.host || '');
    if (!host || !(port > 0 && port < 65536)) return Promise.reject(new Error(`Not a TCP address: ${host}:${port}`));
    return new Promise<Link>((resolve, reject) => {
      const sock = net.createConnection({ host, port });
      sock.setNoDelay(true);
      sock.setTimeout(10_000);
      let open = false;
      const closed = new Promise<void>((res) => sock.once('close', () => res()));
      sock.once('connect', () => {
        open = true;
        sock.setTimeout(0);
        resolve({
          // A stalled socket (half-open, or a vehicle that stopped reading) would otherwise queue every packet in
          // memory: past a bound they're dropped, as a serial link's queue does.
          send: (data) => {
            if (!sock.destroyed && sock.writableLength < TCP_QUEUE_MAX_BYTES) sock.write(data);
          },
          close: () => {
            sock.destroy();
            return closed;
          },
        });
      });
      sock.once('timeout', () => sock.destroy(new Error('no answer in 10 s')));
      sock.on('data', (d: Buffer) => emitData(new Uint8Array(d)));
      sock.on('error', (e) => {
        if (!open) reject(new Error(`TCP ${host}:${port}: ${e.message}`));
        else emitClosed(`TCP error: ${e.message}`);
      });
      sock.on('close', () => emitClosed('The vehicle closed the TCP connection'));
    }).then(keep);
  }

  if (config?.kind === 'serial') {
    const portPath = String(config.path || '');
    const baudRate = Number(config.baudRate);
    if (!portPath) return Promise.reject(new Error('No serial port chosen'));
    if (!(Number.isFinite(baudRate) && baudRate > 0))
      return Promise.reject(new Error(`Not a baud rate: ${config.baudRate}`));
    return openSerial(portPath, Math.round(baudRate))
      .then(({ port }): Link => {
        let open = true;
        // One write at a time, in order (the binding's writes are promises), and a bounded queue.
        let writing: Promise<unknown> = Promise.resolve();
        let queued = 0;
        let closing: Promise<void> | null = null;
        const close = () => {
          open = false;
          return (closing ??= port.close().catch(() => {}));
        };
        const fail = (e: unknown) => {
          if (!open) return;
          void close();
          emitClosed(`Serial ${portPath}: ${e instanceof Error ? e.message : String(e)}`);
        };
        void (async () => {
          const buf = Buffer.alloc(4096);
          while (open) {
            try {
              const { bytesRead } = await port.read(buf, 0, buf.length);
              if (bytesRead > 0) emitData(new Uint8Array(buf.subarray(0, bytesRead)));
            } catch (e) {
              // Closed by us (canceled read), or the device went away (unplugged).
              if (open) fail(e);
              return;
            }
          }
        })();
        return {
          send: (data) => {
            if (!open || queued >= SERIAL_QUEUE_MAX) return;
            queued++;
            writing = writing
              .then(() => (open ? port.write(Buffer.from(data)) : undefined))
              .catch(fail)
              .finally(() => queued--);
          },
          close,
        };
      })
      .then(keep);
  }

  return Promise.reject(new Error('Unknown link kind'));
}

/** Close every link and caster stream (the page reloaded, crashed or closed: none of them are wanted any more). */
function closeAllLinks(): Promise<void> {
  linkGeneration++;
  const closing = [...links.values()].map((l) => l.close());
  links.clear();
  return Promise.all([...closing, ntripStreams?.closeAll()]).then(() => {});
}

// ---- Bridge (phones and tablets share this computer's link; desktop/bridgeServer.ts) ---------------------------

let bridge: BridgeServer | null = null;

interface BridgeStatus {
  enabled: boolean;
  port: number;
  listening: boolean;
  error: string | null;
  clients: number;
  /** This computer's LAN addresses, for the pairing link. */
  addresses: string[];
  token: string;
  /** The page's links this process opened (UDP, TCP, serial): what the bridge relays. */
  links: number;
}

function setupBridge(win: BrowserWindow) {
  const fromWin = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => e.sender === win.webContents;
  let error: string | null = null;
  const server = (bridge = new BridgeServer({
    // A device's MAVLink goes out on this computer's links (normally the one the page has open).
    toVehicle: (data) => {
      for (const l of links.values()) l.send(data);
    },
    onClients: () => sendStatus(),
    log: (line) => console.log(line),
  }));
  const status = (): BridgeStatus => {
    const b = settings().get().bridge;
    return {
      enabled: b.enabled,
      port: b.port,
      listening: server.listening,
      error,
      clients: server.clientCount,
      addresses: lanAddresses(),
      token: b.token,
      links: links.size,
    };
  };
  const sendStatus = () => !win.isDestroyed() && win.webContents.send('bridge:status', status());
  // Listening when it's on, with a token (made the first time), a certificate (made or reused) and the chosen port.
  const apply = async () => {
    let b = settings().get().bridge;
    error = null;
    if (!b.enabled) {
      await server.stop();
      sendStatus();
      return;
    }
    if (!b.token) b = settings().set({ bridge: { ...b, token: newToken() } }).bridge;
    try {
      const tls = await ensureCert(app.getPath('userData'));
      await server.start(b.port, b.token, tls);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    sendStatus();
  };
  let applying = Promise.resolve();
  const reapply = () => (applying = applying.then(apply, apply));
  ipcMain.handle('bridge:status', (e) => (fromWin(e) ? status() : null));
  ipcMain.handle('bridge:set', async (e, patch: unknown) => {
    if (!fromWin(e) || !patch || typeof patch !== 'object') return null;
    const p = patch as { enabled?: unknown; port?: unknown };
    const b = settings().get().bridge;
    settings().set({
      bridge: {
        ...b,
        ...(typeof p.enabled === 'boolean' ? { enabled: p.enabled } : {}),
        ...(typeof p.port === 'number' ? { port: p.port } : {}),
      },
    });
    await reapply();
    return status();
  });
  // A new token: every paired device must pair again (one that shouldn't have it is shut out).
  ipcMain.handle('bridge:new-token', async (e) => {
    if (!fromWin(e)) return null;
    settings().set({ bridge: { ...settings().get().bridge, token: newToken() } });
    await reapply();
    return status();
  });
  void reapply();
  // will-quit, not before-quit: a quit can still be called off while a window asks (leave reasons, setupWindow).
  app.on('will-quit', () => void server.stop());
}

// ---- NTRIP (the caster reached from here, no bridge) -------------------------------------------------------------

let ntripStreams: NtripStreams | null = null;

function setupNtrip(win: BrowserWindow) {
  const fromWin = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => e.sender === win.webContents;
  const streams = (ntripStreams = new NtripStreams((channel, id, value) => {
    if (!win.isDestroyed()) win.webContents.send(channel, id, value);
  }));
  // The page names the stream and listens on it first (the caster's first RTCM can come with its "200 OK").
  ipcMain.handle('ntrip:open', (e, id: unknown, request: unknown) => {
    if (!fromWin(e)) throw new Error('Not this window');
    return streams.open(id, request);
  });
  ipcMain.on('ntrip:gga', (e, id: unknown, sentence: unknown) => {
    if (fromWin(e)) streams.sendGga(id, sentence);
  });
  ipcMain.handle('ntrip:close', (e, id: unknown) => (fromWin(e) ? streams.close(id) : undefined));
}

function setupLinks(win: BrowserWindow) {
  const fromWin = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => e.sender === win.webContents;
  ipcMain.handle('link:open', (e, config) => {
    if (!fromWin(e)) throw new Error('Not this window');
    return openLink(win, config);
  });
  ipcMain.on('link:send', (e, id: unknown, data: unknown) => {
    if (!fromWin(e) || typeof id !== 'string' || !(data instanceof Uint8Array)) return;
    links.get(id)?.send(data);
  });
  // Answers once the port or socket is released, so the page's reconnect (it waits for this) can open it again.
  ipcMain.handle('link:close', async (e, id: unknown) => {
    if (!fromWin(e) || typeof id !== 'string') return;
    const l = links.get(id);
    links.delete(id);
    await l?.close();
  });
}

// ---- Serial (opened here by path, as UDP and TCP; the page's Web Serial only for the RTK widget) -----------------
//
// The link's serial port is opened in this process with @serialport/bindings-cpp (prebuilt for Linux and Windows),
// by its path (/dev/ttyACM0, COM5): after a replug or a restart it is found again by name, as in other ground
// stations. Settings › Link lists the ports in a dropdown. The page's own Web Serial (navigator.serial) is still used
// by the RTK widget's base station; Electron has no picker for it, so the page shows the list.

interface SerialListing {
  /** The port's path: /dev/ttyACM0, COM5. */
  path: string;
  label: string;
}

type Bindings = typeof import('@serialport/bindings-cpp');
let bindingsModule: Bindings | null = null;
function bindings(): Bindings {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    bindingsModule ??= require('@serialport/bindings-cpp') as Bindings;
  } catch (e) {
    // The native module itself didn't load (a missing system library): not a port problem.
    throw new Error(`Serial ports are unavailable: ${e instanceof Error ? e.message : String(e)}`);
  }
  return bindingsModule;
}

async function listSerialPorts(): Promise<SerialListing[]> {
  const ports = await bindings().autoDetect().list();
  const rank = (p: string) => (/ttyS\d/.test(p) ? 1 : 0); // built-in UARTs after USB devices
  return ports
    .map((p) => {
      const name = process.platform === 'win32' ? p.path : path.basename(p.path);
      // Linux: the /dev/serial/by-id name (usb-ArduPilot_Pixhawk6X_..._if00); elsewhere the manufacturer.
      const byId = p.pnpId
        ?.replace(/^usb-/, '')
        .replace(/-if\d+(-port\d+)?$/, '')
        .replace(/_/g, ' ');
      const what = process.platform === 'linux' ? byId : p.manufacturer;
      return { path: p.path, label: what ? `${name}: ${what}` : name };
    })
    .sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path, undefined, { numeric: true }));
}

/** Open a serial port; a refusal says what usually causes it. */
async function openSerial(portPath: string, baudRate: number) {
  const b = bindings();
  try {
    const port = await b.autoDetect().open({ path: portPath, baudRate });
    return { port };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/permission denied|EACCES/i.test(msg) && process.platform === 'linux') {
      throw new Error(
        `${portPath}: permission denied. Add your user to the dialout (or uucp) group, then log in again.`
      );
    }
    if (/access denied|busy|EBUSY|resource busy/i.test(msg)) {
      throw new Error(
        `${portPath} is in use by another program (Mission Planner, another app). Close it and connect again.`
      );
    }
    if (/no such file|ENOENT|file not found|cannot find the file/i.test(msg)) {
      throw new Error(`${portPath} isn't there: plug the radio or flight controller in, or refresh the port list.`);
    }
    throw new Error(`${portPath}: ${msg}`);
  }
}

/** The page's answer to the open Web Serial prompt (the RTK widget's), if one is waiting. */
let pendingSerialChoice: ((portId: string) => void) | null = null;

/** No answer is coming (a newer prompt, the page reloaded or crashed): the request gets "no port". */
function cancelSerialChoice() {
  pendingSerialChoice?.('');
  pendingSerialChoice = null;
}

function setupSerial(win: BrowserWindow) {
  ipcMain.handle('serial:list', (e) => {
    if (e.sender !== win.webContents) throw new Error('Not this window');
    return listSerialPorts();
  });
  // The RTK widget's Web Serial, with the page's own list as the picker.
  ipcMain.on('serial:choose', (e, portId: unknown) => {
    if (e.sender !== win.webContents) return;
    const answer = pendingSerialChoice;
    pendingSerialChoice = null;
    answer?.(typeof portId === 'string' ? portId : '');
  });
  // The open prompt's ports, kept so a device plugged in or out while it's open updates the page's list.
  let choicePorts: Electron.SerialPort[] = [];
  const sendChoices = () => {
    if (win.isDestroyed()) return;
    const ports = choicePorts.map((p) => ({
      portId: p.portId,
      label: [p.displayName || p.portName, p.portName && p.displayName ? `(${p.portName})` : '']
        .filter(Boolean)
        .join(' '),
    }));
    win.webContents.send('serial:choose-port', ports);
  };
  const session = win.webContents.session;
  session.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    cancelSerialChoice();
    pendingSerialChoice = callback;
    choicePorts = [...portList];
    sendChoices();
  });
  // Electron reports these while a select-serial-port prompt is open; after it's answered they're ignored.
  session.on('serial-port-added', (_event, port) => {
    if (!pendingSerialChoice || choicePorts.some((p) => p.portId === port.portId)) return;
    choicePorts = [...choicePorts, port];
    sendChoices();
  });
  session.on('serial-port-removed', (_event, port) => {
    if (!pendingSerialChoice) return;
    choicePorts = choicePorts.filter((p) => p.portId !== port.portId);
    sendChoices();
  });
}

// ---- Updates -----------------------------------------------------------------------------------------------------

function setupUpdates(win: BrowserWindow) {
  // The latest state, kept for a page that loads (or reloads) after it was sent: a downloaded update stays offered.
  let last: unknown = { kind: app.isPackaged ? 'idle' : 'unavailable' };
  const send = (state: unknown) => {
    last = state;
    if (!win.isDestroyed()) win.webContents.send('update:state', state);
  };
  ipcMain.handle('update:get', (e) => (e.sender === win.webContents ? last : null));
  let updater: AppUpdater | null = null;
  // Only a packaged build updates itself (and only the AppImage and the installer: electron-updater's targets).
  if (app.isPackaged) {
    // Loaded lazily: it reads the packaged app's update config.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    updater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
    updater.autoDownload = true;
    updater.on('checking-for-update', () => send({ kind: 'checking' }));
    updater.on('update-available', (i: UpdateInfo) => send({ kind: 'available', version: i.version }));
    updater.on('update-not-available', () => send({ kind: 'none' }));
    updater.on('download-progress', (p: ProgressInfo) => send({ kind: 'downloading', percent: Math.round(p.percent) }));
    updater.on('update-downloaded', (i: UpdateInfo) => send({ kind: 'ready', version: i.version }));
    updater.on('error', (e: Error) => send({ kind: 'error', message: e?.message ?? String(e) }));
    setTimeout(() => updater?.checkForUpdates().catch(() => {}), 5000);
  }
  ipcMain.on('update:check', (e) => {
    if (e.sender !== win.webContents) return;
    // Already downloaded: nothing to check.
    if ((last as { kind?: string }).kind === 'ready') return send(last);
    if (updater) updater.checkForUpdates().catch(() => {});
    else send({ kind: 'unavailable' });
  });
  // Restarting mid-flight is the person's choice: the page offers it only while disarmed.
  ipcMain.on('update:install', (e) => {
    if (e.sender === win.webContents) updater?.quitAndInstall();
  });
}

// ---- Linux: the AppImage's launcher entry and icon -----------------------------------------------------------------

/**
 * A bare AppImage installs nothing, and on Wayland a window's icon comes only from an installed .desktop entry
 * matching the app's ID (glareshield): without one the window and taskbar show a generic icon, and no launcher lists
 * the app. So the AppImage installs its own entry and icon in the user's data folder, pointing at wherever the
 * AppImage is now; rewritten only when that changes (it was moved, or a new version brought a new icon).
 */
function integrateAppImage() {
  const appImage = process.env.APPIMAGE;
  if (process.platform !== 'linux' || !appImage) return;
  try {
    const home = process.env.HOME ?? '';
    const data = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
    const iconDir = path.join(data, 'icons', 'hicolor', '512x512', 'apps');
    const iconFile = path.join(iconDir, 'glareshield.png');
    const icon = fs.readFileSync(path.join(DIST, 'logo-512.png'));
    if (!fs.existsSync(iconFile) || !fs.readFileSync(iconFile).equals(icon)) {
      fs.mkdirSync(iconDir, { recursive: true });
      fs.writeFileSync(iconFile, icon);
    }
    // A path needing Exec's two layers of escaping (quotes, backticks, $, backslashes) or with a line break is left
    // alone: rare, and a wrong entry is worse than none. % is doubled (a field code otherwise).
    if (/["`$\\\r\n]/.test(appImage)) return;
    const quoted = `"${appImage.replace(/%/g, '%%')}"`;
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Glareshield',
      'Comment=ArduPilot ground control',
      `Exec=${quoted} %U`,
      `TryExec=${appImage}`,
      'Icon=glareshield',
      'StartupWMClass=glareshield',
      'Terminal=false',
      'Categories=Science;',
      '',
    ].join('\n');
    const appsDir = path.join(data, 'applications');
    const entryFile = path.join(appsDir, 'glareshield.desktop');
    if (!fs.existsSync(entryFile) || fs.readFileSync(entryFile, 'utf8') !== entry) {
      fs.mkdirSync(appsDir, { recursive: true });
      fs.writeFileSync(entryFile, entry);
    }
  } catch (e) {
    console.warn('[desktop] Could not install the launcher entry:', e);
  }
}

// ---- Window ------------------------------------------------------------------------------------------------------

/** The desktop app's own settings (desktop/settings.ts), read before the window is made. */
let settingsFile: SettingsFile | null = null;
const settings = () => (settingsFile ??= new SettingsFile(path.join(app.getPath('userData'), 'desktop-settings.json')));

/**
 * The window's controls for a frameless window (the page draws its own auto-hiding title bar), and the settings the
 * page changes. The frame can't change on a live window: a change applies when the app restarts (Restart now).
 */
function setupWindow(win: BrowserWindow) {
  const fromWin = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => e.sender === win.webContents;
  ipcMain.on('window:minimize', (e) => fromWin(e) && win.minimize());
  ipcMain.on('window:toggle-maximize', (e) => {
    if (!fromWin(e)) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', (e) => fromWin(e) && win.close());
  ipcMain.handle('window:is-maximized', (e) => fromWin(e) && win.isMaximized());
  const maximized = () => !win.isDestroyed() && win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', maximized);
  win.on('unmaximize', maximized);
  ipcMain.handle('settings:get', (e) => (fromWin(e) ? settings().get() : null));
  ipcMain.handle('settings:set-frameless', (e, on: unknown) => {
    if (fromWin(e) && typeof on === 'boolean') settings().set({ frameless: on });
  });
  if (frameless(win)) watchTopEdge(win);
  // Closing or reloading while something is at stake (src/lib/leaveGuard.ts): the page sends why, and the question
  // is asked here, without blocking. Every link runs in this process: a synchronous dialog (or the page's
  // beforeunload, which needs one) would stop telemetry, the bridge and the page's heartbeats to the vehicle while
  // the operator reads it.
  let leaveReasons: string[] = [];
  let asking = false;
  let leaving = false; // told to go: the close (or quit) that follows isn't asked again
  let quitting = false; // the close is part of a quit (Ctrl+Q, restart, update): go on with that
  ipcMain.on('window:leave-reasons', (e, reasons: unknown) => {
    if (fromWin(e) && Array.isArray(reasons)) leaveReasons = reasons.filter((r) => typeof r === 'string').slice(0, 8);
  });
  // A page that reloads says again what it holds.
  win.webContents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details?.isMainFrame !== false && !details?.isSameDocument) leaveReasons = [];
  });
  const ask = async (what: 'close' | 'reload'): Promise<boolean> => {
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Glareshield',
        message: what === 'close' ? 'Close Glareshield anyway?' : 'Reload Glareshield anyway?',
        detail: leaveReasons.join('\n\n'),
        buttons: ['Stay', what === 'close' ? 'Close' : 'Reload'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    } finally {
      asking = false;
    }
  };
  app.on('before-quit', () => {
    quitting = true;
  });
  win.on('close', (e) => {
    if (leaving || !leaveReasons.length || win.isDestroyed()) return;
    e.preventDefault();
    const quit = quitting;
    quitting = false; // stopped here: a later close is a close, unless it's another quit
    if (asking) return;
    void ask('close').then((go) => {
      if (!go || win.isDestroyed()) return;
      leaving = true;
      if (quit) app.quit();
      else win.close();
    });
  });
  // Reload keys (the default menu's, which this event comes before): asked the same way.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !leaveReasons.length) return;
    const key = input.key.toLowerCase();
    const reload = key === 'f5' || ((input.control || input.meta) && key === 'r');
    if (!reload) return;
    e.preventDefault();
    if (asking) return;
    void ask('reload').then((go) => {
      if (go && !win.isDestroyed()) win.webContents.reload();
    });
  });
  ipcMain.on('app:relaunch', (e) => {
    if (!fromWin(e) || asking) return;
    // Asked before app.relaunch(): once called, any later quit would restart, even after Stay.
    void (leaveReasons.length ? ask('close') : Promise.resolve(true)).then((go) => {
      if (!go) return;
      leaving = true;
      app.relaunch();
      app.quit();
    });
  });
}

/** This window was made without a frame (its auto-hiding title bar is the page's). */
const framelessWindows = new WeakSet<BrowserWindow>();
const frameless = (win: BrowserWindow) => framelessWindows.has(win);

/** How close to the window's top edge (px) the cursor brings the auto-hiding title bar down. */
const TOP_EDGE_PX = 8;

/**
 * Tells the page when the cursor reaches the window's top edge, so the auto-hiding title bar comes down (TitleBar.tsx).
 * The page can't always see that itself: on Windows a frameless window keeps a resize border just inside its top
 * edge, where the system takes the pointer and the page gets no events; a maximized one may also start above the
 * screen. So the cursor's screen position is compared with the window's visible top edge (clamped to its display's
 * work area), a few times a second while the window is shown.
 */
function watchTopEdge(win: BrowserWindow) {
  let atTop = false;
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isVisible() || win.isMinimized()) return;
    const b = win.getBounds();
    const c = screen.getCursorScreenPoint();
    const top = Math.max(b.y, screen.getDisplayMatching(b).workArea.y);
    const now = c.x >= b.x && c.x < b.x + b.width && c.y >= top - 2 && c.y <= top + TOP_EDGE_PX;
    if (now && !atTop) win.webContents.send('window:pointer-at-top');
    atTop = now;
  }, 100);
  win.on('closed', () => clearInterval(timer));
}

function createWindow() {
  const frameless = settings().get().frameless;
  const win = new BrowserWindow({
    // Frameless: the page's own title bar slides over its top edge when the pointer reaches it (TitleBar.tsx).
    frame: !frameless,
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 480,
    backgroundColor: '#09090b',
    title: 'Glareshield',
    icon: path.join(DIST, 'logo-512.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--glareshield-version=${app.getVersion()}`,
        `--glareshield-frameless=${frameless ? 1 : 0}`,
      ],
    },
  });
  // The window is "Glareshield", not the page's title (written for a browser tab).
  win.on('page-title-updated', (e) => e.preventDefault());
  // Links out (docs, GitHub) open in the browser; the window stays on the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });
  if (frameless) framelessWindows.add(win);
  setupWindow(win);
  setupLinks(win);
  setupNtrip(win);
  setupBridge(win);
  setupSerial(win);
  setupUpdates(win);
  // The page reloading (Restore defaults, Ctrl+R), crashing or closing: its links and any open prompt go with it
  // (the ports are freed, and no frames go to link IDs nobody holds).
  win.webContents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details?.isMainFrame !== false && !details?.isSameDocument) {
      void closeAllLinks();
      cancelSerialChoice();
    }
  });
  win.webContents.on('render-process-gone', () => {
    void closeAllLinks();
    cancelSerialChoice();
  });
  void win.loadURL(`${ORIGIN}/`);
  win.on('closed', () => {
    void closeAllLinks();
    cancelSerialChoice();
  });
  return win;
}

/**
 * A termination signal (logout, shutdown, a process manager, Ctrl+C in a terminal) ends the app without the close
 * question: it comes from the system or a script, not from someone at the window to answer it, and Electron would
 * otherwise turn it into a quit that waits on the dialog. destroy() skips the close event; the window's 'closed'
 * still closes the links, and the last window going quits (the bridge stops on will-quit). Called once ready:
 * Chromium installs its own handlers for these signals during startup, and the last one installed gets the signal.
 */
function quitOnSignals() {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => {
      for (const w of BrowserWindow.getAllWindows()) w.destroy();
      app.quit();
    });
  }
}

// One window: a second launch focuses the first (two would fight over the UDP port).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let main: BrowserWindow | null = null;
  app.on('second-instance', () => {
    if (main) {
      if (main.isMinimized()) main.restore();
      main.focus();
    }
  });
  // Windows ties the running window (taskbar button, its icon, pinning) to the installed Start-menu shortcut by this
  // ID, which the installer gives the shortcut (electron-builder.yml appId); without it the two don't match.
  if (process.platform === 'win32') app.setAppUserModelId('com.yurirage.glareshield');
  void app.whenReady().then(() => {
    quitOnSignals();
    integrateAppImage();
    serveApp();
    // One policy for permission requests and checks: the app's own page gets the permissions it uses, nothing else
    // (camera and microphone stay off, as on the web). Serial devices: the RTK widget's Web Serial.
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((wc, permission, cb) =>
      cb(ALLOWED_PERMISSIONS.has(permission) && isAppUrl(wc.getURL()))
    );
    ses.setPermissionCheckHandler((_wc, permission, origin) => ALLOWED_PERMISSIONS.has(permission) && isAppUrl(origin));
    ses.setDevicePermissionHandler((details) => details.deviceType === 'serial' && isAppUrl(details.origin));
    main = createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
