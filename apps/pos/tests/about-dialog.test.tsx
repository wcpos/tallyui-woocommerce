import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { AppRail } from '../components/app-rail';
import { DrawerSheet } from '../components/drawer-content';
import { SOFTWARE_NAME, SOFTWARE_VERSION } from '../lib/software';

let catalogue: { connector: ReturnType<typeof createWooCommerceConnector> } | null = null;
vi.mock('../lib/catalogue/catalogue-context', () => ({ useCatalogue: () => ({ catalogue }) }));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ session: { site: { wcposApiUrl: 'https://store.test/wp-json/wcpos/v2' }, tokens: { accessToken: 'token' } } }),
}));

afterEach(() => { cleanup(); catalogue = null; vi.unstubAllGlobals(); });

test("the rail's version opens the About dialog with the app version and the platform", () => {
  render(<><AppRail active="pos" onNavigate={vi.fn()} /><PortalHost /></>);
  expect(screen.queryByTestId('about-dialog')).toBeNull();
  fireEvent.click(screen.getByTestId('drawer-version-button'));
  expect(screen.getByTestId('about-dialog-title').textContent).toBe(`About ${SOFTWARE_NAME}`);
  expect(screen.getByTestId('about-dialog-application').textContent).toContain('Application');
  expect(screen.getByTestId('about-dialog-app-version').textContent).toBe(`App Version${SOFTWARE_VERSION}`);
  expect(screen.getByTestId('about-dialog-platform').textContent).toBe('PlatformWeb');
});

test('the About dialog leaves out what this app has no data for', () => {
  render(<><AppRail active="pos" onNavigate={vi.fn()} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('drawer-version-button'));
  expect(screen.queryByText('Server')).toBeNull();
  expect(screen.queryByText('WordPress')).toBeNull();
  expect(screen.queryByText('License')).toBeNull();
  expect(screen.queryByText('Release notes')).toBeNull();
  expect(within(screen.getByTestId('about-dialog')).getAllByTestId(/^about-dialog-(app-version|platform)$/)).toHaveLength(2);
});

test('Close shuts the About dialog', () => {
  render(<><AppRail active="pos" onNavigate={vi.fn()} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('drawer-version-button'));
  fireEvent.click(screen.getByTestId('about-dialog-close'));
  expect(screen.queryByTestId('about-dialog')).toBeNull();
});

test("the phone drawer's version opens the About dialog over the drawer", () => {
  const onOpenChange = vi.fn();
  render(<><DrawerSheet open onOpenChange={onOpenChange} /><PortalHost /></>);
  fireEvent.click(screen.getByTestId('drawer-version-button'));
  expect(screen.queryByTestId('about-dialog')).not.toBeNull();
  expect(screen.queryByTestId('drawer-panel')).not.toBeNull();
  expect(screen.getByTestId('about-dialog-app-version').textContent).toBe(`App Version${SOFTWARE_VERSION}`);
  expect(onOpenChange).not.toHaveBeenCalled();
});

async function openAbout(response: Response) {
  catalogue = { connector: createWooCommerceConnector() };
  const request = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', request);
  render(<><AppRail active="pos" onNavigate={vi.fn()} /><PortalHost /></>);
  expect(request).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByTestId('drawer-version-button')); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('https://store.test/wp-json/wcpos/v2/site');
}

test('opening About asks the store for its three server versions', async () => {
  await openAbout(Response.json({ wcpos_version: '1.10.20', wc_version: '10.5', wp_version: '6.9' }));
  const server = within(await screen.findByTestId('about-dialog-server'));
  expect(server.getByText('Server')).not.toBeNull();
  expect(server.getByTestId('about-dialog-wcpos').textContent).toBe('WCPOS plugin1.10.20');
  expect(server.getByTestId('about-dialog-woocommerce').textContent).toBe('WooCommerce10.5');
  expect(server.getByTestId('about-dialog-wordpress').textContent).toBe('WordPress6.9');
});

test('About prefers the Pro version and omits the missing WordPress version', async () => {
  await openAbout(Response.json({ wcpos_version: '1.10.20', wcpos_pro_version: '2.0.11', wc_version: '10.5' }));
  expect((await screen.findByTestId('about-dialog-wcpos-pro')).textContent).toBe('WCPOS Pro plugin2.0.11');
  expect(screen.queryByTestId('about-dialog-wcpos')).toBeNull();
  expect(screen.queryByTestId('about-dialog-wordpress')).toBeNull();
});

test.each([200, 500])('About omits Server when the site supplies no versions (HTTP %i)', async status => {
  await openAbout(Response.json({}, { status }));
  expect(screen.queryByTestId('about-dialog-server')).toBeNull();
});
