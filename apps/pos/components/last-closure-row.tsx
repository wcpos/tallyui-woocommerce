import type { JSX } from 'react';
import { Pressable } from 'react-native';
import { Text } from '@tallyui/components';
import { formatClosureDate, type Closure } from '@tallyui/pos';
import { ChevronRightIcon } from './icons';
import { closureDay } from './till-strip';

/** v2 register-panel.tsx:642-668, "Closure 5 · Today 14:02 · $100.00": the register panel's way into its last closure, with `note` under it. No `counted` where the cashier may not see it. */
export function LastClosureRow({ closure, timezone, locale, counted, note, disabled, onPress }: {
  closure: Closure; timezone: string; locale: string; counted?: string | null; note?: string; disabled: boolean; onPress(): void;
}): JSX.Element {
  const closed = formatClosureDate(closure.closed_at, { timezone, locale });
  return <>
    <Pressable testID="register-panel-open-closure" accessibilityRole="button" disabled={disabled} onPress={onPress}
      className={`min-h-11 flex-row items-center justify-between gap-3 active:opacity-70 ${disabled ? 'opacity-50' : ''}`}>
      <Text className="flex-1 tabular-nums">{[`Closure ${closure.number}`, `${closureDay(closed, { timezone, locale })} ${closed.time}`, counted].filter(Boolean).join(' · ')}</Text>
      <ChevronRightIcon size={18} className="text-muted-foreground" />
    </Pressable>
    {!!note && <Text testID="register-panel-closure-note" className="text-sm text-muted-foreground">{note}</Text>}
  </>;
}
