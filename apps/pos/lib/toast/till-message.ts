import { dismissToast, toast } from './toast';

export const TILL_MESSAGE_TOAST_ID = 'pos-till-message';
// Several sentences about lines and prices (a resumed sale's problems) cannot be read in the toast's own 4 s.
export const LONG_MESSAGE_LENGTH = 80;
export const LONG_MESSAGE_DURATION = 10_000;

/** What the till says to the cashier, as v2 in a toast, one message at a time; without a message the last one is closed. */
export function sayAtTill(message: string | undefined): void {
  if (!message) return dismissToast(TILL_MESSAGE_TOAST_ID);
  toast({ id: TILL_MESSAGE_TOAST_ID, type: 'warning', title: message,
    duration: message.length > LONG_MESSAGE_LENGTH ? LONG_MESSAGE_DURATION : undefined });
}
