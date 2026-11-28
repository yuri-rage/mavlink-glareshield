// Profiles & Backup's list of profiles (src/lib/profileLibrary.ts): switch to one, rename it, link it to a vehicle
// (a kind of vehicle and/or a system ID), delete it, or keep the dashboard as it is under a new name.

import React, { useEffect, useState } from 'react';

import { Check, Copy, Trash2 } from 'lucide-react';

import { CATEGORY_LABELS, type ProfileEntry, type ProfileLink } from '../../lib/profileLibrary';
import type { VehicleCategory } from '../../mavlink/messages';
import { useDashboardStore } from '../../store/dashboardStore';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

const CATEGORY_ORDER: VehicleCategory[] = ['copter', 'plane', 'rover', 'sub', 'tracker', 'generic'];

/** A name field that commits on Enter or leaving it (not every keystroke: names are made unique as they're saved). */
const NameField: React.FC<{ value: string; onCommit: (name: string) => void }> = ({ value, onCommit }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft.trim() && draft.trim() !== value) onCommit(draft.trim());
    else setDraft(value);
  };
  return (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
      }}
      aria-label="Profile name"
      className="h-7 min-w-0 flex-1 text-xs font-semibold"
    />
  );
};

const LinkFields: React.FC<{ link: ProfileLink | undefined; onChange: (link: ProfileLink | undefined) => void }> = ({
  link,
  onChange,
}) => {
  const [sysId, setSysId] = useState(link?.systemId ? String(link.systemId) : '');
  useEffect(() => setSysId(link?.systemId ? String(link.systemId) : ''), [link?.systemId]);
  const commitSysId = () => {
    const n = Number(sysId);
    const systemId = sysId.trim() && Number.isInteger(n) && n >= 1 && n <= 255 ? n : undefined;
    if (!systemId) setSysId('');
    if (systemId !== link?.systemId) onChange({ ...link, systemId });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
      <span>For</span>
      <select
        value={link?.category ?? ''}
        onChange={(e) => onChange({ ...link, category: (e.target.value || undefined) as VehicleCategory | undefined })}
        aria-label="Vehicle kind"
        className="h-7 rounded-md border border-zinc-700 bg-zinc-900 px-1.5 text-[11px] text-zinc-200"
      >
        <option value="">any kind of vehicle</option>
        {CATEGORY_ORDER.map((c) => (
          <option key={c} value={c}>
            {CATEGORY_LABELS[c]}
          </option>
        ))}
      </select>
      <span>system ID</span>
      <Input
        inputMode="numeric"
        value={sysId}
        placeholder="any"
        onChange={(e) => setSysId(e.target.value)}
        onBlur={commitSysId}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitSysId())}
        aria-label="Vehicle system ID"
        className="h-7 w-14 px-2 text-center font-mono text-[11px]"
      />
    </div>
  );
};

const ProfileRow: React.FC<{ entry: ProfileEntry; active: boolean; activeName: string; canDelete: boolean }> = ({
  entry,
  active,
  activeName,
  canDelete,
}) => {
  const { switchProfile, renameProfile, deleteProfile, setProfileLink } = useDashboardStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const name = active ? activeName : entry.profile.name;
  return (
    <li
      className={`space-y-1.5 rounded-lg border p-2 ${active ? 'border-sky-600/60 bg-sky-950/20' : 'border-zinc-800 bg-zinc-950/40'}`}
    >
      <div className="flex items-center gap-1.5">
        <NameField value={name} onCommit={(n) => renameProfile(entry.id, n)} />
        {active ? (
          <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-sky-300">
            <Check className="h-3.5 w-3.5" />
            In use
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => switchProfile(entry.id)}
            className="h-7 shrink-0 border-zinc-700 px-2.5 text-[11px]"
          >
            Switch to
          </Button>
        )}
        {canDelete &&
          (confirmDelete ? (
            <span className="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="destructive"
                onClick={() => deleteProfile(entry.id)}
                className="h-7 px-2 text-[11px]"
              >
                Delete
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirmDelete(false)}
                className="h-7 px-2 text-[11px]"
              >
                Keep
              </Button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="shrink-0 rounded p-1.5 text-zinc-500 hover:bg-red-950/40 hover:text-red-300"
              title="Delete this profile"
              aria-label={`Delete ${name}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ))}
      </div>
      <LinkFields link={entry.link} onChange={(link) => setProfileLink(entry.id, link)} />
    </li>
  );
};

export const ProfileLibrarySection: React.FC = () => {
  const library = useDashboardStore((s) => s.library);
  const activeName = useDashboardStore((s) => s.profile.name);
  const saveProfileAs = useDashboardStore((s) => s.saveProfileAs);
  const [newName, setNewName] = useState('');

  return (
    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-zinc-300">Profiles</span>
        <span className="text-[10px] text-zinc-500">kept in this browser</span>
      </div>
      <ul className="space-y-1.5">
        {library.entries.map((e) => (
          <ProfileRow
            key={e.id}
            entry={e}
            active={e.id === library.activeId}
            activeName={activeName}
            canDelete={library.entries.length > 1}
          />
        ))}
      </ul>
      <p className="text-[11px] leading-snug text-zinc-500">
        A profile linked to a vehicle is switched to when that vehicle is selected (on connecting, or picking another
        vehicle), never in Edit Mode, and with an Undo. The header&apos;s profile menu switches by hand. Each profile
        keeps its own HUD video stream; how the video is shown (opacity, darken, brightness) stays as you set it.
      </p>
      <form
        className="flex items-center gap-1.5 border-t border-zinc-800 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          saveProfileAs(newName.trim() || `${activeName} copy`);
          setNewName('');
        }}
      >
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={`${activeName} copy`}
          aria-label="New profile name"
          className="h-8 min-w-0 flex-1 text-xs"
        />
        <Button type="submit" size="sm" className="h-8 shrink-0 gap-1.5 bg-sky-500 text-xs text-white hover:bg-sky-600">
          <Copy className="h-3.5 w-3.5" />
          Save as new profile
        </Button>
      </form>
    </div>
  );
};
