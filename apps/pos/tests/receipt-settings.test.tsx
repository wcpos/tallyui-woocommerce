import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { Text } from '@tallyui/components';
import { PortalHost } from '@tallyui/primitives';
import { CartSettingsDialog } from '../components/cart-settings';
import { ReceiptPrintSheet } from '../components/receipt-print-sheet';
import { claimReceiptAutoPrint } from '../lib/receipts/print-receipt';
import { loadReceiptSettings, RECEIPT_SETTINGS_KEY, saveReceiptSettings, useReceiptSettings } from '../lib/receipts/receipt-settings';
import { CART_SETTINGS_DEFAULTS } from '../lib/sale/cart-settings';
import { memoryStorage } from './memory-storage';

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('style[data-receipt-print], style[data-receipt-page]').forEach(style => style.remove());
});

const AUTO_PRINT = 'Automatically print receipt after checkout';

function sheet(props: { orderId: string | null; autoPrint?: boolean; ready?: boolean; onAttempted?: (orderId: string) => void; onAutoPrinted?: () => void }) {
  return <ReceiptPrintSheet {...props}><Text>Receipt body</Text></ReceiptPrintSheet>;
}

function openCartSettings() {
  render(<><CartSettingsDialog position="left" onPositionChange={() => {}} settings={CART_SETTINGS_DEFAULTS} onSettingsChange={() => {}} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('cart-settings-button'));
  return () => screen.getByRole('switch', { name: AUTO_PRINT });
}

test('loadReceiptSettings falls back to off for missing, broken or unreadable storage', () => {
  const storage = memoryStorage();
  expect(loadReceiptSettings(storage)).toEqual({ autoPrint: false, autoShow: true });
  storage.setItem(RECEIPT_SETTINGS_KEY, 'not json');
  expect(loadReceiptSettings(storage).autoPrint).toBe(false);
  storage.setItem(RECEIPT_SETTINGS_KEY, '{"autoPrint":"yes"}');
  expect(loadReceiptSettings(storage).autoPrint).toBe(false);
  const unreadable = { ...memoryStorage(), getItem: () => { throw new Error('denied'); } } as Storage;
  expect(loadReceiptSettings(unreadable).autoPrint).toBe(false);
  storage.setItem(RECEIPT_SETTINGS_KEY, '{"autoPrint":true}');
  expect(loadReceiptSettings(storage).autoPrint).toBe(true);
});

test('saveReceiptSettings writes JSON and ignores a refusing storage', () => {
  saveReceiptSettings({ autoPrint: true, autoShow: true });
  expect(localStorage.getItem(RECEIPT_SETTINGS_KEY)).toBe('{"autoPrint":true,"autoShow":true}');
  const refusing = { ...memoryStorage(), setItem: () => { throw new Error('quota'); } } as Storage;
  expect(() => saveReceiptSettings({ autoPrint: false, autoShow: true }, refusing)).not.toThrow();
});

test('useReceiptSettings follows a save made elsewhere', () => {
  function Probe() {
    const [settings] = useReceiptSettings();
    return <span data-testid="probe">{settings.autoPrint ? 'on' : 'off'}</span>;
  }
  render(<Probe />);
  expect(screen.getByTestId('probe').textContent).toBe('off');
  act(() => saveReceiptSettings({ autoPrint: true, autoShow: true }));
  expect(screen.getByTestId('probe').textContent).toBe('on');
});

test('claimReceiptAutoPrint grants one attempt per sale', () => {
  const id = crypto.randomUUID();
  expect(claimReceiptAutoPrint(id)).toBe(true);
  expect(claimReceiptAutoPrint(id)).toBe(false);
  expect(claimReceiptAutoPrint(crypto.randomUUID())).toBe(true);
});

test('ReceiptPrintSheet with autoPrint prints once with the page rule and not again on remount', () => {
  const orderId = crypto.randomUUID();
  let pageAtPrint = false;
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    window.dispatchEvent(new Event('beforeprint'));
    pageAtPrint = document.head.querySelector('style[data-receipt-page]') !== null;
    window.dispatchEvent(new Event('afterprint'));
  });
  const { unmount } = render(sheet({ orderId, autoPrint: true }));
  expect(print).toHaveBeenCalledTimes(1);
  expect(pageAtPrint).toBe(true);
  expect(screen.getByTestId('receipt-print-again')).not.toBeNull();
  unmount();
  render(sheet({ orderId, autoPrint: true }));
  expect(print).toHaveBeenCalledTimes(1);
});

