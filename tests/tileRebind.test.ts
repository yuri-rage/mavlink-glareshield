// Changing a tile's value (src/lib/tileRebind.ts): which tiles show values and can be rebound, what they show now,
// and that a rebind changes only that value of that tile (in a composite) or of the widget itself (a single widget).
export {};
const { isRebindable, tileValue, rebindTile, panelValues } = await import('../src/lib/tileRebind.ts');

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const volt = { messageName: 'SYS_STATUS', fieldName: 'voltage_battery', unit: 'V', decimals: 1 };
const speed = { messageName: 'VFR_HUD', fieldName: 'groundspeed', unit: 'm/s', decimals: 1 };
const composite: any = {
  id: 'w',
  name: 'Vitals',
  category: 'telemetry',
  displayType: 'composite',
  panels: [
    { displayType: 'stat-card', title: 'Voltage', binding: volt, span: 4 },
    { displayType: 'value-list', title: 'Several', binding: volt, bindings: [speed] },
    { displayType: 'builtin', widgetId: 'built-in-gps-card' },
    { displayType: 'action-button', title: 'RTL', binding: volt },
    { displayType: 'gauge-radial', title: 'Throttle', binding: volt, gauge: { layout: 'multiple' }, bindings: [speed] },
  ],
};

check('a stat card with one value: rebindable', isRebindable(composite.panels[0]));
check('a value list with several: rebindable', isRebindable(composite.panels[1]));
check('a built-in widget: not', !isRebindable(composite.panels[2]));
check('a command button: not', !isRebindable(composite.panels[3]));
check('several gauges in one panel: rebindable', isRebindable(composite.panels[4]));
check(
  'a stat card shows its first value only',
  panelValues({ displayType: 'stat-card', binding: volt, bindings: [speed] } as any).length === 1
);
check(
  'an unset value is left out, the slots kept',
  JSON.stringify(
    panelValues({ displayType: 'value-list', binding: volt, bindings: [{ messageName: '' }, speed] } as any).map(
      (v: any) => v.slot
    )
  ) === '[0,2]'
);

const v = tileValue(composite, 0);
check("a tile's value and title", v?.values[0].binding.fieldName === 'voltage_battery' && v.title === 'Voltage');
check('a composite as a whole: no single value', tileValue(composite, null) === null);
check('a tile that shows no value: none', tileValue(composite, 3) === null && tileValue(composite, 2) === null);
check(
  "a value list's values, in order",
  tileValue(composite, 1)
    ?.values.map((x: any) => x.binding.fieldName)
    .join() === 'voltage_battery,groundspeed'
);

const after = rebindTile(composite, 0, 0, speed, 'Speed');
check(
  'rebind: that tile shows the new value and title',
  after.panels![0].binding!.fieldName === 'groundspeed' && after.panels![0].title === 'Speed'
);
check('rebind: its other settings stay (width)', after.panels![0].span === 4);
check('rebind: the other panels are untouched', after.panels![1] === composite.panels[1] && after.panels!.length === 5);
check('rebind: the original definition is not changed', composite.panels[0].binding.fieldName === 'voltage_battery');

const alt = { messageName: 'VFR_HUD', fieldName: 'alt', unit: 'm' };
const second = rebindTile(composite, 1, 1, alt, 'Several');
check(
  "rebind a list's second value: only that one changes",
  second.panels![1].binding!.fieldName === 'voltage_battery' &&
    second.panels![1].bindings!.length === 1 &&
    second.panels![1].bindings![0].fieldName === 'alt' &&
    composite.panels[1].bindings[0].fieldName === 'groundspeed'
);

const single: any = { id: 's', name: 'Bus Voltage', category: 'telemetry', displayType: 'stat-card', binding: volt };
check('a single-value widget: rebindable as a whole', tileValue(single, null)?.title === 'Bus Voltage');
const s2 = rebindTile(single, null, 0, speed, '');
check(
  'a single widget: new value; an empty name keeps the old',
  s2.binding!.fieldName === 'groundspeed' && s2.name === 'Bus Voltage'
);

// Picking another message or field clears what described the old value (units, scaling, thresholds), keeps color.
{
  const { forNewValue } = await import('../src/components/editor/TileRebind.tsx');
  const old = {
    ...volt,
    unit: '%',
    warnThreshold: 30,
    critThreshold: 15,
    thresholdInvert: true,
    multiplier: 0.001,
    color: '#0f0',
  };
  const n = forNewValue(old as any, { ...old, messageName: 'VFR_HUD', fieldName: 'groundspeed' } as any);
  check(
    'another field: units, thresholds and scaling cleared, color kept',
    n.fieldName === 'groundspeed' &&
      n.unit === undefined &&
      n.warnThreshold === undefined &&
      n.multiplier === undefined &&
      n.color === '#0f0'
  );
  const same = forNewValue(old as any, { ...old, decimals: 2 } as any);
  check('the same field, a setting changed: kept as edited', same.warnThreshold === 30 && same.decimals === 2);
}

// The full editor: another field drops how the old one was read (a stale bit read 10 satellites as 0), keeps the rest.
{
  const { forAnotherField } = await import('../src/components/editor/BindingEditor.tsx');
  const n = forAnotherField({
    messageName: 'GPS_RAW_INT',
    fieldName: 'satellites_visible',
    bit: 3,
    multiplier: 0.001,
    offset: 2,
    unitKind: 'speed',
    unit: 'sats',
    min: 0,
    max: 20,
    warnThreshold: 8,
    label: 'Sats',
  } as any);
  check(
    'another field (editor): bit, multiplier, offset and unit kind dropped',
    n.bit === undefined && n.multiplier === undefined && n.offset === undefined && n.unitKind === undefined
  );
  check(
    'another field (editor): range, thresholds, unit and label kept',
    n.min === 0 && n.max === 20 && n.warnThreshold === 8 && n.unit === 'sats' && n.label === 'Sats'
  );
}

console.log(failures.length ? `\n${failures.length} tile-rebind check(s) FAILED` : '\nAll tile-rebind checks PASSED');
process.exit(failures.length ? 1 : 0);
