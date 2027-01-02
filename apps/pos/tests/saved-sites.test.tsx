import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as ReactNative from 'react-native';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PortalHost } from '@tallyui/primitives';
import { SavedSites, type SavedSitesProps } from '../components/saved-sites';
import { SessionExpiredError, type Session } from '../lib/auth/session';

const home = 'https://shop.example';
const site = { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` };
const second = {
  name: 'Second', home: 'https://second.example', wpApiUrl: 'https://second.example/wp-json',
  wcposApiUrl: 'https://second.example/wp-json/wcpos/v2', authUrl: 'https://second.example/wcpos-auth/',
};
const a: Session = {
  site,
  tokens: {
    accessToken: 'access-a', refreshToken: 'refresh-a', expiresAt: 1791239000 + 86400,
    user: { id: 1, uuid: '12345678-1234-1234-1234-123456789aaa', displayName: 'Cashier A' },
  },
};
const b: Session = {
  site,
  tokens: {
    accessToken: 'access-b', refreshToken: 'refresh-b', expiresAt: 1791239000 + 86400,
    user: { id: 2, uuid: '12345678-1234-1234-1234-123456789bbb', displayName: '' },
  },
};
const aUuid = a.tokens.user.uuid, bUuid = b.tokens.user.uuid;
const c: Session = {
  site: second,
  tokens: {
    accessToken: 'access-c', refreshToken: 'refresh-c', expiresAt: 1791239000 + 86400,
    user: { id: 3, uuid: '12345678-1234-1234-1234-123456789ccc', displayName: 'Cashier C' },
  },
};
const cUuid = c.tokens.user.uuid;
const d: Session = {
  site: second,
  tokens: {
    accessToken: 'access-d', refreshToken: 'refresh-d', expiresAt: 1791239000 + 86400,
    user: { id: 4, uuid: '12345678-1234-1234-1234-123456789ddd', displayName: 'Cashier D' },
  },
};
const dUuid = d.tokens.user.uuid;
const onOpenPos = vi.fn<SavedSitesProps['onOpenPos']>();
const signInEnded = vi.fn<SavedSitesProps['signInEnded']>();
const onSignInAt = vi.fn(), onRemoveUser = vi.fn(), onRemoveSite = vi.fn();
beforeEach(async () => {
  onOpenPos.mockResolvedValue(undefined);
  signInEnded.mockResolvedValue(false);
  render(<><SavedSites sites={[{ site, cashiers: [a, b] }]} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>);
  await act(async () => {});
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function renderTwo(secondCashiers: Session[] = [c]) {
  cleanup();
  render(<><SavedSites sites={[{ site, cashiers: [a, b] }, { site: second, cashiers: secondCashiers }]} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>);
  await act(async () => {});
}

test("shows the saved store and its users in v2's words", () => {
  expect(screen.getByTestId('saved-site-name').textContent).toBe('Store');
  expect(screen.getByTestId('saved-site-url').textContent).toBe(home);
  for (const label of ['WordPress users', 'Cashier A', 'Unknown user', 'Add another user', 'Open POS']) {
    expect(screen.getByText(label)).not.toBeNull();
  }
  expect(screen.getByTestId(`saved-user-status-${aUuid}`).textContent).toBe('Signed in');
  expect(screen.getByTestId(`saved-user-status-${bUuid}`).textContent).toBe('Signed in');
  expect(screen.getByTestId('saved-site-menu').getAttribute('aria-label')).toBe('Actions');
  expect(screen.getByTestId(`saved-user-remove-${aUuid}`).getAttribute('aria-label')).toBe('Remove Cashier A');
  expect(document.querySelector('[data-testid^="saved-user-reauth-"]')).toBeNull();
});

test('says signed-out users stay saved until removed', () => {
  expect(screen.getByTestId('saved-users-note').textContent).toBe('Signed-out users stay saved on this device until you remove them.');
});

test('Open POS signs in the first user, or the one picked', async () => {
  expect(screen.getByTestId(`saved-user-select-${aUuid}`).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByTestId(`saved-user-select-${bUuid}`).getAttribute('aria-checked')).toBe('false');
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(onOpenPos).toHaveBeenCalledWith(home, aUuid);
  fireEvent.click(screen.getByTestId(`saved-user-select-${bUuid}`));
  expect(screen.getByTestId(`saved-user-select-${bUuid}`).getAttribute('aria-checked')).toBe('true');
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(onOpenPos).toHaveBeenLastCalledWith(home, bUuid);
});

const radio = (uuid: string) => screen.getByTestId(`saved-user-select-${uuid}`);

test('ArrowDown and ArrowRight move to the next user, select it, and wrap at the end', () => {
  cleanup();
  render(<><SavedSites sites={[{ site, cashiers: [a, b, c] }]} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>);
  radio(aUuid).focus();
  fireEvent.keyDown(radio(aUuid), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(radio(bUuid));
  expect(radio(bUuid).getAttribute('aria-checked')).toBe('true');
  expect(radio(aUuid).getAttribute('aria-checked')).toBe('false');
  fireEvent.keyDown(radio(bUuid), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(radio(cUuid));
  expect(radio(cUuid).getAttribute('aria-checked')).toBe('true');
  fireEvent.keyDown(radio(cUuid), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(radio(aUuid));
  expect(radio(aUuid).getAttribute('aria-checked')).toBe('true');
});

test('ArrowUp and ArrowLeft move to the previous user and wrap at the start', () => {
  cleanup();
  render(<><SavedSites sites={[{ site, cashiers: [a, b, c] }]} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>);
  radio(aUuid).focus();
  fireEvent.keyDown(radio(aUuid), { key: 'ArrowUp' });
  expect(document.activeElement).toBe(radio(cUuid));
  expect(radio(cUuid).getAttribute('aria-checked')).toBe('true');
  fireEvent.keyDown(radio(cUuid), { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(radio(bUuid));
  expect(radio(bUuid).getAttribute('aria-checked')).toBe('true');
});

test("only the selected user's radio is a Tab stop", () => {
  expect(radio(aUuid).getAttribute('tabindex')).toBe('0');
  expect(radio(bUuid).getAttribute('tabindex')).toBe('-1');
  fireEvent.click(radio(bUuid));
  expect(radio(bUuid).getAttribute('tabindex')).toBe('0');
  expect(radio(aUuid).getAttribute('tabindex')).toBe('-1');
});

test('an arrow never signs a user in', async () => {
  radio(aUuid).focus();
  await act(async () => {
    fireEvent.keyDown(radio(aUuid), { key: 'ArrowDown' });
    fireEvent.keyDown(radio(bUuid), { key: 'ArrowRight' });
    fireEvent.keyDown(radio(aUuid), { key: 'ArrowUp' });
    fireEvent.keyDown(radio(bUuid), { key: 'ArrowLeft' });
  });
  expect(onOpenPos).not.toHaveBeenCalled();
});

test("keys other than the arrows, and arrows on a row's buttons, leave the selection alone", () => {
  fireEvent.keyDown(radio(aUuid), { key: 'Home' });
  expect(radio(aUuid).getAttribute('aria-checked')).toBe('true');
  fireEvent.keyDown(screen.getByTestId(`saved-user-remove-${aUuid}`), { key: 'ArrowDown' });
  expect(radio(aUuid).getAttribute('aria-checked')).toBe('true');
  expect(radio(bUuid).getAttribute('aria-checked')).toBe('false');
});

test('a refused user reads Sign in again and offers Re-authenticate', async () => {
  onOpenPos.mockRejectedValue(new SessionExpiredError());
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(screen.getByTestId(`saved-user-status-${aUuid}`).textContent).toBe('Sign in again');
  expect(screen.getByTestId('open-pos-button').getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByTestId(`saved-user-reauth-${aUuid}`));
  expect(onSignInAt).toHaveBeenCalledWith(site);
});

test('another sign-in failure says Could not sign in', async () => {
  onOpenPos.mockRejectedValue(new Error('offline'));
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(screen.getByTestId('saved-open-pos-error').textContent).toBe('Could not sign in. Try again.');
  expect(screen.getByTestId(`saved-user-status-${aUuid}`).textContent).toBe('Signed in');
});

test('removing a user asks first', () => {
  fireEvent.click(screen.getByTestId(`saved-user-remove-${aUuid}`));
  expect(screen.getByText('Remove Cashier A')).not.toBeNull();
  expect(screen.getByText('Are you sure you want to remove this user? Removing a user from the POS will not affect any data on the server.')).not.toBeNull();
  expect(onRemoveUser).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('saved-user-remove-cancel'));
  expect(onRemoveUser).not.toHaveBeenCalled();
  expect(screen.queryByTestId('saved-user-remove-confirm')).toBeNull();
  expect(screen.queryByText('Remove Cashier A')).toBeNull();
  fireEvent.click(screen.getByTestId(`saved-user-remove-${aUuid}`));
  fireEvent.click(screen.getByTestId('saved-user-remove-confirm'));
  expect(onRemoveUser).toHaveBeenCalledExactlyOnceWith(home, aUuid);
});

test('removing the site asks first', () => {
  fireEvent.click(screen.getByTestId('saved-site-menu'));
  fireEvent.click(screen.getByTestId('saved-site-remove'));
  expect(screen.getByText('Remove site')).not.toBeNull();
  expect(screen.getByText('Remove store and associated users?')).not.toBeNull();
  expect(onRemoveSite).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('saved-site-remove-cancel'));
  expect(onRemoveSite).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('saved-site-menu'));
  fireEvent.click(screen.getByTestId('saved-site-remove'));
  fireEvent.click(screen.getByTestId('saved-site-remove-confirm'));
  expect(onRemoveSite).toHaveBeenCalledExactlyOnceWith(home);
});

test('Remove site carries the trash icon', () => {
  fireEvent.click(screen.getByTestId('saved-site-menu'));
  const item = screen.getByTestId('saved-site-remove');
  const icon = within(item).getByTestId('saved-site-remove-icon');
  expect(icon.compareDocumentPosition(within(item).getByText('Remove site')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('Add another user starts a sign-in at the saved store', () => {
  fireEvent.click(screen.getByTestId('saved-add-user'));
  expect(onSignInAt).toHaveBeenCalledExactlyOnceWith(site);
});

test('one site shows no heading, fold or users badge', () => {
  expect(screen.queryByTestId('saved-sites-heading')).toBeNull();
  expect(screen.queryByTestId('saved-site-trigger')).toBeNull();
  expect(screen.queryByTestId('saved-site-users')).toBeNull();
});

test('several sites fold under Your sites with the first open', async () => {
  await renderTwo();
  expect(screen.getByTestId('saved-sites-heading').textContent).toBe('Your sites');
  const cards = screen.getAllByTestId('saved-site');
  expect(cards).toHaveLength(2);
  expect(within(cards[0]).getByTestId('open-pos-button')).not.toBeNull();
  expect(within(cards[1]).queryByTestId('open-pos-button')).toBeNull();
  expect(screen.getAllByTestId('saved-site-users').map(badge => badge.textContent)).toEqual(['2 users', '1 user']);
  const triggers = screen.getAllByTestId('saved-site-trigger');
  expect(triggers.map(trigger => trigger.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
  expect(within(triggers[0]).getByText('Store')).not.toBeNull();
  expect(within(triggers[0]).getByText(home)).not.toBeNull();
  expect(within(triggers[1]).getByText('Second')).not.toBeNull();
  expect(within(triggers[1]).getByText('https://second.example')).not.toBeNull();
});

test('opening the second site folds the first', async () => {
  await renderTwo();
  const triggers = screen.getAllByTestId('saved-site-trigger');
  fireEvent.click(triggers[1]);
  const cards = screen.getAllByTestId('saved-site');
  expect(within(cards[1]).getByTestId('open-pos-button')).not.toBeNull();
  expect(within(cards[0]).queryByTestId('open-pos-button')).toBeNull();
  expect(triggers.map(trigger => trigger.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  await act(async () => { fireEvent.click(within(cards[1]).getByTestId('open-pos-button')); });
  expect(onOpenPos).toHaveBeenCalledWith('https://second.example', cUuid);
});

test('a fold keeps the picked cashier', async () => {
  await renderTwo();
  fireEvent.click(screen.getByTestId(`saved-user-select-${bUuid}`));
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[0]);
  expect(screen.queryByTestId('open-pos-button')).toBeNull();
  expect(screen.queryByTestId(`saved-user-select-${bUuid}`)).toBeNull();
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[0]);
  expect(screen.getByTestId(`saved-user-select-${bUuid}`).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByTestId(`saved-user-select-${aUuid}`).getAttribute('aria-checked')).toBe('false');
});

test('a pick in the second site stays with that site', async () => {
  await renderTwo([c, d]);
  const checked = (uuid: string) => screen.getByTestId(`saved-user-select-${uuid}`).getAttribute('aria-checked');
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[1]);
  fireEvent.click(screen.getByTestId(`saved-user-select-${dUuid}`));
  expect([checked(dUuid), checked(cUuid)]).toEqual(['true', 'false']);
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[0]);
  expect([checked(aUuid), checked(bUuid)]).toEqual(['true', 'false']);
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[1]);
  expect([checked(dUuid), checked(cUuid)]).toEqual(['true', 'false']);
});

function renderFolded(sites: SavedSitesProps['sites'], onExpand = vi.fn()) {
  cleanup();
  const ui = (collapsed: boolean) => <><SavedSites sites={sites} collapsed={collapsed} onExpand={onExpand} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>;
  const { rerender } = render(ui(true));
  return { onExpand, unfold: () => rerender(ui(false)) };
}

test('a folded single site keeps its header and hides its body; expanding it calls onExpand', () => {
  const { onExpand } = renderFolded([{ site, cashiers: [a, b] }]);
  const trigger = screen.getByTestId('saved-site-trigger');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(within(trigger).getByTestId('saved-site-name').textContent).toBe('Store');
  expect(screen.queryByTestId('open-pos-button')).toBeNull();
  expect(screen.queryByTestId(`saved-user-select-${aUuid}`)).toBeNull();
  expect(screen.queryByTestId('saved-sites-heading')).toBeNull();
  expect(onExpand).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(onExpand).toHaveBeenCalledOnce();
});

test('a folded single site opens again once the form closes', () => {
  const { unfold } = renderFolded([{ site, cashiers: [a, b] }]);
  fireEvent.click(screen.getByTestId('saved-site-trigger'));
  unfold();
  expect(screen.queryByTestId('saved-site-trigger')).toBeNull();
  expect(screen.getByTestId('open-pos-button')).not.toBeNull();
  expect(screen.getByTestId(`saved-user-select-${aUuid}`).getAttribute('aria-checked')).toBe('true');
});

test('with the form open, two sites are both folded and expanding one calls onExpand', () => {
  const { onExpand, unfold } = renderFolded([{ site, cashiers: [a, b] }, { site: second, cashiers: [c] }]);
  expect(screen.getByTestId('saved-sites-heading').textContent).toBe('Your sites');
  const triggers = () => screen.getAllByTestId('saved-site-trigger').map(trigger => trigger.getAttribute('aria-expanded'));
  expect(triggers()).toEqual(['false', 'false']);
  expect(screen.queryByTestId('open-pos-button')).toBeNull();
  fireEvent.click(screen.getAllByTestId('saved-site-trigger')[1]);
  expect(onExpand).toHaveBeenCalledOnce();
  unfold();
  expect(triggers()).toEqual(['false', 'true']);
  expect(within(screen.getAllByTestId('saved-site')[1]).getByTestId('open-pos-button')).not.toBeNull();
});

// Draws the sites afresh, past the render in beforeEach; `redraw` is the same page with other sites.
async function draw(sites: SavedSitesProps['sites'], answer: SavedSitesProps['signInEnded'], folded = false,
  pluginOutdated?: SavedSitesProps['pluginOutdated']) {
  cleanup();
  signInEnded.mockReset().mockImplementation(answer);
  const ui = (next: SavedSitesProps['sites'], collapsed = false) => <><SavedSites sites={next} collapsed={collapsed}
    signInEnded={signInEnded} pluginOutdated={pluginOutdated} onOpenPos={onOpenPos} onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} /><PortalHost /></>;
  const { rerender } = render(ui(sites, folded));
  await act(async () => {});
  return { redraw: (next: SavedSitesProps['sites']) => act(async () => rerender(ui(next))) };
}
const status = (uuid: string) => screen.getByTestId(`saved-user-status-${uuid}`).textContent;
const openDisabled = () => screen.getByTestId('open-pos-button').getAttribute('aria-disabled') === 'true';
const toggle = (index: number) => act(async () => { fireEvent.click(screen.getAllByTestId('saved-site-trigger')[index]); });
const askedAbout = () => signInEnded.mock.calls.map(([cashier]) => cashier);
function held<T = boolean>() {
  let answer = (_ended: T) => {};
  const promise = new Promise<T>(done => { answer = done; });
  return { promise, answer: (ended: T) => act(async () => answer(ended)) };
}

test('U-1: a saved user the store refuses reads Sign in again without a press, the other stays signed in', async () => {
  await draw([{ site, cashiers: [a, b] }], async cashier => cashier === b);
  expect([status(aUuid), status(bUuid)]).toEqual(['Signed in', 'Sign in again']);
  expect(screen.getByTestId(`saved-user-reauth-${bUuid}`)).not.toBeNull();
  expect(screen.queryByTestId(`saved-user-reauth-${aUuid}`)).toBeNull();
  expect(askedAbout()).toEqual([a, b]);
  fireEvent.click(radio(bUuid));
  expect(openDisabled()).toBe(true);
  fireEvent.click(radio(aUuid));
  expect(openDisabled()).toBe(false);
  expect(signInEnded).toHaveBeenCalledTimes(2);
  expect(onOpenPos).not.toHaveBeenCalled();
});

test('K-1: only the pending user shows a spinner and Open POS stays enabled until refusal', async () => {
  const check = held();
  await draw([{ site, cashiers: [a, b] }], cashier => cashier === a ? check.promise : Promise.resolve(false));
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  expect(screen.queryByTestId(`saved-user-status-${aUuid}`)).toBeNull();
  expect(status(bUuid)).toBe('Signed in');
  expect(screen.queryByTestId(`saved-user-checking-${bUuid}`)).toBeNull();
  expect(openDisabled()).toBe(false);
  await check.answer(true);
  expect([status(aUuid), status(bUuid)]).toEqual(['Sign in again', 'Signed in']);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).toBeNull();
  expect(openDisabled()).toBe(true);
});

test('K-2: a false answer replaces the spinner with Signed in', async () => {
  const check = held();
  await draw([{ site, cashiers: [a] }], () => check.promise);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  await check.answer(false);
  expect(status(aUuid)).toBe('Signed in');
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).toBeNull();
});

test('K-3: the first render shows a spinner without a badge', () => {
  cleanup();
  signInEnded.mockReturnValue(held().promise);
  render(<SavedSites sites={[{ site, cashiers: [a] }]} signInEnded={signInEnded} onOpenPos={onOpenPos}
    onSignInAt={onSignInAt} onRemoveUser={onRemoveUser} onRemoveSite={onRemoveSite} />);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  expect(screen.queryByTestId(`saved-user-status-${aUuid}`)).toBeNull();
});

test('K-4: Open POS refusal replaces the spinner while the check is pending', async () => {
  onOpenPos.mockRejectedValue(new SessionExpiredError());
  await draw([{ site, cashiers: [a] }], () => held().promise);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(status(aUuid)).toBe('Sign in again');
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).toBeNull();
});

test('K-5: an answer while folded is shown on unfolding without another check', async () => {
  const check = held();
  await draw([{ site, cashiers: [a] }, { site: second, cashiers: [c] }], () => check.promise);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  await toggle(0);
  expect(screen.queryByTestId(`saved-user-${aUuid}`)).toBeNull();
  await check.answer(false);
  await toggle(0);
  expect(status(aUuid)).toBe('Signed in');
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).toBeNull();
  expect(askedAbout()).toEqual([a]);
});

test('K-6: a new sign-in shows a spinner until its own answer', async () => {
  const check = held();
  const { redraw } = await draw([{ site, cashiers: [a] }], cashier => cashier === a ? Promise.resolve(false) : check.promise);
  expect(status(aUuid)).toBe('Signed in');
  const again = { ...a, tokens: { ...a.tokens, refreshToken: 'refresh-a2' } };
  await redraw([{ site, cashiers: [again] }]);
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).not.toBeNull();
  expect(screen.queryByTestId(`saved-user-status-${aUuid}`)).toBeNull();
  await check.answer(false);
  expect(status(aUuid)).toBe('Signed in');
  expect(screen.queryByTestId(`saved-user-checking-${aUuid}`)).toBeNull();
  expect(askedAbout()).toEqual([a, again]);
});

test('U-3 guard: users the store does not refuse stay signed in, without a message', async () => {
  await draw([{ site, cashiers: [a, b] }], async () => false);
  expect([status(aUuid), status(bUuid)]).toEqual(['Signed in', 'Signed in']);
  expect(openDisabled()).toBe(false);
  expect(screen.queryByTestId('saved-open-pos-error')).toBeNull();
});

test('U-4: a folded site asks when it is unfolded, and a refusal outlives the fold', async () => {
  await draw([{ site, cashiers: [a, b] }, { site: second, cashiers: [c, d] }], async cashier => cashier === b);
  expect(askedAbout()).toEqual([a, b]);
  await toggle(0);
  expect(screen.queryByTestId(`saved-user-${bUuid}`)).toBeNull();
  await toggle(1);
  expect(askedAbout()).toEqual([a, b, c, d]);
  await toggle(0);
  expect([status(aUuid), status(bUuid)]).toEqual(['Signed in', 'Sign in again']);
  expect(signInEnded).toHaveBeenCalledTimes(4);
});

test('U-5: a new sign-in of the refused user is asked about again and clears the refusal', async () => {
  const { redraw } = await draw([{ site, cashiers: [a, b] }], async cashier => cashier.tokens.refreshToken === 'refresh-b');
  expect(status(bUuid)).toBe('Sign in again');
  const again = { ...b, tokens: { ...b.tokens, refreshToken: 'refresh-b2' } };
  await redraw([{ site, cashiers: [a, again] }]);
  expect([status(aUuid), status(bUuid)]).toEqual(['Signed in', 'Signed in']);
  expect(askedAbout()).toEqual([a, b, again]);
});

test('U-6: a refusal at one store leaves the same user at another store alone', async () => {
  // The same refresh token too, so that only the store tells them apart.
  const elsewhere = { ...a, site: second };
  await draw([{ site, cashiers: [a] }, { site: second, cashiers: [elsewhere] }], async cashier => cashier === a);
  expect(status(aUuid)).toBe('Sign in again');
  await toggle(1);
  expect(askedAbout()).toEqual([a, elsewhere]);
  expect(status(aUuid)).toBe('Signed in');
});

test('U-7: a refusal met by Open POS outlives the fold', async () => {
  onOpenPos.mockRejectedValue(new SessionExpiredError());
  await draw([{ site, cashiers: [a, b] }, { site: second, cashiers: [c] }], async () => false);
  await act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
  expect(status(aUuid)).toBe('Sign in again');
  await toggle(0);
  expect(screen.queryByTestId(`saved-user-${aUuid}`)).toBeNull();
  await toggle(0);
  expect([status(aUuid), status(bUuid)]).toEqual(['Sign in again', 'Signed in']);
  expect(openDisabled()).toBe(true);
});

test('U-8 guard: a late refusal of a removed user changes nothing', async () => {
  const check = held();
  const { redraw } = await draw([{ site, cashiers: [a, b] }], cashier => cashier === b ? check.promise : Promise.resolve(false));
  expect(askedAbout()).toEqual([a, b]);
  await redraw([{ site, cashiers: [a] }]);
  await check.answer(true);
  expect(screen.queryByTestId(`saved-user-${bUuid}`)).toBeNull();
  expect(status(aUuid)).toBe('Signed in');
  expect(openDisabled()).toBe(false);
  expect(screen.queryByTestId('saved-open-pos-error')).toBeNull();
});

test('U-9: a folded single site asks about its users once it is unfolded', async () => {
  const { redraw } = await draw([{ site, cashiers: [a, b] }], async () => false, true);
  expect(signInEnded).not.toHaveBeenCalled();
  await redraw([{ site, cashiers: [a, b] }]);
  expect(askedAbout()).toEqual([a, b]);
});

type PluginOutdated = NonNullable<SavedSitesProps['pluginOutdated']>;
const drawPlugin = (ask: PluginOutdated, sites: SavedSitesProps['sites'] = [{ site, cashiers: [a, b] }], folded = false) =>
  draw(sites, async () => false, folded, ask);
const box = () => screen.queryByTestId('saved-site-outdated');
const check = () => screen.getByTestId('saved-site-outdated-check');
const pressCheck = () => act(async () => { fireEvent.click(check()); });
const pressOpen = () => act(async () => { fireEvent.click(screen.getByTestId('open-pos-button')); });
function expectUsers() {
  expect(box()).toBeNull();
  expect(screen.getByRole('radiogroup')).not.toBeNull();
  expect(screen.getByTestId('saved-add-user')).not.toBeNull();
  expect(openDisabled()).toBe(false);
}
function expectBox() {
  expect(box()?.textContent).toContain('Update the WooCommerce POS plugin on this site to continue');
  expect(screen.queryByRole('radiogroup')).toBeNull();
  for (const id of ['saved-users-note', 'saved-add-user', 'open-pos-button']) expect(screen.queryByTestId(id)).toBeNull();
}

test('O-1: a site whose plugin is too old says so in place of its users and keeps its menu', async () => {
  const open = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  await drawPlugin(async () => true);
  expectBox();
  const link = screen.getByTestId('saved-site-outdated-docs');
  expect(link.textContent).toBe('Learn more');
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.wcpos.com/error-codes/AUTH331');
  fireEvent.click(screen.getByTestId('saved-site-menu'));
  expect(screen.getByTestId('saved-site-remove')).not.toBeNull();
});

test.each([false, undefined])('O-2 guard: the answer %s leaves the card as it is', async answer => {
  const ask = vi.fn<PluginOutdated>(async () => answer);
  await drawPlugin(ask);
  expect(ask).toHaveBeenCalledExactlyOnceWith(site);
  expectUsers();
});

test('O-3: Open POS works before the answer, and the answer then draws the box', async () => {
  const answer = held<boolean | undefined>();
  await drawPlugin(() => answer.promise);
  expectUsers();
  await pressOpen();
  expect(onOpenPos).toHaveBeenCalledExactlyOnceWith(home, aUuid);
  await answer.answer(true);
  expectBox();
});

test.each([false, undefined, true])('O-4: Check again asks once more, answer %s', async answer => {
  const again = held<boolean | undefined>();
  const ask = vi.fn<PluginOutdated>().mockResolvedValueOnce(true).mockReturnValueOnce(again.promise).mockResolvedValue(false);
  await drawPlugin(ask);
  expect(check().textContent).toBe('Check again');
  await pressCheck();
  expectBox();
  expect([check().textContent, check().getAttribute('aria-disabled')]).toEqual(['Checking…', 'true']);
  expect(ask).toHaveBeenCalledTimes(2);
  await again.answer(answer);
  if (!answer) return expectUsers();
  expectBox();
  expect(check().textContent).toBe('Check again');
  await pressCheck();
  expect(ask).toHaveBeenCalledTimes(3);
  expectUsers();
});

test('O-5: each site is asked about once, when it is first unfolded', async () => {
  const ask = vi.fn<PluginOutdated>(async asked => asked === site);
  const { redraw } = await drawPlugin(ask, [{ site, cashiers: [a] }, { site: second, cashiers: [c] }], true);
  expect(ask).not.toHaveBeenCalled();
  await redraw([{ site, cashiers: [a] }, { site: second, cashiers: [c] }]);
  expect(ask.mock.calls).toEqual([[site]]);
  expectBox();
  await toggle(1);
  expect(ask.mock.calls).toEqual([[site], [second]]);
  expectUsers();
  await toggle(0);
  expectBox();
  await toggle(1);
  expectUsers();
  expect(ask).toHaveBeenCalledTimes(2);
});

test('O-6: a running Open POS keeps its busy body, also over a fold, until the press has failed', async () => {
  const answer = held<boolean | undefined>();
  let fail = () => {};
  onOpenPos.mockReturnValue(new Promise<void>((_, reject) => { fail = () => reject(new Error('offline')); }));
  await drawPlugin(() => answer.promise, [{ site, cashiers: [a] }, { site: second, cashiers: [c] }]);
  await pressOpen();
  await answer.answer(true);
  expect(box()).toBeNull();
  expect(openDisabled()).toBe(true);
  await toggle(0);
  await toggle(0);
  expect(box()).toBeNull();
  expect(openDisabled()).toBe(true);
  await act(async () => fail());
  expectBox();
});

test('O-7 guard: an answer after the page is left causes no warning and no error', async () => {
  const warn = vi.spyOn(console, 'warn'), error = vi.spyOn(console, 'error');
  const answer = held<boolean | undefined>();
  const ask = vi.fn<PluginOutdated>(() => answer.promise);
  await drawPlugin(ask);
  expect(ask).toHaveBeenCalledOnce();
  cleanup();
  await answer.answer(true);
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

test('O-9: an open Remove question is not taken away by the answer', async () => {
  const answer = held<boolean | undefined>();
  await drawPlugin(() => answer.promise);
  fireEvent.click(screen.getByTestId(`saved-user-remove-${aUuid}`));
  await answer.answer(true);
  fireEvent.click(screen.getByTestId('saved-user-remove-confirm'));
  expect(onRemoveUser).toHaveBeenCalledExactlyOnceWith(home, aUuid);
  expectBox();
});
