// Closing or reloading the page while something is at stake (the vehicle armed, a mission upload, unsaved plan
// edits) asks first. Each holder says why; while any reason is held the page answers beforeunload, so a browser shows
// its own "Leave site?" prompt. The desktop app shows its own dialog instead, listing the reasons (desktop/main.ts,
// will-prevent-unload): Electron cancels a close that beforeunload holds without asking anyone.
//
// It asks, never refuses: leaving is the operator's call.

import { desktopApi } from '../desktop/api';

const reasons = new Map<number, string>();
let nextId = 1;

function onBeforeUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = '';
}

function update() {
  if (typeof window === 'undefined') return;
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (reasons.size) window.addEventListener('beforeunload', onBeforeUnload);
  desktopApi()?.window.setLeaveReasons?.([...new Set(reasons.values())]);
}

/** Ask before the page closes or reloads, for this reason (one line, shown in the desktop app's dialog). */
export function holdLeave(reason: string): () => void {
  const id = nextId++;
  reasons.set(id, reason);
  update();
  return () => {
    if (reasons.delete(id)) update();
  };
}

/** The reasons held now (tests). */
export function leaveReasons(): string[] {
  return [...reasons.values()];
}
