// Splitting a composite into Cockpit panes: the panes' arrangement (compositePaneNode), whether a layout can take it
// (canReplaceWithTree), and what each panel becomes (planCompositeSplit).
export {};
const cl = await import('../src/lib/cockpitLayout.ts');
const { planCompositeSplit } = await import('../src/lib/compositeSplit.ts');

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
const j = (x: unknown) => JSON.stringify(x);

// Arrangement
check('one panel: its pane', j(cl.compositePaneNode([12], ['a'])) === '{"pane":"a"}');
const thirds = cl.compositePaneNode([4, 4, 4], ['a', 'b', 'c']) as any;
check(
  'one row: side by side, sized by width',
  thirds.split === 'row' && thirds.children.length === 3 && Math.abs(thirds.sizes[0] - 33.33) < 0.02
);
const vitals = cl.compositePaneNode([4, 4, 4, 4, 4, 4, 6, 6], ['b', 'v', 'c', 'h', 'l', 't', 'x', 'e']) as any;
check(
  'rows of 12: stacked, each row side by side',
  vitals.split === 'column' && vitals.children.length === 3 && vitals.children[2].sizes.join() === '50,50',
  j(vitals.children.map((r: any) => r.children?.length ?? 1))
);
const mixed = cl.compositePaneNode([8, 6, 12], ['a', 'b', 'c']) as any;
check(
  'a panel that would overflow its row starts the next',
  mixed.children.length === 3 && mixed.children.every((r: any) => r.pane)
);

// Fitting a layout
const layout = {
  header: null,
  root: { split: 'row', sizes: [50, 50], children: [{ pane: 'comp' }, { pane: 'map' }] },
} as any;
check('fits: a shallow layout', cl.canReplaceWithTree(layout, 'comp', vitals));
check('not a pane of the layout: no', !cl.canReplaceWithTree(layout, 'nope', vitals));
let deep: any = { pane: 'comp' };
for (let i = 0; i < 5; i++)
  deep = { split: i % 2 ? 'row' : 'column', sizes: [50, 50], children: [deep, { pane: `p${i}` }] };
check('too deep for rows of panes: no', !cl.canReplaceWithTree({ header: null, root: deep } as any, 'comp', vitals));
check(
  'one pane in its place still fits',
  cl.canReplaceWithTree({ header: null, root: deep } as any, 'comp', { pane: 'x' } as any)
);
const many = {
  header: null,
  root: {
    split: 'row',
    sizes: Array(20).fill(5),
    children: [{ pane: 'comp' }, ...Array.from({ length: 19 }, (_, i) => ({ pane: `q${i}` }))],
  },
} as any;
check('too many panes: no', !cl.canReplaceWithTree(many, 'comp', vitals));
const replaced = cl.replacePaneWithTree(layout, 'comp', thirds);
check(
  'replaced in place, the rest kept',
  (replaced.root as any).children[0] === thirds && (replaced.root as any).children[1].pane === 'map'
);

// The plan
const comp: any = {
  id: 'c',
  name: 'Vitals',
  category: 'telemetry',
  displayType: 'composite',
  colorScheme: 'amber',
  staleAfterSec: 9,
  panels: [
    {
      displayType: 'stat-card',
      title: 'Battery',
      span: 4,
      binding: { messageName: 'SYS_STATUS', fieldName: 'battery_remaining' },
      colorScheme: 'green',
    },
    { displayType: 'stat-card', span: 4, binding: { messageName: 'SYS_STATUS', fieldName: 'voltage_battery' } },
    { displayType: 'builtin', widgetId: 'built-in-pfd', span: 4 },
    { displayType: 'builtin', widgetId: 'not-a-widget' },
  ],
};
const plan = planCompositeSplit(comp, (i: number) => `n${i}`)!;
check('plan: a widget per panel, a bad built-in left out', plan.parts.length === 3 && plan.defs.length === 2);
check(
  'plan: titled panels keep their title, untitled get the card name and number',
  plan.defs[0].name === 'Battery' && plan.defs[1].name === 'Vitals 2'
);
check(
  'plan: the panel own color, else the card one',
  plan.defs[0].colorScheme === 'green' && plan.defs[1].colorScheme === 'amber'
);
check('plan: the card stale timeout filled in', plan.defs[1].staleAfterSec === 9);
check('plan: no span or title left on the widget', !('span' in plan.defs[0]) && !('title' in plan.defs[0]));
check(
  'plan: a built-in panel becomes the built-in (old IDs mapped)',
  plan.parts[2].widgetId === 'built-in-hud' && plan.parts[2].span === 4
);
check('plan: not a composite, none', planCompositeSplit({ ...comp, displayType: 'stat-card' }, () => 'x') === null);

console.log(
  failures.length ? `\n${failures.length} composite-split check(s) FAILED` : '\nAll composite-split checks PASSED'
);
process.exit(failures.length ? 1 : 0);
