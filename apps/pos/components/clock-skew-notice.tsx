import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '@tallyui/components';
import type { Observable } from 'rxjs';
import { skewText } from '../lib/online/clock-skew';

/** v2 database.tsx:693: the store's clock and this device's disagree. */
export function ClockSkewNotice({ skew$ }: { skew$: Observable<number | undefined> }) {
  const [skew, setSkew] = useState<number>();
  useEffect(() => {
    const subscription = skew$.subscribe(setSkew);
    return () => subscription.unsubscribe();
  }, [skew$]);
  if (skew === undefined) return null;
  return (
    <View testID="db-clock-skew" className="rounded-lg border border-warning/45 bg-warning/15 px-3 py-2.5">
      <Text className="font-medium text-foreground">{skewText(skew)}</Text>
    </View>
  );
}
