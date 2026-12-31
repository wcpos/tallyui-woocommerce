import { afterEach, expect, test, vi } from 'vitest';
import { openInTurn, OPEN_WAIT_LIMIT_MS } from '../lib/open-in-turn';

afterEach(() => vi.useRealTimers());

/** A database whose close ends at once, or as `close` says, and the function that opens it. */
function fake(close: () => Promise<unknown> = async () => true) {
  const db = { close: vi.fn(close) };
  return { db, open: vi.fn(async () => db) };
}
const macrotask = () => new Promise(resolve => setTimeout(resolve, 0));
let count = 0;
// The turns live as long as the page, so each test has a name of its own.
const newName = () => `a${++count}`;

test('O-1: a second open of a name waits until the first has closed', async () => {
  const name = newName();
  let closed!: () => void;
  const [one, two] = [fake(() => new Promise<void>(resolve => { closed = resolve; })), fake()];
  const first = await openInTurn(name, one.open);
  const second = openInTurn(name, two.open);
  const closing = first.close();
  await macrotask();
  expect(two.open).not.toHaveBeenCalled();
  closed();
  await closing;
  expect((await second).db).toBe(two.db);
  expect(two.open).toHaveBeenCalledTimes(1);
});

test('O-2: three opens of a name run one after the other', async () => {
  const name = newName();
  const [one, two, three] = [fake(), fake(), fake()];
  const first = await openInTurn(name, one.open);
  const second = openInTurn(name, two.open);
  const third = openInTurn(name, three.open);
  await first.close();
  const { close } = await second;
  await macrotask();
  expect(three.open).not.toHaveBeenCalled();
  await close();
  expect((await third).db).toBe(three.db);
});

test('O-3: another name does not wait', async () => {
  const [one, two] = [fake(), fake()];
  await openInTurn(newName(), one.open);
  expect((await openInTurn(newName(), two.open)).db).toBe(two.db);
});

test('O-4: the wait ends after 20 seconds', async () => {
  vi.useFakeTimers();
  expect(OPEN_WAIT_LIMIT_MS).toBe(20_000);
  const name = newName();
  const two = fake();
  await openInTurn(name, fake().open);
  const second = openInTurn(name, two.open);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(two.open).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(two.open).toHaveBeenCalledTimes(1);
  expect((await second).db).toBe(two.db);
});

test('O-5: a wait that ends in time leaves no timer', async () => {
  vi.useFakeTimers();
  const name = newName();
  const first = await openInTurn(name, fake().open);
  const second = openInTurn(name, fake().open);
  expect(vi.getTimerCount()).toBe(1);
  await first.close();
  await second;
  expect(vi.getTimerCount()).toBe(0);
});

test('O-6: an open that fails passes its error on and ends its turn', async () => {
  const name = newName();
  const broken = new Error('the open failed');
  const two = fake();
  const first = openInTurn(name, () => Promise.reject(broken));
  const second = openInTurn(name, two.open);
  await expect(first).rejects.toBe(broken);
  expect((await second).db).toBe(two.db);
});

test('O-7: a close that fails passes its error on and ends its turn', async () => {
  const name = newName();
  const broken = new Error('the close failed');
  const two = fake();
  const first = await openInTurn(name, fake(() => Promise.reject(broken)).open);
  const second = openInTurn(name, two.open);
  await expect(first.close()).rejects.toBe(broken);
  expect((await second).db).toBe(two.db);
});

test('O-8: a second close returns the first one and closes nothing again', async () => {
  const one = fake();
  const { close } = await openInTurn(newName(), one.open);
  const closing = close();
  expect(close()).toBe(closing);
  await closing;
  expect(one.db.close).toHaveBeenCalledTimes(1);
});
