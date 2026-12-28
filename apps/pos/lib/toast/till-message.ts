import { dismissToast, getToasts, toast } from './toast';

export const TILL_MESSAGE_TOAST_ID = 'pos-till-message';
export const TILL_CASHIER_TOAST_ID = 'pos-till-cashier';
// Several sentences about lines and prices (a resumed sale's problems) cannot be read in the toast's own 4 s.
export const LONG_MESSAGE_LENGTH = 80;
export const LONG_MESSAGE_DURATION = 10_000;

/** What the till says to the cashier, as v2 in a toast, one message at a time; without a message the last one is closed. */
export const sayAtTill = (message: string | undefined): void => sayIn(TILL_MESSAGE_TOAST_ID, message);
export const unsayAtTill = (message: string): void => {
  if (getToasts().find(item => item.id === TILL_MESSAGE_TOAST_ID)?.title === message) dismissToast(TILL_MESSAGE_TOAST_ID);
};
/** The same for the answer of a cashier switch, Another account or Sign out: beside the till's message, never in its place. */
export const sayAboutCashier = (message: string | undefined): void => sayIn(TILL_CASHIER_TOAST_ID, message);

function sayIn(id: string, message: string | undefined): void {
  if (!message) return dismissToast(id);
  toast({ id, type: 'warning', title: message,
    duration: message.length > LONG_MESSAGE_LENGTH ? LONG_MESSAGE_DURATION : undefined });
}
