import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { defaultPaymentMethods, type PaymentMethodDescriptor } from '@tallyui/core';
import CardReadersSettingsRoute from '../app/settings/card-readers';
import { CardReadersSettings } from '../components/settings/card-readers-settings';
import { useChosenReaders, type ServerHardware } from '../lib/card-readers/smart-readers';
import { memoryStorage } from './memory-storage';
import { classesOf } from './classes-of';

// One session and one connector for every render, as the route has them.
const mocks = vi.hoisted(() => {
  const paymentMethods = vi.fn();
  return { paymentMethods, context: () => ({}),
    auth: { ready: true, session: { site: { home: 'https://shop.example/', name: 'Shop' } } },
    catalogue: { catalogue: { connector: { paymentMethods } } } };
});
vi.mock('expo-router', () => ({ Redirect: () => null }));
vi.mock('../lib/auth/session-context', () => ({ useSession: () => mocks.auth }));
vi.mock('../lib/auth/request-context', () => ({ useRequestContext: () => mocks.context }));
vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => mocks.catalogue }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); mocks.paymentMethods.mockReset(); });

function serverMethod(id: string, title: string, readers: ServerHardware['readers'],
  { defaultReader = null, lockToDefault = false }: Partial<Pick<ServerHardware, 'defaultReader' | 'lockToDefault'>> = {},
): PaymentMethodDescriptor {
  return { ...defaultPaymentMethods()[1], id, title,
    capture: { mode: 'server', provider: 'stripe', hardware: { discovery: 'server', readers, defaultReader, lockToDefault } } };
}
const readers: ServerHardware['readers'] = [
  { id: 'r1', label: 'Back Office', status: 'online', default: false },
  { id: 'r2', label: 'Front Desk', status: 'online', default: false },
  { id: 'r3', label: 'Demo Proof', status: 'offline', default: false },
];
const methods = [serverMethod('stripe', 'Stripe Terminal', readers),
  serverMethod('sumup', 'SumUp Terminal', [{ id: 's1', label: 'WCPOS Virtual Solo', status: 'online', default: false }])];

