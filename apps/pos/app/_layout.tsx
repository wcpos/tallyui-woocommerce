import '../global.css';
import { Stack, usePathname, useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import type { ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { PortalHost } from '@tallyui/primitives';
import { SessionProvider } from '../lib/auth/session-context';
import { AreaMemoryProvider } from '../lib/area-memory';
import { SessionOnlineStatusProvider } from '../lib/online/online-status';
import { OnlineStatusLogger } from '../lib/online/online-status-logger';
import { CatalogueProvider } from '../lib/catalogue/catalogue-context';
import { StoreSettingsProvider } from '../lib/sale/store-settings-context';
import { OutboxProvider } from '../lib/sale/outbox-context';
import { AppScanHub } from '../lib/scan/app-scan-hub';
import { RegisterProvider } from '../lib/register/register-context';
import { UnreadLogsProvider } from '../lib/logs/unread-errors';
import { Toaster } from '../components/toaster';
import { LiveTabGate } from '../components/live-tab-gate';
import { LocalDataResetGate } from '../components/local-data-reset-gate';
import { RootErrorBoundary } from '../components/root-error-screen';
import { AppFrame } from '../components/app-rail';
import { ReceiptEmailSender } from '../components/receipt-email-sender';
import { UpdateRequiredGate } from '../components/update-required';
import { UpgradeRequiredGate } from '../components/upgrade-required';
import { railNavigation } from '../lib/layout/rail-routes';
import { useIsWide } from '../lib/layout/wide';
import { applyStoredTheme } from '../lib/theme/theme-setting';
import { ScaleSettingProvider } from '../lib/theme/scale-setting';
import { FontSettingProvider } from '../lib/theme/font-setting';

// Before the first render: this device's System/Light/Dark choice (Settings > Theme).
applyStoredTheme();

// v2's permanent drawer: the rail on wide windows, beside every signed-in area screen.
function RailFrame({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const wide = useIsWide();
  return <AppFrame wide={wide} pathname={pathname} onNavigate={(from, to) => {
    const step = railNavigation(from, to);
    if (step) router[step.method](step.href as Href);
  }}>{children}</AppFrame>;
}

export default function RootLayout() {
  // v2 clears before hydration, before any provider opens a database.
  return (
    // v2 apps/main/app/_layout.tsx:121: a root boundary round the whole tree, with Try again and a checked reset.
    <RootErrorBoundary>
    {/* Only the tab that holds the till goes on: the reset below deletes databases, so it needs them to itself too. */}
    <LiveTabGate>
    <LocalDataResetGate>
      {/* v2 contexts/scale: this device's Scale step (Settings > Theme), round the stack and the toaster. */}
      <ScaleSettingProvider>
        {/* This device's Fonts choice (Settings > Theme) for every Text: v2's useThemeType round the app (contexts/theme-traits/index.tsx:20-60). */}
        <FontSettingProvider>
        <StatusBar style="auto" />
        <SessionProvider>
          <AreaMemoryProvider>
          <SessionOnlineStatusProvider>
            <OnlineStatusLogger />
            {/* v2 hooks/use-currency-format.tsx:21-60: every money display reads the store's own position, separators,
                decimals and symbol. One store-settings fetch per site for every screen; PortalHost is inside it too. */}
            <StoreSettingsProvider>
            <CatalogueProvider>
              {/* v2 (app)/_layout.tsx: the scan hub sits above navigation, so a direct scanner stays open between screens. */}
              <AppScanHub>
              <OutboxProvider>
                <RegisterProvider>
                  <UnreadLogsProvider>
                    {/* v2 (app)/_layout.tsx:306-322: the gate sits below every provider, so it never unmounts the catalogue. */}
                    <UpdateRequiredGate><UpgradeRequiredGate>
                      <ReceiptEmailSender /><RailFrame><Stack screenOptions={{ headerShown: false }} /></RailFrame>
                    </UpgradeRequiredGate></UpdateRequiredGate>
                    <PortalHost />
                  </UnreadLogsProvider>
                </RegisterProvider>
              </OutboxProvider>
              </AppScanHub>
            </CatalogueProvider>
            </StoreSettingsProvider>
          </SessionOnlineStatusProvider>
          </AreaMemoryProvider>
        </SessionProvider>
        <Toaster />
        </FontSettingProvider>
      </ScaleSettingProvider>
    </LocalDataResetGate>
    </LiveTabGate>
    </RootErrorBoundary>
  );
}
