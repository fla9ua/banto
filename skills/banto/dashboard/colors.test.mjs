import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const css = await readFile(new URL('./page/base.css', import.meta.url), 'utf8');
// The first two :root blocks: light, then what dark changes.
const [light, dark] = [...css.matchAll(/:root \{([^}]*)\}/g)]
  .map(([, body]) => Object.fromEntries([...body.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value])));
const STATUS = ['owner', 'working', 'review', 'ready', 'waiting', 'done'];

const luminance = (hex) => [1, 3, 5]
  .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

test('text is readable on every ground it appears on, light and dark', () => {
  for (const [name, colors] of [['light', light], ['dark', { ...light, ...dark }]]) {
    const pairs = [
      ...['text', 'muted', 'fail', ...STATUS].flatMap((fg) => ['surface', 'bg', 'sunken'].map((bg) => [fg, bg])),
      ...STATUS.map((s) => [s, `${s}-bg`]),
    ];
    for (const [fg, bg] of pairs) assert.ok(contrast(colors[fg], colors[bg]) >= 4.5, `${name}: ${fg} on ${bg} is ${contrast(colors[fg], colors[bg]).toFixed(2)}`);
    for (const bg of ['surface', 'bg']) assert.ok(contrast(colors.control, colors[bg]) >= 3, `${name}: control on ${bg}`);
  }
});
