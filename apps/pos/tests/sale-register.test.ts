import { expect, test } from 'vitest';
import { oneRegisterName, saleRegister, salesRegisterName, type RegisterFacts, type SaleRegister } from '../lib/register/sale-register';

const FRONT = { id: 'front', name: 'Front Counter' };
const BACK = { id: 'back', name: 'Back Bar' };
const session = (id: string, register_id: string) => ({ id, register_id });
const closure = (session_id: string, register_id: string, register_name?: string) => ({ session_id, register_id, breakdowns: { register_name } });
/** A till at Back now, of a store with both registers. */
const facts = (over: Partial<RegisterFacts> = {}): RegisterFacts => ({ sessions: [], closures: [], registers: [FRONT, BACK],
  registerList: 'ready', boundRegisterId: BACK.id, registerName: BACK.name, ...over });

test.each<[string, Partial<RegisterFacts>, Parameters<typeof saleRegister>[1], SaleRegister | null]>([
  ['1: a closed session at Front, its session row there', { sessions: [session('s1', 'front')], closures: [closure('s1', 'front', 'Front')] },
    { sessionId: 's1' }, { id: 'front', name: 'Front' }],
  ['1: a closed session at Front, its closure alone', { closures: [closure('s1', 'front', 'Front')] }, { sessionId: 's1' }, { id: 'front', name: 'Front' }],
  ['2: an open session, the list has the id', { sessions: [session('s1', 'front')] }, { sessionId: 's1' }, FRONT],
  ['3: an open session at the bound register, not in the list', { sessions: [session('s1', 'back')], registers: [FRONT] }, { sessionId: 's1' }, BACK],
  ['4: an open session at a register neither listed nor bound', { sessions: [session('s1', 'front')], registers: [BACK] },
    { sessionId: 's1' }, { id: 'front', name: null }],
  ['5: a session without a row', { sessions: [session('s2', 'front')], closures: [closure('s2', 'front', FRONT.name)] }, { sessionId: 's1' }, null],
  ['6: a sale paid after its session closed', { sessions: [session('s1', 'front')] }, { lateSessionId: 's1' }, FRONT],
  ['7: no session, one register everywhere', { registers: [], sessions: [session('s1', 'back')], closures: [closure('s1', 'back', BACK.name)] }, {}, BACK],
  ['8: no session, two registers in the list', {}, {}, null],
  ['9: no session, the list out of reach', { registers: [], registerList: 'unreachable' }, {}, null],
  ['9: no session, the list on its way', { registers: [], registerList: 'loading' }, {}, null],
  ['10: no session, a closure at another register', { registers: [], closures: [closure('s1', 'front', FRONT.name)] }, {}, null],
  ['10: no session, a session at another register', { registers: [], sessions: [session('s1', 'front')] }, {}, null],
  ['11: renamed after the close', { sessions: [session('s1', 'front')], closures: [closure('s1', 'front', 'Front')] }, { sessionId: 's1' },
    { id: 'front', name: 'Front' }],
  ['872b 2: no session, the list holds only the bound register, no rows', { registers: [BACK] }, {}, null],
  ['872b 3: no session, the list holds only the bound register, all rows there',
    { registers: [BACK], sessions: [session('s1', 'back')], closures: [closure('s1', 'back', BACK.name)] }, {}, null],
  ['872b 4: closed as "This till", the list has the id', { sessions: [session('s1', 'front')], closures: [closure('s1', 'front', 'This till')] },
    { sessionId: 's1' }, FRONT],
  ['872b 5: closed as "This till", neither listed nor bound',
    { sessions: [session('s1', 'front')], closures: [closure('s1', 'front', 'This till')], registers: [BACK] }, { sessionId: 's1' }, { id: 'front', name: null }],
  ['872b 6: closed as "This till" at the bound register, not in the list',
    { sessions: [session('s1', 'back')], closures: [closure('s1', 'back', 'This till')], registers: [FRONT] }, { sessionId: 's1' }, BACK],
  ['no session and no bound register', { registers: [], boundRegisterId: null, registerName: null }, {}, null],
])('the register of a sale, row %s', (_row, over, sale, expected) => {
  expect(saleRegister(facts(over), sale)).toEqual(expected);
});

test('several sales have a name only when one known register with a name made them all', () => {
  const at = facts({ sessions: [session('f1', 'front'), session('f2', 'front'), session('b1', 'back'), session('x1', 'gone')],
    closures: [closure('f1', 'front', 'Front')] });
  const name = (...ids: (string | undefined)[]) => salesRegisterName(at, ids.map(sessionId => ({ sessionId })));
  expect(name('f1', 'f1')).toBe('Front');
  // Renamed between the two: the name it has now.
  expect(name('f1', 'f2')).toBe('Front Counter');
  expect(name('f1', 'b1')).toBeNull();
  expect(name('f1', undefined)).toBeNull();
  expect(name(undefined, 'f1')).toBeNull();
  expect(name('x1')).toBeNull();
  expect(oneRegisterName(at, [])).toBeNull();
});
