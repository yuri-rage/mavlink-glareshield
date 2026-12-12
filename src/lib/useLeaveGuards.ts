// What makes closing or reloading the app worth a question (leaveGuard.ts): the vehicle armed on a live link, or a
// mission on its way to it. (Unsaved plan edits are the map's: MapWidget.tsx.)

import { useEffect } from 'react';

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

  useEffect(() => {
    if (!armed || !connected || replaying) return;
    return holdLeave('The vehicle is armed. Closing drops its link; it carries on under its failsafe settings.');
  }, [armed, connected, replaying]);

  useEffect(() => {
    if (!uploading) return;
    return holdLeave('A mission is uploading. Stopping now can leave the vehicle with part of it.');
  }, [uploading]);
}
