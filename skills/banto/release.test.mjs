import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

// People get an update only when the version goes up, and look in the changelog for what it brought.
test('the newest version in the changelog is the version of the plugin', () => {
  const { version } = JSON.parse(read('.claude-plugin/plugin.json'));
  const headings = [...read('CHANGELOG.md').matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  assert.equal(headings[0], 'Unreleased');
  assert.match(headings[1], /^\d+\.\d+\.\d+ - \d{4}-\d\d-\d\d$/);
  assert.equal(headings[1].split(' ')[0], version);
  assert.equal(JSON.parse(read('.claude-plugin/marketplace.json')).plugins[0].version, undefined, 'the version belongs in plugin.json only');
});
