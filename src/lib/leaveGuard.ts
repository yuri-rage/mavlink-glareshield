// Closing or reloading the page while something is at stake (the vehicle armed, a mission upload, unsaved plan
// edits) asks first. Each holder says why; while any reason is held the page answers beforeunload, so a browser shows
// its own "Leave site?" prompt. The desktop app takes the reasons instead and asks itself, naming them, before its
// window closes or reloads (desktop/main.ts): Electron cancels a close that beforeunload holds without asking
// anyone, and answering that needs a dialog that blocks the process every link runs in.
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
  const desktop = desktopApi();
  // The desktop app asks itself (it knows the reasons); beforeunload there would need a dialog that blocks its links.
  if (desktop?.window.setLeaveReasons) {
    desktop.window.setLeaveReasons([...new Set(reasons.values())]);
    return;
  }
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (reasons.size) window.addEventListener('beforeunload', onBeforeUnload);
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
