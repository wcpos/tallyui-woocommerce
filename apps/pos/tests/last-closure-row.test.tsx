import { expect, test } from 'vitest';
import type { Closure } from '@tallyui/pos';
import { closureResult } from '../components/last-closure-row';

const money = (n: number) => '$' + (n / 100).toFixed(2);

const short = { text: '$2.00 short', tone: 'bad' } as const;

test.each<[string, Partial<Closure>, ReturnType<typeof closureResult>]>([
  ['C-1: no difference', { counted: { cash: 10000 }, expected: { cash: 10000 }, variance: { cash: 0 } }, { text: 'Exact', tone: 'muted' }],
  ['C-2: a drawer short', { counted: { cash: 9800 }, expected: { cash: 10000 }, variance: { cash: -200 } }, short],
  ['C-3: a drawer over', { counted: { cash: 10200 }, expected: { cash: 10000 }, variance: { cash: 200 } }, { text: '$2.00 over', tone: 'ok' }],
  ['C-4: no stored difference', { counted: { cash: 9800 }, expected: { cash: 10000 } }, short],
  ['C-5: no stored difference and nothing expected', { counted: { cash: 500 } }, { text: '$5.00 over', tone: 'ok' }],
  ['C-6: cash never counted', { expected: { cash: 10000 }, variance: { cash: -200 } }, null],
  ['C-7: corrected', { counted: { cash: 9800 }, expected: { cash: 10000 }, variance: { cash: -200 }, corrections_count: 1 }, { text: 'Corrected', tone: 'warning' }],
  ['C-7: no corrections', { counted: { cash: 9800 }, expected: { cash: 10000 }, variance: { cash: -200 }, corrections_count: 0 }, short],
  ['C-8: the stored difference counts, not the sum', { counted: { cash: 9800 }, expected: { cash: 9900 }, variance: { cash: -200 } }, short],
])('0102c %s', (_name, closure, result) => {
  expect(closureResult({ counted: {}, expected: {}, variance: {}, ...closure } as Closure, money)).toEqual(result);
});
