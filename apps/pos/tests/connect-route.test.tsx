import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ExpoRoot, router, Stack, useNavigationContainerRef } from 'expo-router';
import Connect from '../app/connect';

const { session, signInSaved } = vi.hoisted(() => {
  const site = { name: 'Store', home: 'https://shop.example', wpApiUrl: 'https://shop.example/wp-json', wcposApiUrl: '', authUrl: '' };
  const user = { id: 1, uuid: '12345678-1234-1234-1234-123456789aaa', displayName: 'Cashier' };
  const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresAt: 1791325400, user };
  const signInSaved = vi.fn<(home: string, uuid: string) => Promise<boolean>>();
  return { signInSaved, session: { session: null as object | null, signInSaved, savedSites: [{ site, cashiers: [{ site, tokens }] }],
    startSignIn: vi.fn(), startSignInAt: vi.fn(), removeSaved: vi.fn(), removeSavedSite: vi.fn() } };
});
vi.mock('../lib/auth/session-context', () => ({ useSession: () => session }));

// The real expo-router, no part of it replaced. Its published files are JSX over react-native, which Node cannot
// load, so esbuild compiles the package for the web as Metro does; React stays the one copy the test renders with.
vi.mock('expo-router', () => {
  const app = resolve(__dirname, '..');
  const code = execFileSync(resolve(app, 'node_modules/.bin/esbuild'), [
    resolve(app, 'node_modules/expo-router/build/index.js'), '--bundle', '--format=cjs', '--jsx=automatic',
    '--loader:.js=jsx', '--loader:.png=empty', '--loader:.css=empty', '--log-level=error',
    '--resolve-extensions=.web.tsx,.web.ts,.web.js,.tsx,.ts,.js,.json', '--alias:react-native=react-native-web',
    '--external:react', '--external:react-dom', '--external:react-native-web',
    '--define:process.env.EXPO_OS="web"', '--define:__DEV__=true',
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const module = { exports: {} as Record<string, unknown> };
  new Function('module', 'exports', 'require', code)(module, module.exports, createRequire(resolve(app, 'package.json')));
  return module.exports;
});

let tills = 0;
let mounts = 0;
let stack: () => string[] = () => [];

function Till() {
  useEffect(() => { tills += 1; mounts += 1; return () => { tills -= 1; }; }, []);
  return <div data-testid="till" />;
}
function Layout() {
  const navigation = useNavigationContainerRef();
  stack = () => navigation.getRootState()?.routes[0]?.state?.routes.map(route => route.name) ?? [];
  return <Stack screenOptions={{ headerShown: false }} />;
}
const routes: Record<string, unknown> = { './_layout.tsx': { default: Layout }, './connect.tsx': { default: Connect },
  './catalogue.tsx': { default: Till }, './orders.tsx': { default: () => <div data-testid="orders" /> } };
const context = Object.assign((id: string) => routes[id], { keys: () => Object.keys(routes), resolve: (id: string) => id, id: '0' });

// Opens the app at `first`, pushes `pushed` over it, then signs out: Connect replaces the page on top.
async function signedOut(first: string, pushed?: string) {
  window.history.replaceState(null, '', first);
  render(<ExpoRoot context={context} location={first} />);
  if (pushed) await act(async () => router.push(pushed));
  await act(async () => router.replace('/connect'));
}
const openPos = () => act(async () => { fireEvent.click(screen.getByText('Open POS')); });
// The browser goes back asynchronously, so a test that ended earlier would hand its popstate to the next one.
const atTheTill = () => waitFor(() => expect(window.location.pathname).toBe('/catalogue'));

beforeEach(() => {
  mounts = 0;
  // jsdom has none; React Navigation measures its container with one.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  signInSaved.mockResolvedValue(true);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ access_token: 'renewed', expires_in: 1800 })));
});
afterEach(() => { cleanup(); session.session = null; vi.resetAllMocks(); vi.unstubAllGlobals(); });

test.each([
  { name: 'the till under an area page', first: '/catalogue', pushed: '/orders', before: ['catalogue', 'connect'] },
  { name: 'the till only', first: '/catalogue', pushed: undefined, before: ['connect'] },
  { name: 'an area page only', first: '/orders', pushed: undefined, before: ['connect'] },
])('signed out on $name, Open POS leaves one till', async ({ first, pushed, before }) => {
  await signedOut(first, pushed);
  expect(stack()).toEqual(before);
  expect(tills).toBe(before.length - 1);
  await openPos();
  await atTheTill();
  expect(stack()).toEqual(['catalogue']);
  expect(tills).toBe(1);
  expect(screen.getAllByTestId('till')).toHaveLength(1);
});

test('Open POS navigates only after the sign-in has resolved', async () => {
  let resolveSignIn = () => {};
  signInSaved.mockReturnValue(new Promise<boolean>(done => { resolveSignIn = () => done(true); }));
  await signedOut('/catalogue', '/orders');
  await openPos();
  expect(signInSaved).toHaveBeenCalledWith('https://shop.example', '12345678-1234-1234-1234-123456789aaa');
  expect(stack()).toEqual(['catalogue', 'connect']);
  await act(async () => resolveSignIn());
  await atTheTill();
  expect(stack()).toEqual(['catalogue']);
});

test('a rejected sign-in does not navigate', async () => {
  signInSaved.mockRejectedValue(new Error('offline'));
  await signedOut('/catalogue', '/orders');
  await openPos();
  expect(screen.getByText('Could not sign in. Try again.')).not.toBeNull();
  expect(stack()).toEqual(['catalogue', 'connect']);
});

test('N-1: a sign-in that did nothing does not navigate and shows no error', async () => {
  let answer = (_signedIn: boolean) => {};
  signInSaved.mockReturnValue(new Promise<boolean>(done => { answer = done; }));
  await signedOut('/catalogue', '/orders');
  await openPos();
  const busy = () => screen.queryByTestId('open-pos-button')?.getAttribute('aria-disabled') === 'true';
  expect(busy()).toBe(true);
  await act(async () => answer(false));
  // Usable again: the answer has arrived.
  await waitFor(() => expect(busy()).toBe(false));
  expect(stack()).toEqual(['catalogue', 'connect']);
  expect(screen.queryByText('Could not sign in. Try again.')).toBeNull();
});

const signedIn = { site: { home: 'https://shop.example' } };
function open(location: string) {
  window.history.replaceState(null, '', location);
  render(<ExpoRoot context={context} location={location} />);
}

test('F1: signed in, the browser\'s Forward to Connect ends on the same till', async () => {
  await signedOut('/catalogue', '/orders');
  await openPos();
  await atTheTill();
  session.session = signedIn;
  const visited: string[] = [];
  const onPop = () => { visited.push(window.location.pathname); };
  window.addEventListener('popstate', onPop);
  try {
    await act(async () => window.history.forward());
    // One step only: the browser did reach Connect, and the router then rewrites that entry instead of stepping back.
    await waitFor(() => expect(visited).toEqual(['/connect']));
    await waitFor(() => expect(window.location.pathname).toBe('/catalogue'));
  } finally { window.removeEventListener('popstate', onPop); }
  await waitFor(() => expect(stack()).toEqual(['catalogue']));
  expect(screen.queryByText('Open POS')).toBeNull();
  expect(tills).toBe(1);
  expect(mounts).toBe(1);
});

test('F2: signed in, Connect with no till under it ends on one till', async () => {
  session.session = signedIn;
  open('/connect');
  await atTheTill();
  expect(stack()).toEqual(['catalogue']);
  expect(tills).toBe(1);
});

test('F3: signed in, a failed sign-in keeps its error on Connect', async () => {
  session.session = signedIn;
  open('/connect?error=unknown');
  await act(async () => {});
  expect(stack()).toEqual(['connect']);
  expect(screen.getByTestId('connect-error-message').textContent).toBe("The login didn't complete.");
  expect(tills).toBe(0);
});

test('F5: a session that comes after the first render does not navigate', async () => {
  open('/connect');
  await act(async () => {});
  session.session = signedIn;
  // Renders Connect again: it reads its search params.
  await act(async () => router.setParams({ again: '1' }));
  expect(window.location.search).toBe('?again=1');
  expect(stack()).toEqual(['connect']);
  expect(screen.getByText('Open POS')).not.toBeNull();
});

test('C-1: a saved user whose sign-in the store has ended reads Sign in again without a press', async () => {
  const ask = vi.fn<typeof fetch>(async () => Response.json({ error: 'invalid_grant' }));
  vi.stubGlobal('fetch', ask);
  open('/connect');
  await waitFor(() => expect(screen.getByText('Sign in again')).not.toBeNull());
  const renewals = ask.mock.calls.filter(([url]) => !String(url).includes('?wcpos=1'));
  expect(renewals).toHaveLength(1);
  expect(renewals[0][1]?.body).toBe(JSON.stringify({ refresh_token: 'refresh' }));
  expect(signInSaved).not.toHaveBeenCalled();
});

test('R-1: a saved site whose plugin is too old says so on its card', async () => {
  const ask = vi.fn<typeof fetch>(async url => Response.json(String(url).startsWith('https://shop.example/wp-json/?wcpos=1&')
    ? { namespaces: ['wcpos/v1'], wcpos_version: '1.9.0' } : { access_token: 'renewed', expires_in: 1800 }));
  vi.stubGlobal('fetch', ask);
  open('/connect');
  await waitFor(() => expect(screen.getByTestId('saved-site-outdated')).not.toBeNull());
  expect(ask.mock.calls.filter(([url]) => String(url).includes('?wcpos=1'))).toHaveLength(1);
  expect(screen.queryByText('Open POS')).toBeNull();
});
