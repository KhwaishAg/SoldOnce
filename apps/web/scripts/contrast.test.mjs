// docs/UI.md: "Check any new pair for 4.5:1." This reads the tokens from tokens.css and checks
// every text-on-background pair the UI uses, in both themes. Run with `npm test`.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const block = (selector) => {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
};
const light = block(':root');
const dark = { ...light, ...block("[data-theme='dark']") };

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const pairs = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['text-muted', 'bg'],
  ['text-muted', 'surface'],
  ['text-muted', 'surface-2'],
  ['on-action', 'action'],
  ['accent-text', 'bg'],
  ['accent-text', 'surface'],
  ['success', 'surface'],
  ['warning', 'surface'],
  ['danger', 'surface'],
  ['info', 'surface'],
  ['sidebar-text', 'sidebar'],
];

for (const [name, theme] of [
  ['light', light],
  ['dark', dark],
]) {
  for (const [fg, bg] of pairs) {
    test(`${name}: ${fg} on ${bg} is at least 4.5:1`, () => {
      const r = ratio(theme[fg], theme[bg]);
      assert.ok(r >= 4.5, `${theme[fg]} on ${theme[bg]} is only ${r.toFixed(2)}:1`);
    });
  }
}
