import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { TILL_MESSAGE_TOAST_ID } from '../lib/toast/till-message';
import { getToasts } from '../lib/toast/toast';

// #964: the till checks its drafts first and refuses a Checkout pressed before that; the cashier presses again.
// Only that refusal is pressed again, once: without it this is `findByTestId` and nothing more.
function findOnceStarted(testId: string): Promise<HTMLElement> {
  const refused = () => !screen.queryByTestId(testId) && getToasts().some(item =>
    item.id === TILL_MESSAGE_TOAST_ID && item.title === 'The till is still starting. Try again in a moment.');
  if (!refused()) return screen.findByTestId(testId);
  return waitFor(() => { if (refused()) throw new Error('The till is still starting'); }).then(() => {
    if (!screen.queryByTestId(testId)) fireEvent.click(screen.getByTestId('cart-checkout'));
    return screen.findByTestId(testId);
  });
}

/** Types `minor` on the tender keypad (digits shift in from the right) and presses the commit button. */
export async function takeCash(minor: number): Promise<void> {
  await findOnceStarted('checkout-keypad');
  fireEvent.click(screen.getByTestId('checkout-keypad-key-clear'));
  for (const digit of String(minor)) fireEvent.click(screen.getByTestId(`checkout-keypad-key-${digit}`));
  fireEvent.click(screen.getByTestId('checkout-commit'));
}

/**
 * Multi-payment path (the library TenderPane, ADR-094 B-2b): picks the method's tile, types `minor` on the keypad
 * (digits shift in from the right) and takes the leg. The pane awaits `beforeTake` (true at once online) before it
 * records, so this waits for that turn.
 */
export async function takeLeg(minor: number, method: 'pos_cash' | 'pos_card' = 'pos_cash'): Promise<void> {
  // The tiles show only once the store has answered the payment-methods request; a tile already there adds no turn.
  if (!screen.queryByTestId(`tender-method-${method}`)) await findOnceStarted(`tender-method-${method}`);
  fireEvent.click(screen.getByTestId(`tender-method-${method}`));
  fireEvent.click(screen.getByTestId('tender-keypad-key-clear'));
  for (const digit of String(minor)) fireEvent.click(screen.getByTestId(`tender-keypad-key-${digit}`));
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
}
