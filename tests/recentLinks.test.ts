// Recent links (src/lib/recentLinks.ts): newest first, one entry per link, capped, and a stored list checked.
export {};
const { addRecentLink, sanitizeRecentLinks, recentLinkLabel, fuzzyScore, fuzzyFilter, MAX_RECENT_LINKS } =
  await import('../src/lib/recentLinks.ts');

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const ws = { kind: 'websocket' as const, url: 'ws://localhost:56781', at: 1 };
const udp = { kind: 'udp' as const, port: 14550, at: 2 };
const ser = { kind: 'serial' as const, path: '/dev/ttyACM0', baud: 57600, at: 3 };

let list = addRecentLink(addRecentLink(addRecentLink([], ws), udp), ser);
check('newest first', list.map((l) => l.kind).join() === 'serial,udp,websocket');
list = addRecentLink(list, { ...ws, at: 9 });
check('the same link again: moved to the front, not doubled', list.length === 3 && list[0].at === 9);
list = addRecentLink(list, { ...ser, baud: 115200, at: 10 });
check(
  'a serial port at another baud rate: the same link, its rate updated',
  list.length === 3 && list[0].kind === 'serial' && (list[0] as any).baud === 115200
);
let many: any[] = [];
for (let p = 1; p <= MAX_RECENT_LINKS + 3; p++) many = addRecentLink(many, { kind: 'udp', port: p, at: p });
check('capped, the oldest dropped', many.length === MAX_RECENT_LINKS && many[many.length - 1].port === 4);

const stored = [
  { kind: 'websocket', url: ' ws://a:1/?token=secret ', at: 5 },
  { kind: 'udp', port: 14550, at: 4 },
  { kind: 'udp', port: 99999, at: 3 },
  { kind: 'serial', path: '/dev/ttyUSB0', baud: 57600, at: 2 },
  { kind: 'websocket', url: 'ws://a:1/?token=secret', at: 1 },
  'junk',
  null,
];
const browser = sanitizeRecentLinks(stored, false);
check('a browser keeps only WebSocket links', browser.length === 1 && browser[0].kind === 'websocket');
const desk = sanitizeRecentLinks(stored, true);
check(
  'the desktop app keeps native links; bad and duplicate entries dropped',
  desk.map((l) => l.kind).join() === 'websocket,udp,serial',
  JSON.stringify(desk)
);
check('not a list: empty', sanitizeRecentLinks({}, true).length === 0);
check('a pairing token is masked in the label', !recentLinkLabel(browser[0]).includes('secret'));

const urls = ['ws://192.168.1.40:56781', 'ws://localhost:56781', 'wss://rover.local:56781/?token=x'];
check('fuzzy: letters in order, not together, match', fuzzyScore('lclhst', 'ws://localhost:56781') !== null);
check('fuzzy: out of order does not', fuzzyScore('tsoh', 'ws://localhost:56781') === null);
check('fuzzy: case ignored', fuzzyScore('ROVER', urls[2]) !== null);
check(
  'fuzzy: a run of adjacent letters beats scattered ones',
  (fuzzyScore('loc', 'ws://localhost') ?? 0) > (fuzzyScore('loc', 'ws://l-o-c') ?? 0)
);
check("filter: 'rov' finds the rover", fuzzyFilter(urls, 'rov', (u: string) => u)[0] === urls[2]);
check("filter: '192' finds the address", fuzzyFilter(urls, '192', (u: string) => u).join() === urls[0]);
check('filter: an empty query keeps every entry in order', fuzzyFilter(urls, ' ', (u: string) => u) === urls);

console.log(failures.length ? `\n${failures.length} recent-link check(s) FAILED` : '\nAll recent-link checks PASSED');
process.exit(failures.length ? 1 : 0);
