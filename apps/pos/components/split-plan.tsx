import type { JSX } from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@tallyui/components';
import type { PlanLeg } from '@tallyui/pos';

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
