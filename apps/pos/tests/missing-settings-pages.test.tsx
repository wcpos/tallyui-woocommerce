// The pages of a start that could not open a settings list (#1076): each says so, and none offers a change that would be lost.
vi.mock('uniwind', () => ({ useCSSVariable: (names: string[]) => names.map(() => '#000000') }));
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRequestMetrics } from '@tallyui/database';
import HealthPerformance from '../app/health/performance';
import PrintingSettingsRoute from '../app/settings/printing';
import { BarcodeScanningSettings } from '../components/settings/barcode-scanning-settings';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ catalogue: null as object | null }));
vi.mock('expo-router', () => ({ Redirect: () => null }));
vi.mock('../lib/auth/session-context', () => {
  const value = { ready: true, session: { site: { name: 'Store' }, tokens: { accessToken: 't' } } };
  return { useSession: () => value };
});
vi.mock('../lib/auth/request-context', () => {
  const context = () => ({});
  return { useRequestContext: () => context };
});
vi.mock('../lib/catalogue/catalogue-context', () => ({
  useCatalogue: () => ({ catalogue: mocks.catalogue, products: [], status: 'ready' }),
}));
vi.mock('../components/performance-sync', () => ({ PerformanceSync: () => <span data-testid="performance-sync" /> }));

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('G-1: without the stored printers the page says so and offers no printer to add', () => {
  mocks.catalogue = { connector: {} };
  render(<PrintingSettingsRoute />);
  expect(screen.getByTestId('printers-missing').textContent)
    .toBe('The stored printers could not be loaded. Adding or removing printers is off until they can.');
  expect(screen.queryByTestId('printing-add-printer-button')).toBeNull();
  expect(screen.queryByTestId('printers-empty-state-title')).toBeNull();
  expect(screen.queryByTestId(/^printer-row-/)).toBeNull();
});

test('G-2: without the stored scanners the scanning page says so', () => {
  mocks.catalogue = { connector: {} };
  render(<BarcodeScanningSettings />);
  expect(screen.getByTestId('scanners-missing').textContent).toBe('The stored scanners could not be loaded.');
});

test('G-3: without a catalogue the scanning page does not claim that scanners are missing', () => {
  mocks.catalogue = null;
  render(<BarcodeScanningSettings />);
  expect(screen.queryByTestId('scanners-missing')).toBeNull();
});

test.each([['without', undefined], ['with', {}]])('G-4: the Performance page %s the stored sync interval', (_how, syncCadence) => {
  mocks.catalogue = { requestMetrics: createRequestMetrics(), cadence: {}, syncCadence };
  render(<HealthPerformance />);
  expect(screen.queryByTestId('sync-interval-missing')?.textContent)
    .toBe(syncCadence ? undefined : 'The sync interval could not be loaded. The balanced setting is used.');
  expect(screen.queryAllByTestId('performance-sync')).toHaveLength(syncCadence ? 1 : 0);
});
