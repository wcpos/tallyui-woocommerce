import { act, fireEvent, screen } from '@testing-library/react';

/** Types `minor` on the tender keypad (digits shift in from the right) and presses the commit button. */
export async function takeCash(minor: number): Promise<void> {
  await screen.findByTestId('checkout-keypad');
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
  if (!screen.queryByTestId(`tender-method-${method}`)) await screen.findByTestId(`tender-method-${method}`);
  fireEvent.click(screen.getByTestId(`tender-method-${method}`));
  fireEvent.click(screen.getByTestId('tender-keypad-key-clear'));
  for (const digit of String(minor)) fireEvent.click(screen.getByTestId(`tender-keypad-key-${digit}`));
  fireEvent.click(screen.getByTestId('tender-take'));
  await act(async () => {});
}
