// #728: a refusal with no recorded request holds the session. Asking again instead could go on for ever.
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConnectorUnauthorizedError } from '@tallyui/core';
import type { StoreSettingsState } from '@tallyui/pos';
import type { Session } from '../lib/auth/session';
import { useTillStoreSettings } from '../lib/sale/use-till-store-settings';

const retry = vi.fn();
// The same object on every call, as the library does.
const refused: StoreSettingsState = { state: 'error', error: new ConnectorUnauthorizedError('Refused', 401), retry };
vi.mock('@tallyui/pos', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/pos')>(),
  useStoreSettings: () => refused,
}));

const home = 'https://shop.example';
const session: Session = {
  site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
  tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('a refusal without a recorded request holds the session once and is not asked again', () => {
  const request = vi.fn(() => { throw new Error('Unexpected request'); });
  vi.stubGlobal('fetch', request);
  const hold = vi.fn();
  const heldOnce = () => {
    expect(hold.mock.calls).toEqual([['t1']]);
    expect(retry).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  };
  const { rerender } = renderHook(() => useTillStoreSettings(session, hold));
  heldOnce();
  rerender();
  rerender();
  heldOnce();
});
