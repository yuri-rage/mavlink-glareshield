// What makes closing or reloading the app worth a question (leaveGuard.ts): the vehicle armed on a live link, or a
// mission on its way to it. (Unsaved plan edits are the map's: MapWidget.tsx.)

import { useEffect, useState } from 'react';

import { heartbeatLiveMs } from '../mavlink/replayClock';
import { useConnectionStore } from '../store/connectionStore';
import { useMissionPlanStore } from '../store/missionPlanStore';
import { useReplayStore } from '../store/replayStore';
import { useTelemetryStore } from '../store/telemetryStore';
import { holdLeave } from './leaveGuard';

export function useLeaveGuards() {
  const armed = useTelemetryStore((s) => s.heartbeat.isArmed);
  const connected = useConnectionStore((s) => s.status === 'connected');
  const replaying = useReplayStore((s) => s.active);
  const uploading = useMissionPlanStore((s) => s.uploading);
  // Heard lately: a UDP link stays open when the vehicle is switched off, and its last word may have been "armed".
  // Read on a 1 s clock, not subscribed: this runs in App, and a heartbeat shouldn't re-render the whole app.
  const [heard, setHeard] = useState(false);
  useEffect(() => {
    const check = () => {
      const t = useTelemetryStore.getState().heartbeat.lastHeartbeatTime;
      setHeard(t > 0 && Date.now() - t <= heartbeatLiveMs());
    };
    check();
    const timer = setInterval(check, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!armed || !connected || replaying || !heard) return;
    return holdLeave('The vehicle is armed. Closing drops its link; it carries on under its failsafe settings.');
  }, [armed, connected, replaying, heard]);

  useEffect(() => {
    if (!uploading) return;
    return holdLeave('A mission is uploading. Stopping now can leave the vehicle with part of it.');
  }, [uploading]);
}
