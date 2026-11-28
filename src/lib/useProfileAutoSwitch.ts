// Switches the dashboard to the profile linked to the selected vehicle (profileLibrary's pickProfileFor) when that
// vehicle changes: the first heartbeat after starting or connecting, another vehicle picked on a shared link, a
// different vehicle on the same system ID. Only on such a change, so a profile switched by hand stays until the
// vehicle changes again, and never in Edit Mode (an arrangement under way isn't swapped out). A switch leaves a
// notice with Undo (ProfileSwitcher).

import { useEffect } from 'react';

import { getVehicleCategory, getVehicleCategoryLabel } from '../mavlink/messages';
import { useDashboardStore } from '../store/dashboardStore';
import { useProfileUi } from '../store/profileUiStore';
import { useTelemetryStore } from '../store/telemetryStore';
import { pickProfileFor } from './profileLibrary';

export function useProfileAutoSwitch() {
  useEffect(() => {
    let last: string | null = null;
    const check = () => {
      const hb = useTelemetryStore.getState().heartbeat;
      if (!hb || !(hb.lastHeartbeatTime > 0)) return;
      const category = getVehicleCategory(hb.type);
      const key = `${hb.systemId}:${category}`;
      if (key === last) return;
      last = key;
      const dash = useDashboardStore.getState();
      if (dash.isEditing) return;
      const pick = pickProfileFor(dash.library.entries, { systemId: hb.systemId, category });
      if (!pick || pick.id === dash.library.activeId) return;
      const fromId = dash.library.activeId;
      dash.switchProfile(pick.id);
      useProfileUi.setState({
        notice: {
          fromId,
          toName: pick.profile.name,
          vehicle: `${getVehicleCategoryLabel(hb.type)} ${hb.systemId}`,
          at: Date.now(),
        },
      });
    };
    check();
    return useTelemetryStore.subscribe(check);
  }, []);
}
