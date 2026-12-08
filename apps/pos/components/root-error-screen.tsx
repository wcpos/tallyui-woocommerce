// v2 apps/main/components/root-error.tsx (3a27435): a crash above every route. Try again remounts the tree and keeps
// all data; the reset counts what never reached the server first. Views swap in place: no dialog or portal, since the
// PortalHost may be what crashed. English constants, as route-error-screen.tsx.
import { Component, useState, type JSX, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Card, Text } from '@tallyui/components';
import { checkLocalData, type LocalDataCheck } from '../lib/local-data-check';
import { describeResetConfirm, scheduleLocalDataReset } from '../lib/local-data-reset';
import { useIsWide } from '../lib/layout/wide';
import { AlertGlyph } from './route-error-screen';

export interface RootErrorActions { check?: () => Promise<LocalDataCheck>; schedule?: () => boolean; reload?: () => void }

/** A failed check must never read as "nothing is waiting": describeResetConfirm names it as unchecked. */
const COULD_NOT_CHECK: LocalDataCheck = { unsent: 0, localOnly: 0, unchecked: ['this device'] };

export function RootErrorScreen({
  error, retry,
  // The providers are unmounted, so no orders store is active: checkLocalData opens each database itself.
  check = () => checkLocalData({ active: null }),
  schedule = () => scheduleLocalDataReset(),
  reload = () => globalThis.location?.reload(),
}: { error: unknown; retry: () => void } & RootErrorActions): JSX.Element {
  const wide = useIsWide();
  const [confirm, setConfirm] = useState<LocalDataCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  async function start() {
    setChecking(true);
    let result: LocalDataCheck;
    try { result = await check(); } catch { result = COULD_NOT_CHECK; }
    setChecking(false);
    setConfirm(result);
  }
  // LocalDataResetGate clears on the next load, so no database is removed under a half-mounted tree.
  function reset() {
    if (schedule()) { reload(); return; }
    setConfirm(null);
    setFailed(true);
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="grow items-center justify-center p-4">
      {confirm ? (
        <Card testID="root-error-confirm" className={`w-full max-w-md gap-4 ${wide ? 'p-8' : 'p-4'}`}>
          <Text role="heading" className="text-xl font-semibold text-foreground">Reset app data and restart?</Text>
          <Text testID="root-error-confirm-body" className="text-sm text-muted-foreground">{describeResetConfirm(confirm)}</Text>
          <Button testID="root-error-confirm-reset" variant="destructive" className="w-full" onPress={reset}><Text>Reset and restart</Text></Button>
          <Button testID="root-error-confirm-cancel" variant="outline" className="w-full" onPress={() => setConfirm(null)}><Text>Cancel</Text></Button>
        </Card>
      ) : (
        <Card testID="root-error-screen" className={`w-full max-w-md items-center gap-4 ${wide ? 'p-8' : 'p-4'}`}>
          <View className="size-14 items-center justify-center rounded-full bg-destructive/15">
            <AlertGlyph size={28} strokeWidth={1.5} className="text-destructive" />
          </View>
          <Text role="heading" testID="root-error-title" className="text-center text-xl font-semibold text-foreground">Something went wrong</Text>
          <Text testID="root-error-line" className="text-center text-sm text-muted-foreground">Try again keeps everything on this device.</Text>
          <Text testID="root-error-detail" selectable className="w-full rounded-md bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">{String(error)}</Text>
          {failed ? <Text testID="root-error-reset-failed" className="text-center text-sm text-destructive">Could not schedule the reset. Close the app completely, open it again, and retry.</Text> : null}
          <Button testID="root-error-retry" className="w-full" disabled={checking} onPress={retry}><Text>Try again</Text></Button>
          <Button testID="root-error-reset" variant="outline" className="w-full" disabled={checking} onPress={() => { void start(); }}>
            <Text>Reset app data and restart</Text>
          </Button>
        </Card>
      )}
    </ScrollView>
  );
}

export class RootErrorBoundary extends Component<{ children: ReactNode } & RootErrorActions, { error?: unknown }> {
  state: { error?: unknown } = {};
  // A thrown undefined or null still shows the screen, rather than re-rendering the children that threw.
  static getDerivedStateFromError(error: unknown) { return { error: error ?? new Error(String(error)) }; }
  retry = () => { this.setState({ error: undefined }); };
  render() {
    const { children, check, schedule, reload } = this.props;
    if (this.state.error === undefined) return children;
    return <RootErrorScreen error={this.state.error} retry={this.retry} check={check} schedule={schedule} reload={reload} />;
  }
}
