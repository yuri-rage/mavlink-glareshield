// The header's profile menu: the profiles kept in this browser, to switch between in one click, and Manage
// profiles… (Profiles & Backup). Shown once there are two; with one there's nothing to switch to, and Profiles &
// Backup (Edit Mode) is where a second is made. Under it, the notice an automatic switch leaves (a profile linked to
// the vehicle that was just selected), with Undo.

import React, { useEffect } from 'react';

import { Layers, Settings2, Undo2, X } from 'lucide-react';

import { linkLabel } from '../../lib/profileLibrary';
import { useDashboardStore } from '../../store/dashboardStore';
import { dismissProfileNotice, openProfileManager, useProfileUi } from '../../store/profileUiStore';
import { HeaderMenu, MenuItem } from '../ui/HeaderMenu';

/** How long an automatic switch's notice stays. */
const NOTICE_MS = 8000;

export const ProfileSwitcher: React.FC = () => {
  const library = useDashboardStore((s) => s.library);
  const activeName = useDashboardStore((s) => s.profile.name);
  const switchProfile = useDashboardStore((s) => s.switchProfile);
  const notice = useProfileUi((s) => s.notice);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismissProfileNotice, Math.max(0, notice.at + NOTICE_MS - Date.now()));
    return () => clearTimeout(t);
  }, [notice]);

  if (library.entries.length < 2) return null;
  const canUndo = !!notice && library.entries.some((e) => e.id === notice.fromId);

  return (
    <div className="relative shrink-0">
      <HeaderMenu
        icon={<Layers className="h-3.5 w-3.5 text-sky-400" />}
        label={activeName}
        title="Dashboard profile"
        widthClass="w-64"
      >
        {(close) => (
          <>
            {library.entries.map((e) => {
              const active = e.id === library.activeId;
              return (
                <MenuItem
                  key={e.id}
                  checked={active}
                  // The active entry's name is the dashboard's (it may have been renamed since the library saved).
                  label={active ? activeName : e.profile.name}
                  detail={linkLabel(e.link) || undefined}
                  hint={e.link ? `Switched to when a ${linkLabel(e.link)} vehicle is selected` : undefined}
                  onClick={() => {
                    switchProfile(e.id);
                    dismissProfileNotice();
                    close();
                  }}
                />
              );
            })}
            <div className="my-1 border-t border-zinc-800" />
            <MenuItem
              icon={<Settings2 className="h-3.5 w-3.5" />}
              label="Manage profiles…"
              onClick={() => {
                close();
                openProfileManager();
              }}
            />
          </>
        )}
      </HeaderMenu>
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="absolute right-0 top-full z-[60] mt-1.5 flex w-max max-w-[18rem] items-center gap-2 rounded-lg border border-sky-600/60 bg-zinc-900/95 px-2.5 py-1.5 text-[11px] text-zinc-200 shadow-xl backdrop-blur-sm"
        >
          <Layers className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="min-w-0">
            Profile <b className="text-sky-200">{notice.toName}</b> for {notice.vehicle}
          </span>
          {canUndo && (
            <button
              type="button"
              onClick={() => {
                switchProfile(notice.fromId);
                dismissProfileNotice();
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-semibold text-sky-300 hover:bg-sky-500/15"
            >
              <Undo2 className="h-3 w-3" />
              Undo
            </button>
          )}
          <button
            type="button"
            onClick={dismissProfileNotice}
            className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Dismiss"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
};