test('ReceiptPrintSheet does not print without autoPrint or without an order', () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const { unmount } = render(sheet({ orderId: crypto.randomUUID() }));
  unmount();
  render(sheet({ orderId: null, autoPrint: true }));
  expect(print).not.toHaveBeenCalled();
});

/** Mounts a report document, as an open report sheet does; returns its removal, with the page's observers run. */
function mountReport() {
  const report = document.body.appendChild(document.createElement('div'));
  report.setAttribute('data-print', 'summary');
  onTestFinished(() => report.remove());
  return () => act(async () => { report.remove(); });
}

test('the auto print waits until no report document is mounted, then prints once', async () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const closeReport = mountReport();
  const { unmount } = render(sheet({ orderId, autoPrint: true }));
  // Another change to the page while the report is still there does not print.
  await act(async () => { document.body.appendChild(document.createElement('i')).remove(); });
  expect(print).not.toHaveBeenCalled();
  await closeReport();
  expect(print).toHaveBeenCalledTimes(1);
  await mountReport()();
  expect(print).toHaveBeenCalledTimes(1);
  unmount();
  render(sheet({ orderId, autoPrint: true }));
  expect(print).toHaveBeenCalledTimes(1);
});

test('the auto print waits for its own receipt style before attempting to print', async () => {
  const orderId = crypto.randomUUID(), onAttempted = vi.fn();
  let cssAtPrint: string | null | undefined;
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    cssAtPrint = document.head.querySelector('style[data-receipt-print][media="all"]')?.textContent;
  });
  const first = render(sheet({ orderId, autoPrint: true, ready: false, onAttempted }));
  const area = screen.getByTestId('receipt-print-area').getAttribute('data-receipt');
  // Keep the second sheet outside the body so only its style removal wakes the observer.
  const second = render(sheet({ orderId: null }), { container: document.createElement('div') });
  first.rerender(sheet({ orderId, autoPrint: true, ready: true, onAttempted }));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(print).not.toHaveBeenCalled();
  expect(onAttempted).not.toHaveBeenCalled();
  second.unmount();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(cssAtPrint).toContain(`[data-receipt="${area}"]`);
  expect(onAttempted.mock.calls).toEqual([[orderId]]);
});

test('closing a report first leaves the auto print waiting for the newer receipt', async () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const first = render(sheet({ orderId, autoPrint: true, ready: false }));
  const second = render(sheet({ orderId: null }));
  const closeReport = mountReport();
  first.rerender(sheet({ orderId, autoPrint: true, ready: true }));
  await closeReport();
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(print).not.toHaveBeenCalled();
  second.unmount();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});

test('closing the newer receipt first leaves the auto print waiting for a report opened during the wait', async () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const first = render(sheet({ orderId, autoPrint: true, ready: false }));
  const second = render(sheet({ orderId: null }));
  first.rerender(sheet({ orderId, autoPrint: true, ready: true }));
  const closeReport = mountReport();
  second.unmount();
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(print).not.toHaveBeenCalled();
  await closeReport();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});

test('a receipt closed while waiting for a newer receipt keeps its auto print attempt', async () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const first = render(sheet({ orderId, autoPrint: true, ready: false }));
  const second = render(sheet({ orderId: null }));
  first.rerender(sheet({ orderId, autoPrint: true, ready: true }));
  first.unmount();
  second.unmount();
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(print).not.toHaveBeenCalled();
  render(sheet({ orderId, autoPrint: true }));
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});

test('the newer receipt auto prints immediately with an older receipt still mounted', () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  render(sheet({ orderId: null }));
  render(sheet({ orderId: crypto.randomUUID(), autoPrint: true }));
  expect(print).toHaveBeenCalledTimes(1);
});

test('a receipt closed while its auto print waits prints nothing and keeps its attempt', async () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  const closeReport = mountReport();
  render(sheet({ orderId, autoPrint: true })).unmount();
  await closeReport();
  expect(print).not.toHaveBeenCalled();
  render(sheet({ orderId, autoPrint: true }));
  expect(print).toHaveBeenCalledTimes(1);
});

