// Closing or reloading asks first while something is at stake (src/lib/leaveGuard.ts).
export {};
const listeners = new Set<(e: any) => void>();
const sent: string[][] = [];
const win: any = {
  addEventListener: (type: string, l: any) => type === 'beforeunload' && listeners.add(l),
  removeEventListener: (type: string, l: any) => type === 'beforeunload' && listeners.delete(l),
};
(globalThis as any).window = win;
const { holdLeave, leaveReasons } = await import('../src/lib/leaveGuard.ts');

const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (${detail})`}`);
  if (!ok) failures.push(name);
}

const unload = () => {
  let prevented = false;
  for (const l of listeners) l({ preventDefault: () => (prevented = true), returnValue: undefined });
  return prevented;
};

// A browser: beforeunload, so it shows its own prompt.
check('nothing held: the page closes without asking', !unload() && listeners.size === 0);
const armed = holdLeave('armed');
const plan = holdLeave('plan');
check('a reason held: beforeunload is answered', unload() && listeners.size === 1);
armed();
armed(); // releasing twice is harmless
check('one released: the other still holds', unload() && JSON.stringify(leaveReasons()) === '["plan"]');
plan();
check('all released: no question', !unload() && listeners.size === 0);

// The desktop app: the reasons go to the main process, which asks without blocking; never beforeunload (answering it
// there takes a synchronous dialog, which would stop every link while it's open).
win.glareshieldDesktop = { window: { setLeaveReasons: (r: string[]) => sent.push(r) } };
const armed2 = holdLeave('armed');
const plan2 = holdLeave('plan');
check(
  'desktop: the main process hears every reason',
  JSON.stringify(sent[sent.length - 1]) === '["armed","plan"]',
  JSON.stringify(sent[sent.length - 1])
);
check('desktop: no beforeunload', !unload() && listeners.size === 0);
armed2();
plan2();
check('desktop: all released, and the main process is told', sent[sent.length - 1]?.length === 0);

console.log(failures.length ? `\n${failures.length} leave guard check(s) FAILED` : '\nAll leave guard checks PASSED');
process.exit(failures.length ? 1 : 0);
