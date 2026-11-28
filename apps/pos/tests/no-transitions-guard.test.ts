import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// ADR-094 D6: the library TenderPane applies an approved take in a layout effect and reads the sale it rendered with;
// a transition could render that sale stale, so the till's source uses none.
const ROOTS = ['app', 'components', 'lib'].map(dir => join(__dirname, '..', dir));
const BANNED = [/\bstartTransition\b/, /\buseTransition\b/, /\buseActionState\b/, /<form\b[^>]*\baction=\{/];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test('D6: no transitions, action state or form actions under apps/pos/{app,components,lib}', () => {
  const found = ROOTS.flatMap(files).flatMap(path => BANNED.filter(rule => rule.test(readFileSync(path, 'utf8'))).map(rule => `${path}: ${rule}`));
  expect(found).toEqual([]);
});