test('the sheet reports its attempt once the report document is gone, before it reports the print', async () => {
  const orderId = crypto.randomUUID();
  vi.spyOn(window, 'print').mockImplementation(() => {});
  const onAttempted = vi.fn(), onAutoPrinted = vi.fn();
  const closeReport = mountReport();
  render(sheet({ orderId, autoPrint: true, onAttempted, onAutoPrinted }));
  expect(onAttempted).not.toHaveBeenCalled();
  await closeReport();
  expect(onAttempted.mock.calls).toEqual([[orderId]]);
  expect(onAttempted.mock.invocationCallOrder[0]).toBeLessThan(onAutoPrinted.mock.invocationCallOrder[0]);
});

test('a second mount for an order whose attempt is used reports it and does not print', () => {
  const orderId = crypto.randomUUID();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  render(sheet({ orderId, autoPrint: true })).unmount();
  const onAttempted = vi.fn(), onAutoPrinted = vi.fn();
  render(sheet({ orderId, autoPrint: true, onAttempted, onAutoPrinted }));
  expect(onAttempted.mock.calls).toEqual([[orderId]]);
  expect(onAutoPrinted).not.toHaveBeenCalled();
  expect(print).toHaveBeenCalledTimes(1);
});

test('a failed auto print shows the error and Print again', () => {
  vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('blocked'); });
  render(sheet({ orderId: crypto.randomUUID(), autoPrint: true }));
  expect(screen.getByTestId('print-sheet-error').textContent).toBe('The receipt did not print: blocked');
  expect(screen.getByTestId('receipt-print-again')).not.toBeNull();
});

test('the Cart Settings switch saves auto print, with no hint while auto show is on', () => {
  const autoPrint = openCartSettings();
  expect(autoPrint().getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByTestId('cart-setting-auto-print-hint')).toBeNull();
  fireEvent.click(autoPrint());
  expect(localStorage.getItem(RECEIPT_SETTINGS_KEY)).toBe('{"autoPrint":true,"autoShow":true}');
  expect(autoPrint().getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByTestId('cart-setting-auto-print-hint')).toBeNull();
});

test('loadReceiptSettings keeps auto show on unless it is stored as exactly false', () => {
  const storage = memoryStorage();
  storage.setItem(RECEIPT_SETTINGS_KEY, '{"autoPrint":true}');
  expect(loadReceiptSettings(storage)).toEqual({ autoPrint: true, autoShow: true });
  storage.setItem(RECEIPT_SETTINGS_KEY, '{"autoShow":false}');
  expect(loadReceiptSettings(storage).autoShow).toBe(false);
  storage.setItem(RECEIPT_SETTINGS_KEY, '{"autoShow":"no"}');
  expect(loadReceiptSettings(storage).autoShow).toBe(true);
});

test('the auto show switch saves both fields and the hint needs auto print on with auto show off', () => {
  const autoPrint = openCartSettings();
  const autoShow = () => screen.getByRole('switch', { name: 'Automatically show receipt after checkout' });
  expect(autoShow().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(autoShow());
  expect(localStorage.getItem(RECEIPT_SETTINGS_KEY)).toBe('{"autoPrint":false,"autoShow":false}');
  expect(screen.queryByTestId('cart-setting-auto-print-hint')).toBeNull();
  fireEvent.click(autoPrint());
  expect(localStorage.getItem(RECEIPT_SETTINGS_KEY)).toBe('{"autoPrint":true,"autoShow":false}');
  expect(screen.getByTestId('cart-setting-auto-print-hint').textContent)
    .toBe('Without a receipt printer, the print dialog opens after each sale.');
});

test('Restore Default Settings turns auto print off', () => {
  localStorage.setItem(RECEIPT_SETTINGS_KEY, '{"autoPrint":true,"autoShow":false}');
  const autoPrint = openCartSettings();
  expect(autoPrint().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByTestId('ui-settings-restore-defaults'));
  expect(localStorage.getItem(RECEIPT_SETTINGS_KEY)).toBe('{"autoPrint":false,"autoShow":true}');
  expect(autoPrint().getAttribute('aria-checked')).toBe('false');
});
