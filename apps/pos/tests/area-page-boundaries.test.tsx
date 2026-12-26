// Each area page exports the error bar as its own route ErrorBoundary, so it mounts below the area navigator (v2 area-page.tsx:53-57).
import { expect, test, vi } from 'vitest';
import { AreaErrorBar } from '../components/inline-error-boundary';
import { RouteErrorScreen } from '../components/route-error-screen';

vi.mock('expo-router', () => ({ Redirect: () => null }));
// These page bodies pull in react-native Flow source Vitest cannot load; the boundary export does not depend on them.
vi.mock('../components/settings/theme-settings', () => ({ ThemeSettings: () => null }));
vi.mock('../components/performance-screen', () => ({ PerformanceScreen: () => null }));
vi.mock('../components/performance-sync', () => ({ PerformanceSync: () => null }));

test('each Settings page has the area error bar as its own route ErrorBoundary', async () => {
  const pages = await Promise.all([
    import('../app/settings/general'), import('../app/settings/tax'), import('../app/settings/printing'),
    import('../app/settings/card-readers'), import('../app/settings/barcode-scanning'), import('../app/settings/theme'),
  ]);
  for (const page of pages) expect(page.ErrorBoundary).toBe(AreaErrorBar);
});

test('each Store health page has the area error bar as its own route ErrorBoundary', async () => {
  const pages = await Promise.all([import('../app/health/database'), import('../app/health/performance'), import('../app/health/logs')]);
  for (const page of pages) expect(page.ErrorBoundary).toBe(AreaErrorBar);
});

test('Products, Coupons, Customers, Orders and Reports export the route error screen as ErrorBoundary', async () => {
  const pages = await Promise.all([import('../app/products'), import('../app/coupons'), import('../app/customers'),
    import('../app/orders'), import('../app/reports')]);
  for (const page of pages) expect(page.ErrorBoundary).toBe(RouteErrorScreen);
});
