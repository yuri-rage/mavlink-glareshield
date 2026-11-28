// Profile UI state shared by the header's profile menu, the auto switch and the app: whether Profiles & Backup is
// open, and the notice an automatic switch leaves (with what to undo it to).

import { create } from 'zustand';

export interface ProfileSwitchNotice {
  /** The profile switched from (Undo goes back to it). */
  fromId: string;
  toName: string;
  /** The vehicle that set it off, e.g. "Rover 2". */
  vehicle: string;
  at: number;
}

interface ProfileUiState {
  managerOpen: boolean;
  notice: ProfileSwitchNotice | null;
}

export const useProfileUi = create<ProfileUiState>(() => ({ managerOpen: false, notice: null }));

export const openProfileManager = () => useProfileUi.setState({ managerOpen: true });
export const closeProfileManager = () => useProfileUi.setState({ managerOpen: false });
export const dismissProfileNotice = () => useProfileUi.setState({ notice: null });
