import type { JSX } from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@tallyui/components';
import { countVariance, formatClosureDate, type Closure } from '@tallyui/pos';
import { resultText, resultTone, ToneBadge } from './closure-list';
import { ChevronRightIcon } from './icons';
import { closureDay } from './till-strip';

type ClosureResult = { text: string; tone: 'bad' | 'ok' | 'muted' | 'warning' };

/** The last closure's badge, by the rule of the library's own "Last closure" line; null without a cash count. A corrected closure says so first: its recorded difference is not the settled one. Blind counting and rights are the caller's to check. */
export function closureResult(closure: Closure, money: (amount: number) => string): ClosureResult | null {
  if ((closure.corrections_count ?? 0) > 0) return { text: 'Corrected', tone: 'warning' };
  const counted = closure.counted.cash;
  if (typeof counted !== 'number') return null;
  const variance = closure.variance.cash ?? countVariance(counted, closure.expected.cash ?? 0);
  return { text: resultText(variance, money), tone: resultTone(variance) };
}

/** v2 register-panel.tsx:642-668, "Closure 5 · Today 14:02 · $100.00": the register panel's way into its last closure, with `note` under it. No `counted` and no `result` where the cashier may not see them. */
export function LastClosureRow({ closure, timezone, locale, counted, result, note, disabled, onPress }: {
  closure: Closure; timezone: string; locale: string; counted?: string | null; result?: ClosureResult | null; note?: string; disabled: boolean; onPress(): void;
}): JSX.Element {
  const closed = formatClosureDate(closure.closed_at, { timezone, locale });
  return <>
    <Pressable testID="register-panel-open-closure" accessibilityRole="button" disabled={disabled} onPress={onPress}
      className={`min-h-11 flex-row items-center justify-between gap-3 active:opacity-70 ${disabled ? 'opacity-50' : ''}`}>
      <Text className="flex-1 tabular-nums">{[`Closure ${closure.number}`, `${closureDay(closed, { timezone, locale })} ${closed.time}`, counted].filter(Boolean).join(' · ')}</Text>
      {/* The wrapper centres the badge, which aligns itself to the start. */}
      {result && <View className="shrink-0"><ToneBadge testID="register-panel-closure-result" tone={result.tone}>{result.text}</ToneBadge></View>}
      <ChevronRightIcon size={18} className="text-muted-foreground" />
    </Pressable>
    {!!note && <Text testID="register-panel-closure-note" className="text-sm text-muted-foreground">{note}</Text>}
  </>;
}
