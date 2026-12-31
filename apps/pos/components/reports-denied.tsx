import { View } from 'react-native';
import { Text } from '@tallyui/components';
import { AreaToolbar, useAreaGutter } from './area-header';

/** Reports for a cashier without the right: v2 draws its bar and this sentence in place of the whole screen (reports/index.tsx:525-536). */
export function ReportsDenied({ reason, onBack }: { reason: string; onBack(): void }) {
  const gutter = useAreaGutter();
  return (
    <View className="flex-1 bg-background">
      <AreaToolbar area="reports" title="Reports" onBack={onBack} />
      <View className={gutter}>
        <Text testID="reports-denied" className="text-foreground">{reason}</Text>
      </View>
    </View>
  );
}
