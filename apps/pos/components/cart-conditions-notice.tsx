import { Pressable, ScrollView, View } from 'react-native';
import { Text } from '@tallyui/components';
import { unmetText, type UnmetStock } from '../lib/stock/conditions';

/** Why checkout waits while the products are not loaded and stock is checked; `notice` is the products download's own, `unmet` the lines it may still bring a product for. */
export function StockWaitingNotice({ notice, unmet }: { notice?: { code: string }; unmet: UnmetStock[] }) {
  const waiting = unmet.filter(u => u.fix === 'wait');
  // One name and a count: the box is short and does not scroll.
  const missing = waiting.length > 1 ? `${waiting[0].name} and ${waiting.length - 1} more` : waiting[0]?.name;
  return <View testID="cart-stock-waiting" role="status" className="border-warning/45 bg-warning-bg my-2 max-h-36 overflow-hidden rounded-lg border px-2">
    <View className="min-h-11 flex-row items-center gap-2">
      <Text className="flex-1 text-foreground">{missing ? `Not every product is here yet, so stock cannot be checked. Wait for the download to end, or remove: ${missing}.` : !notice ? 'Products are still loading, so stock cannot be checked yet. Checkout opens when they are here.'
        : notice.code === 'unauthorized' ? 'The store did not accept this sign-in, so the products are not loaded. Log in again: checkout opens when they are here.'
          : 'The store is not sending its products, so stock cannot be checked. Checkout opens when they are here.'}</Text>
    </View>
  </View>;
}

// v2 pos/cart/conditions-notice.tsx: Reduce opens the line's quantity keypad; here it sets what fits,
// because the library's line popover cannot be opened from outside.
export function CartConditionsNotice({ unmet, onReduce, onRemove }: {
  unmet: UnmetStock[]; onReduce(u: UnmetStock): void; onRemove(u: UnmetStock): void;
}) {
  if (!unmet.length) return null;
  return <View testID="cart-conditions-notice" className="border-warning/45 bg-warning-bg my-2 max-h-36 overflow-hidden rounded-lg border px-2">
    <ScrollView>
      {unmet.map((u, index) => <Pressable key={u.lineId} testID={`cart-condition-row-${u.lineId}`} accessibilityRole="button"
        className={`min-h-11 flex-row items-center gap-2${index > 0 ? ' border-t border-warning/30' : ''}`}
        onPress={() => u.fix === 'reduce' && u.fit > 0 ? onReduce(u) : onRemove(u)}>
        <Text className="flex-1 text-foreground" numberOfLines={1}>{unmetText(u)}</Text>
        <Text className="text-primary">{u.fix === 'reduce' && u.fit > 0 ? 'Reduce' : 'Remove'}</Text>
      </Pressable>)}
    </ScrollView>
  </View>;
}
