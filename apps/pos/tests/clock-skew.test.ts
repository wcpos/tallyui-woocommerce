import { BehaviorSubject } from 'rxjs';
import { expect, test, vi } from 'vitest';
import { clockSkew, skewText, watchClock } from '../lib/online/clock-skew';

const T = Date.parse('2026-12-31T10:00:00.000Z');
const at = (seconds: number) => new Date(T + seconds * 1000).toUTCString();

test.each<[string, string | null, number, number, number | undefined]>([
  ['90 s ahead', at(90), T - 1000, T + 1000, 90],
  ['90 s behind', at(-90), T - 1000, T + 1000, -90],
  ['no header', null, T - 1000, T + 1000, undefined],
  ['not a date', 'soon', T - 1000, T + 1000, undefined],
  ['a 20 s request', at(90), T - 10_000, T + 10_000, 90],
  ['a 20.001 s request', at(90), T - 10_000, T + 10_001, undefined],
  ['answered before started', at(90), T + 1000, T - 1000, undefined],
])('R-1: clockSkew, %s', (_name, header, startedAt, answeredAt, expected) => {
  expect(clockSkew(header, startedAt, answeredAt)).toBe(expected);
});

/** A watch whose requests each start at T and are answered `tookMs` later. */
function setup() {
  const warn = vi.fn();
  let time = T;
  const clock = watchClock({ logger: { warn }, now: () => time });
  const skew = () => (clock.skew$ as BehaviorSubject<number | undefined>).value;
  async function ask(answer: () => Response, tookMs = 0) {
    time = T;
    return clock.watch(async () => { time = T + tookMs; return answer(); })('https://shop.example/products');
  }
  // `seconds`: the store's clock against the middle of the request.
  const askAt = (seconds: number, tookMs = 0, status = 200) =>
    ask(() => new Response(null, { status, headers: { Date: at(seconds + tookMs / 2000) } }), tookMs);
  return { warn, skew, ask, askAt };
}

test('R-2: more than 60 s apart is a skew, 60 s or less takes it away, in either direction', async () => {
  const { skew, askAt } = setup();
  expect(skew()).toBeUndefined();
  const seen: (number | undefined)[] = [];
  for (const seconds of [61, 60, -61, -60]) { await askAt(seconds); seen.push(skew()); }
  expect(seen).toEqual([61, undefined, -61, undefined]);
});

test('R-3: an answer that cannot tell, or a request that throws, keeps the known skew', async () => {
  const { skew, ask, askAt } = setup();
  await askAt(300);
  await ask(() => new Response(null));
  expect(skew()).toBe(300);
  await askAt(0, 25_000);
  expect(skew()).toBe(300);
  const down = new Error('down');
  await expect(ask(() => { throw down; })).rejects.toBe(down);
  expect(skew()).toBe(300);
});

test('R-4: an answer with status 500 is judged too', async () => {
  const { skew, askAt } = setup();
  await askAt(300, 0, 500);
  expect(skew()).toBe(300);
});

test('R-5: headers or a logger that throw do not touch the request', async () => {
  const { warn, ask } = setup();
  const unreadable = { headers: { get: vi.fn(() => { throw new Error('no headers'); }) } } as unknown as Response;
  expect(await ask(() => unreadable)).toBe(unreadable);
  expect(unreadable.headers.get).toHaveBeenCalled();
  warn.mockImplementation(() => { throw new Error('log failed'); });
  const skewed = new Response('body', { headers: { Date: at(300) } });
  expect(await ask(() => skewed)).toBe(skewed);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(skewed.bodyUsed).toBe(false);
});

test('R-6: one warning per watch, also when the skew went away and came back', async () => {
  const { warn, askAt } = setup();
  await askAt(301, 2000);
  for (const seconds of [400, 0, 500]) await askAt(seconds);
  expect(warn.mock.calls).toEqual([['Server clock is 301s ahead of the device clock', {
    code: 'CLIENT171', skewSeconds: 301, serverDate: '2026-12-31T10:05:02.000Z', deviceDate: '2026-12-31T10:00:01.000Z',
  }]]);
  const second = setup();
  await second.askAt(-90);
  expect(second.warn.mock.calls).toEqual([['Server clock is 90s behind the device clock', {
    code: 'CLIENT171', skewSeconds: -90, serverDate: '2026-12-31T09:58:30.000Z', deviceDate: '2026-12-31T10:00:00.000Z',
  }]]);
});

test('R-9: a watched request goes out exactly as given and its answer comes back as it is', async () => {
  const answer = new Response('body', { headers: { Date: at(0) } });
  const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer);
  const input = new URL('https://shop.example/products');
  const init: RequestInit = { method: 'POST', body: '{}', signal: new AbortController().signal };
  expect(await watchClock({ logger: { warn: vi.fn() }, now: () => T }).watch(send)(input, init)).toBe(answer);
  expect(send).toHaveBeenCalledExactlyOnceWith(input, init);
  expect(send.mock.calls[0][0]).toBe(input);
  expect(send.mock.calls[0][1]).toBe(init);
});

test('R-10: of two requests under way at once each is judged by its own start', async () => {
  let time = T;
  const clock = watchClock({ logger: { warn: vi.fn() }, now: () => time });
  const skew = () => (clock.skew$ as BehaviorSubject<number | undefined>).value;
  const answers: ((response: Response) => void)[] = [];
  const watched = clock.watch(() => new Promise(resolve => { answers.push(resolve); }));
  const dated = (seconds: number) => new Response(null, { headers: { Date: at(seconds) } });
  // A: 0 s to 10 s, middle 5 s, dated 5 + 61 = 66 s. By B's start (8 s) its middle would be 9 s and the skew 57 s: none.
  // B: 8 s to 12 s, middle 10 s, dated 10 s: 0 s apart.
  const a = watched('https://shop.example/a');
  time = T + 8000;
  const b = watched('https://shop.example/b');
  time = T + 10_000;
  answers[0](dated(66));
  await a;
  expect(skew()).toBe(61);
  time = T + 12_000;
  answers[1](dated(10));
  await b;
  expect(skew()).toBeUndefined();
});

test.each([
  [61, '1 min ahead of'], [90, '2 min ahead of'], [-90, '2 min behind'],
  [7199, '120 min ahead of'], [7200, '2.0 h ahead of'], [-9000, '2.5 h behind'],
])('R-7: skewText(%i) says %s this device', (seconds, amount) => {
  expect(skewText(seconds)).toBe(`Your server's clock is about ${amount} this device. `
    + "Check the server's date, time and timezone settings — order times, receipts and reports may be wrong until the clocks agree.");
});