test("the till line is the body's first line, muted, above Smart readers", () => {
  render(<CardReadersSettings load={{ status: 'ready', methods }} chosen={{}} onChoose={vi.fn()} />);
  const description = screen.getByTestId('card-readers-description');
  const smart = screen.getByTestId('card-readers-smart');
  const page = screen.getByTestId('card-readers-page');
  expect(description.textContent).toBe('Readers this till can take card payments with.');
  expect(classesOf('card-readers-description')).toContain('text-muted-foreground');
  expect(classesOf('card-readers-description')).not.toContain('text-xs');
  expect(description.compareDocumentPosition(smart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(page.contains(description)).toBe(true);
  expect(page.contains(smart)).toBe(true);
  expect(page.firstElementChild).toBe(description);
  expect(classesOf('card-readers-page')).toContain('gap-5');
});

test('the till line shows in the loading, error and empty states too', () => {
  const { rerender } = render(<CardReadersSettings load={{ status: 'loading' }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-description').textContent).toBe('Readers this till can take card payments with.');
  rerender(<CardReadersSettings load={{ status: 'error', message: 'x' }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-description').textContent).toBe('Readers this till can take card payments with.');
  rerender(<CardReadersSettings load={{ status: 'ready', methods: defaultPaymentMethods() }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-description').textContent).toBe('Readers this till can take card payments with.');
});

test('lists every reader with its status and its method as the tag', () => {
  render(<CardReadersSettings load={{ status: 'ready', methods }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getAllByTestId(/^smart-reader-(stripe-r[123]|sumup-s1)$/).map(row => row.getAttribute('data-testid')))
    .toEqual(['smart-reader-stripe-r1', 'smart-reader-stripe-r2', 'smart-reader-stripe-r3', 'smart-reader-sumup-s1']);
  expect(screen.getByTestId('smart-reader-stripe-r1-status').textContent).toBe('Online');
  expect(screen.getByTestId('smart-reader-stripe-r3-status').textContent).toBe('Offline');
  expect(screen.getByTestId('smart-reader-sumup-s1-tag').textContent).toBe('SumUp Terminal');
  expect(screen.getByRole('heading', { name: 'Smart readers', level: 2 })).not.toBeNull();
  expect(screen.getByText('The store drives these over the network. This till pays with the selected one.')).not.toBeNull();
});

test('an online reader offers "Use this reader"; an offline one offers nothing', () => {
  render(<CardReadersSettings load={{ status: 'ready', methods }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('smart-reader-stripe-r1-use').textContent).toBe('Use this reader');
  expect(screen.queryByTestId('smart-reader-stripe-r3-use')).toBeNull();
  expect(screen.queryByTestId('smart-reader-stripe-r3-selected')).toBeNull();
});

test('pressing "Use this reader" reports that method and reader', () => {
  const onChoose = vi.fn();
  render(<CardReadersSettings load={{ status: 'ready', methods }} chosen={{}} onChoose={onChoose} />);
  fireEvent.click(screen.getByTestId('smart-reader-stripe-r2-use'));
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('stripe', { id: 'r2', label: 'Front Desk' });
});

test('the chosen reader reads Selected and loses its button', () => {
  render(<CardReadersSettings load={{ status: 'ready', methods }} chosen={{ stripe: { id: 'r2', label: 'Front Desk' } }} onChoose={vi.fn()} />);
  expect(screen.getByTestId('smart-reader-stripe-r2-selected').textContent).toBe('Selected');
  expect(screen.queryByTestId('smart-reader-stripe-r2-use')).toBeNull();
  expect(screen.getByTestId('smart-reader-stripe-r1-use')).not.toBeNull();
});

test('a reader the store locks shows "Set by the store" and no button', () => {
  const locked = serverMethod('stripe', 'Stripe Terminal', readers, { lockToDefault: true, defaultReader: 'r1' });
  render(<CardReadersSettings load={{ status: 'ready', methods: [locked] }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('smart-reader-stripe-r1-identifiers').textContent).toBe('Set by the store');
  expect(screen.getByTestId('smart-reader-stripe-r1-selected')).not.toBeNull();
  expect(screen.queryByTestId('smart-reader-stripe-r1-use')).toBeNull();
  expect(screen.queryByTestId('smart-reader-stripe-r2-use')).toBeNull();
});

test("no smart readers shows v2's empty line", () => {
  render(<CardReadersSettings load={{ status: 'ready', methods: defaultPaymentMethods() }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-none').textContent)
    .toBe("No card readers are set up for this store. Add them on the gateway's WooCommerce page.");
  expect(screen.queryByTestId('card-readers-smart')).toBeNull();
});

test('loading and error states', () => {
  const { rerender } = render(<CardReadersSettings load={{ status: 'loading' }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-loading').textContent).toBe('Loading…');
  rerender(<CardReadersSettings load={{ status: 'error', message: 'Network down' }} chosen={{}} onChoose={vi.fn()} />);
  expect(screen.getByTestId('card-readers-error').textContent).toContain('Network down');
});

test('a choice made in one page shows in the next', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  function Harness() {
    const [chosen, onChoose] = useChosenReaders('https://shop.example/');
    return <CardReadersSettings load={{ status: 'ready', methods }} chosen={chosen} onChoose={onChoose} />;
  }
  render(<Harness />);
  fireEvent.click(screen.getByTestId('smart-reader-stripe-r2-use'));
  expect(screen.getByTestId('smart-reader-stripe-r2-selected').textContent).toBe('Selected');
  cleanup();
  render(<Harness />);
  expect(screen.getByTestId('smart-reader-stripe-r2-selected').textContent).toBe('Selected');
});

/** The route; `answers[n]` settles its read number n. */
function openRoute() {
  const answers: { resolve(methods: PaymentMethodDescriptor[]): void; reject(error: Error): void }[] = [];
  mocks.paymentMethods.mockImplementation(() => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }));
  const { unmount } = render(<CardReadersSettingsRoute />);
  return { answers, unmount, fail: (n: number, message: string) => act(async () => answers[n].reject(new Error(message))) };
}
const online = () => act(() => { window.dispatchEvent(new Event('online')); });

test('C-1: Try again after a failed read loads the readers', async () => {
  const { answers, fail } = openRoute();
  await fail(0, 'Network down');
  expect(screen.getByTestId('card-readers-error').textContent).toBe("Could not load the store's card readers: Network down");
  expect(classesOf('card-readers-retry')).toContain('self-start');
  fireEvent.click(screen.getByText('Try again'));
  expect(screen.getByTestId('card-readers-loading').textContent).toBe('Loading…');
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(2);
  await act(async () => answers[1].resolve(methods));
  expect(screen.getByTestId('smart-reader-stripe-r1')).not.toBeNull();
  expect(screen.queryByTestId('card-readers-retry')).toBeNull();
});

test('C-1: the error is gone by the time Try again asks the store', async () => {
  const { fail } = openRoute();
  await fail(0, 'Network down');
  const shown: boolean[][] = [];
  mocks.paymentMethods.mockImplementation(() => {
    shown.push(['card-readers-error', 'card-readers-loading'].map(id => screen.queryByTestId(id) !== null));
    return new Promise(() => {});
  });
  fireEvent.click(screen.getByText('Try again'));
  expect(shown).toEqual([[false, true]]);
});

test('C-2: a second failure shows its own message and keeps Try again', async () => {
  const { fail } = openRoute();
  await fail(0, 'Network down');
  fireEvent.click(screen.getByTestId('card-readers-retry'));
  await fail(1, 'Store asleep');
  expect(screen.getByTestId('card-readers-error').textContent).toContain('Store asleep');
  expect(screen.getByTestId('card-readers-retry')).not.toBeNull();
});

test('C-3: a connection that comes back while the error shows reads again, once', async () => {
  const { fail } = openRoute();
  await fail(0, 'Network down');
  act(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('online')); });
  expect(screen.getByTestId('card-readers-loading')).not.toBeNull();
  online();
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(2);
});

test('C-3: a connection that drops and comes back just as the page starts to load reads once', async () => {
  mocks.paymentMethods.mockRejectedValueOnce(new Error('Network down')).mockImplementation(() => new Promise(() => {}));
  let again = false;
  // Called once the page is drawn and before its effects: the error's listener is still there.
  const drawn = () => {
    if (!again || !screen.queryByTestId('card-readers-loading')) return;
    again = false;
    window.dispatchEvent(new Event('online'));
  };
  render(<Profiler id="page" onRender={drawn}><CardReadersSettingsRoute /></Profiler>);
  await screen.findByTestId('card-readers-error');
  again = true;
  online();
  expect(again).toBe(false);
  expect(screen.getByTestId('card-readers-loading')).not.toBeNull();
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(2);
});

test('C-4: a connection that comes back during the first read or after a good answer reads nothing', async () => {
  const { answers } = openRoute();
  online();
  await act(async () => answers[0].resolve(methods));
  online();
  expect(screen.getByTestId('card-readers-smart')).not.toBeNull();
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(1);
});

test('C-4: a connection that comes back after Try again loaded the readers leaves them on the page', async () => {
  const { answers, fail } = openRoute();
  await fail(0, 'Network down');
  fireEvent.click(screen.getByText('Try again'));
  await act(async () => answers[1].resolve(methods));
  online();
  expect(screen.getByTestId('smart-reader-stripe-r1')).not.toBeNull();
  expect(screen.queryByTestId('card-readers-loading')).toBeNull();
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(2);
});

test('C-5: leaving the page during the second read leaves no error and no listener', async () => {
  const errors = vi.spyOn(console, 'error');
  const { fail, unmount } = openRoute();
  await fail(0, 'Network down');
  online();
  unmount();
  await fail(1, 'Store asleep');
  online();
  expect(mocks.paymentMethods).toHaveBeenCalledTimes(2);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});
