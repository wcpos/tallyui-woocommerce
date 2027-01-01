import { expect, test } from 'vitest';
import { tillLock } from '../lib/sale/till-lock';

test.each([
  ['no session', null, 'closed'],
  ['closed', { status: 'closed' }, 'closed'],
  ['conflict', { status: 'conflict' }, 'closed'],
  ['superseded', { status: 'superseded' }, 'closed'],
  ['abandoned', { status: 'abandoned' }, 'closed'],
  ['open', { status: 'open' }, null],
  ['counting', { status: 'counting' }, 'counting'],
])('#1057 E-1: the lock of a register with sessions on: %s', (_status, session, lock) => {
  expect(tillLock({ enabled: true, session })).toBe(lock);
});

test('#1057 E-2: sessions off never lock, no register bound always does', () => {
  expect(tillLock({ enabled: false, session: { status: 'closed' } })).toBeNull();
  expect(tillLock({ enabled: true, unbound: true, session: { status: 'open' } })).toBe('unbound');
  expect([tillLock(null), tillLock(undefined)]).toEqual([null, null]);
});
