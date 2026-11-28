// Fitting a panel's text to its room in a Cockpit pane (fitFontPx, src/components/widgets/custom/panelKit.tsx).
export {};
const { fitFontPx } = await import('../src/components/widgets/custom/panelKit.tsx');

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const wide = fitFontPx({ w: 1000, h: 100 }, 4);
check('a wide, short room: the height limits it', wide === 55, String(wide));
const narrow = fitFontPx({ w: 100, h: 1000 }, 5);
check('a narrow, tall room: the width limits it', narrow === Math.round((100 * 0.92) / 5), String(narrow));
check('never below the minimum', fitFontPx({ w: 10, h: 10 }, 5, { min: 20 }) === 20);
check('never above the maximum', fitFontPx({ w: 5000, h: 5000 }, 2, { max: 112 }) === 112);
// Content about 1.25 times its font tall, from a share under 0.8: smaller than its room, so it can't grow its panel.
check('the default share leaves the room unfilled', fitFontPx({ w: 9999, h: 200 }, 1) * 1.25 < 200);

console.log(failures.length ? `\n${failures.length} fit-font check(s) FAILED` : '\nAll fit-font checks PASSED');
process.exit(failures.length ? 1 : 0);
