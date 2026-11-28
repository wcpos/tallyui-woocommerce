import type { JSX } from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@tallyui/components';
import type { PlanLeg } from '@tallyui/pos';
import { filterChipClassName, filterChipTextClassName } from './catalogue-filter-chips';

// WCPOS v2: tender-pane.tsx:171.
const PERCENTS = [10, 20, 25, 50];

// WCPOS v2: tender-pane.tsx:752-758. The library pane (5.8.0) has no Percent tile, so the app keeps it (B-2b parity P5).
export function PercentTile({ onPress, disabled }: { onPress: () => void; disabled: boolean }): JSX.Element {
  return <Pressable accessibilityRole="button" testID="tender-percent" disabled={disabled} onPress={onPress}
    className="min-w-20 items-center justify-center gap-1 rounded-lg border border-border bg-card px-3 py-2">
    <Text className="text-center text-base font-semibold text-foreground">Percent</Text>
    <Text className="text-center text-sm text-muted-foreground">a share</Text>
  </Pressable>;
}

// WCPOS v2: tender-pane.tsx:790-812. `percent` is the typed share; Type clears it for the keypad.
export function PercentChips({ percent, onPick, disabled }: {
  percent: number; onPick: (percent: number) => void; disabled: boolean;
}): JSX.Element {
  const chip = (testID: string, label: string, on: boolean, value: number) => <Pressable key={testID} accessibilityRole="button" testID={testID}
    aria-pressed={on} className={filterChipClassName(on)} disabled={disabled} onPress={() => onPick(value)}>
    <Text className={filterChipTextClassName(on)}>{label}</Text>
  </Pressable>;
  return <>
    <Text className="w-full text-center text-sm text-muted-foreground">Percent of the rest</Text>
    {PERCENTS.map(value => chip(`tender-percent-${value}`, `${value} %`, percent === value, value))}
    {chip('tender-percent-type', 'Type', !PERCENTS.includes(percent), 0)}
  </>;
}

// WCPOS v2: tender-pane.tsx:337-352, 485-584. The library pane's `tender-plan` is only "n of ways", so the app keeps its strip (B-2b P8-P11).
export function PlanStrip({ legs, taken, paidMinor, onChange, fmt, disabled }: {
  legs: PlanLeg[]; taken: { title: string; minor: number }[]; paidMinor: number;
  onChange: () => void; fmt: (minor: number) => string; disabled: boolean;
}): JSX.Element {
  const pills: JSX.Element[] = [];
  for (let index = 0; index < legs.length; index++) {
    const leg = legs[index];
    if (leg.state === 'done') continue;
    let run = 1;
    if (leg.state === 'todo') while (legs[index + run]?.state === 'todo' && legs[index + run].minor === leg.minor) run++;
    pills.push(<View key={index} testID={`tender-plan-leg-${index}`} className={`min-h-8 flex-row items-center rounded-full border px-3 ${leg.state === 'now' ? 'border-primary' : 'border-border opacity-60'}`}>
      <Text className="text-xs text-foreground">{run > 1 ? `Then ${run} × ${fmt(leg.minor)}` : fmt(leg.minor)}</Text>
    </View>);
    index += run - 1;
  }
  return <View testID="tender-plan-strip" className="w-full flex-row flex-wrap items-center justify-center gap-2">
    {taken.length >= 1 && <View testID="tender-plan-done" className="min-h-8 flex-row items-center rounded-full border border-border opacity-60 px-3">
      <Text className="text-xs text-foreground">{taken.length === 1 ? `${taken[0].title} ${fmt(taken[0].minor)}` : `${taken.length} paid · ${fmt(paidMinor)}`}</Text>
    </View>}
    {pills}
    <Pressable accessibilityRole="button" testID="tender-plan-change" className="min-h-8 items-center justify-center px-3" disabled={disabled} onPress={onChange}>
      <Text className="text-xs text-foreground underline">Change split</Text>
    </Pressable>
  </View>;
}
