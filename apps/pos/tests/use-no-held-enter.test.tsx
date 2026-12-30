import { cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useNoHeldEnter } from '../lib/sale/use-no-held-enter';

afterEach(() => { cleanup(); document.body.innerHTML = ''; });

function add(tag: 'button' | 'input' | 'textarea'): HTMLElement {
  return document.body.appendChild(document.createElement(tag));
}
/** Whether the browser may still act on the key: false once its default is prevented. */
const goesOn = (target: HTMLElement, key: string, repeat: boolean) => fireEvent.keyDown(target, { key, repeat });
const hold = (active: boolean) => renderHook((on: boolean) => useNoHeldEnter(on), { initialProps: active });

test('row 1 a repeated Enter on a button is prevented', () => {
  hold(true);
  expect(goesOn(add('button'), 'Enter', true)).toBe(false);
});

test('row 2 the first Enter on a button is left alone', () => {
  hold(true);
  expect(goesOn(add('button'), 'Enter', false)).toBe(true);
});

test.each(['input', 'textarea'] as const)('row 3 a repeated Enter in an %s is left alone', tag => {
  hold(true);
  expect(goesOn(add(tag), 'Enter', true)).toBe(true);
});

test.each([' ', '5'])('row 4 a repeated "%s" on a button is left alone', key => {
  hold(true);
  expect(goesOn(add('button'), key, true)).toBe(true);
});

test('row 5 not active: a repeated Enter on a button is left alone', () => {
  hold(false);
  expect(goesOn(add('button'), 'Enter', true)).toBe(true);
});

test('row 6 no longer active, or unmounted: a repeated Enter is left alone', () => {
  const button = add('button');
  const first = hold(true);
  expect(goesOn(button, 'Enter', true)).toBe(false);
  first.rerender(false);
  expect(goesOn(button, 'Enter', true)).toBe(true);
  const second = hold(true);
  expect(goesOn(button, 'Enter', true)).toBe(false);
  second.unmount();
  expect(goesOn(button, 'Enter', true)).toBe(true);
});

test('row 7 a listener on the document still hears the prevented Enter', () => {
  hold(true);
  const heard = vi.fn();
  document.addEventListener('keydown', heard);
  try {
    expect(goesOn(add('button'), 'Enter', true)).toBe(false);
  } finally {
    document.removeEventListener('keydown', heard);
  }
  expect(heard).toHaveBeenCalledTimes(1);
});
