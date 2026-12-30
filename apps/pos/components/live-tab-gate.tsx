import { useEffect, useSyncExternalStore, type JSX, type ReactNode } from 'react';
import { View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import { tillTab, type TillTab } from '../lib/live-tab';
import { GateScreen } from './gate-screen';

const OPEN_ELSEWHERE = { title: 'The till is open in another tab', description: 'Only one tab can run the register.', tone: 'muted' } as const;
// v2 core screens/main/parked-tab.tsx; its "The POS" is this app's "The till".
const SCREENS = {
  held: OPEN_ELSEWHERE,
  parked: OPEN_ELSEWHERE,
  leaving: OPEN_ELSEWHERE,
  taking: { title: 'Taking over…', description: 'Waiting for the other tab to hand over.', tone: 'muted' },
  blocked: { title: "The other tab isn't answering", description: 'Close it, or reload it, to continue here.', tone: 'warning' },
} as const;

const WAITING = {
  payment: 'Waiting for the other tab to finish a payment.',
  write: 'Waiting for the other tab to finish saving.',
} as const;

/** Draws the till only in the tab that holds it, so no other tab opens its databases. */
export function LiveTabGate({ children, tab = tillTab }: { children: ReactNode; tab?: TillTab }): JSX.Element | null {
  const state = useSyncExternalStore(tab.subscribe, tab.getState, tab.getState);
  const waitingFor = useSyncExternalStore(tab.subscribe, tab.getWaitingFor, tab.getWaitingFor);
  useEffect(() => { tab.start(); }, [tab]);
  if (state === 'live') return <>{children}</>;
  if (state === 'checking') return null;
  return (
    <View testID="parked-tab" className="flex-1">
      <GateScreen testID="parked-tab-content" {...SCREENS[state]} {...(waitingFor && { description: WAITING[waitingFor] })}>
        <Button testID="parked-tab-take-over" className="w-full" disabled={state !== 'held' && state !== 'parked'} onPress={() => tab.takeOver()}>
          <Text>Take over here</Text>
        </Button>
      </GateScreen>
    </View>
  );
}
