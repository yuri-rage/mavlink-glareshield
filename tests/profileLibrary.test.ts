// The profile library (src/lib/profileLibrary.ts): picking the profile for a vehicle, checking a stored library,
// keeping the active profile, unique names.
export {};
const lib = await import('../src/lib/profileLibrary.ts');

const failures: string[] = [];
const j = (x: unknown) => JSON.stringify(x);
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const prof = (name: string): any => ({
  version: '1',
  name,
  updatedAt: '',
  tabs: [{ id: 't', title: 'T', widgets: [] }],
  customWidgets: [],
});
const e = (id: string, link?: any): any => ({ id, profile: prof(id), ...(link ? { link } : {}) });

// Picking
{
  const entries = [
    e('plain'),
    e('rovers', { category: 'rover' }),
    e('rover2', { category: 'rover', systemId: 2 }),
    e('id2', { systemId: 2 }),
  ];
  const pick = (systemId: number, category: any) => lib.pickProfileFor(entries, { systemId, category })?.id ?? null;
  check('a rover with another ID: the rover profile', pick(1, 'rover') === 'rovers');
  check('rover 2: the profile linked to both beats one linked to either', pick(2, 'rover') === 'rover2');
  check('a copter with ID 2: the ID-only profile', pick(2, 'copter') === 'id2');
  check('a copter with ID 1: none (unlinked profiles are never picked)', pick(1, 'copter') === null);
  check(
    'an ID match counts more than a kind match',
    lib.pickProfileFor([e('kind', { category: 'plane' }), e('id', { systemId: 5 })], { systemId: 5, category: 'plane' })
      ?.id === 'id'
  );
}

// Links
check(
  'link: an unknown kind and a bad ID dropped',
  lib.sanitizeLink({ category: 'boat', systemId: 300 }) === undefined
);
check(
  'link: kept when valid',
  JSON.stringify(lib.sanitizeLink({ category: 'rover', systemId: 2 })) === '{"category":"rover","systemId":2}'
);
check('link label', lib.linkLabel({ category: 'rover', systemId: 2 }) === 'Rover / boat · ID 2');

// A stored library
{
  const current = prof('Current');
  const fresh = lib.sanitizeLibrary(null, current);
  check(
    'no library: the dashboard becomes its only entry, active',
    fresh.entries.length === 1 && fresh.entries[0].profile === current && fresh.activeId === fresh.entries[0].id
  );
  const stored = {
    activeId: 'b',
    entries: [e('a'), e('b', { category: 'rover' }), e('b'), { id: 'c', profile: { tabs: [] } }, 'junk'],
  };
  const s = lib.sanitizeLibrary(stored, current);
  check('stored: duplicates and profiles without tabs dropped', s.entries.map((x: any) => x.id).join() === 'a,b');
  check(
    'stored: the active entry holds the dashboard as it is now',
    s.activeId === 'b' && s.entries[1].profile === current && s.entries[1].link?.category === 'rover'
  );
  const lost = lib.sanitizeLibrary({ activeId: 'gone', entries: [e('a')] }, current);
  check(
    'stored, active entry missing: the dashboard added as the active one',
    lost.entries.length === 2 && lost.entries[0].profile === current && lost.activeId === lost.entries[0].id
  );
  const kept = lib.withActiveProfile(s, prof('Edited'));
  check(
    'withActiveProfile: only the active entry changes',
    kept.entries[1].profile.name === 'Edited' && kept.entries[0] === s.entries[0]
  );
}

// The HUD video stream kept with an entry
{
  const current = prof('Current');
  const stream = {
    enabled: true,
    url: 'http://cam/stream',
    type: 'whep',
    whepToken: 't',
    fit: 'contain',
    snapshotIntervalMs: 500,
  };
  const s = lib.sanitizeLibrary(
    {
      activeId: 'a',
      entries: [
        { ...e('a'), video: stream },
        { ...e('b'), video: { enabled: 'yes' } },
        { ...e('c'), video: { enabled: false, url: '', type: 'bogus' } },
      ],
    },
    current
  );
  check('video: a valid stream kept', j(s.entries[0].video) === j(stream));
  check('video: one that is not a stream dropped', s.entries[1].video === undefined);
  check('video: an unknown transport becomes MJPEG', (s.entries[2].video as any).type === 'mjpeg');
  const kept = lib.withActiveProfile(s, prof('Edited'), { ...stream, url: 'http://other' } as any);
  check(
    'withActiveProfile: the active entry takes the stream as it is now',
    (kept.entries[0].video as any).url === 'http://other'
  );
  check(
    'withActiveProfile: no stream given, the stored one kept',
    (lib.withActiveProfile(s, prof('X')).entries[0].video as any).url === 'http://cam/stream'
  );
}

// Names
{
  const entries = [e('Rover'), e('Rover (2)')];
  check('unique name: taken gets a number', lib.uniqueProfileName(entries, 'rover') === 'rover (3)');
  check('unique name: free kept', lib.uniqueProfileName(entries, 'Plane') === 'Plane');
  check('unique name: renaming to its own name keeps it', lib.uniqueProfileName(entries, 'Rover', 'Rover') === 'Rover');
  check('unique name: blank becomes Profile', lib.uniqueProfileName([], '  ') === 'Profile');
}

console.log(
  failures.length ? `\n${failures.length} profile-library check(s) FAILED` : '\nAll profile-library checks PASSED'
);
process.exit(failures.length ? 1 : 0);
