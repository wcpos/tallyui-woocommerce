import { useState, type JSX } from 'react';
import { Platform, View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import { clearParkedMissed, EMAILS_OFF, parkedWereMissed, type MissingLists } from '../lib/catalogue/missing-lists';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { toast } from '../lib/toast/toast';

const LINE = 'font-medium text-foreground';

/** Loads the app again. False when this build cannot: the toast then says what to do. */
export function reloadApp(): boolean {
  if (Platform.OS === 'web') window.location.reload();
  else toast({ type: 'error', title: "This build can't reload itself — close the app completely and open it again." });
  return Platform.OS === 'web';
}

async function tryAgain() {
  const refusal = await runBeforeLeave();
  if (refusal !== null) toast({ type: 'error', title: refusal });
  else reloadApp();
}

/** The local lists this start runs without, and the parked sales that are back since. In the style of storage-outage-banner.tsx. */
export function MissingListsNotice({ missing, parkedCameBack, databaseName, onShow }: {
  missing: MissingLists; parkedCameBack: number; databaseName: string;
  /** Opens the page with what the missing lists hold; missing settings have no such page. */ onShow?: () => void;
}): JSX.Element | null {
  // The flag, not only the count: the count is the start's, and an OK must also hold when the till is drawn again.
  const [back, setBack] = useState(() => parkedCameBack > 0 && parkedWereMissed(databaseName));
  const anyMissing = missing.parkedCarts || missing.receiptEmails || missing.settings.length > 0;
  if (!anyMissing && !back) return null;
  return (
    <View className="bg-background px-3 pt-3" dataSet={{ print: 'hide' }}><View testID="missing-lists-notice" role="alert"
      aria-live="assertive" className="flex-row flex-wrap items-center gap-2 rounded-lg border border-destructive/45 bg-destructive/10 px-3 py-2.5">
      <View className="min-w-0 flex-1 basis-48 gap-1">
        {missing.parkedCarts && <Text testID="missing-parked" className={LINE}>
          Parked sales could not be opened. They are still stored on this device. A sale parked earlier may have to be rung up again; its old copy comes back when the list opens.</Text>}
        {missing.receiptEmails && <Text testID="missing-emails" className={LINE}>
          Receipt emails that were waiting to be sent could not be opened. They are still stored on this device. Sending a receipt by email is off until then.</Text>}
        {missing.settings.length > 0 && <Text testID="missing-settings" className={LINE}>
          {`Some settings could not be loaded and use their defaults: ${missing.settings.join(', ')}. The stored ones are left as they are.`}</Text>}
        {back && <Text testID="parked-came-back" className={LINE}>{parkedCameBack === 1
          ? '1 parked sale is back. Remove it if it was rung up again meanwhile.'
          : `${parkedCameBack} parked sales are back. Remove any that were rung up again meanwhile.`}</Text>}
      </View>
      <View className="flex-row flex-wrap gap-2">
        {anyMissing && <Button testID="missing-try-again" variant="ghost" size="sm" onPress={() => void tryAgain()}><Text>Try again</Text></Button>}
        {onShow && (missing.parkedCarts || missing.receiptEmails) && <Button testID="missing-show" variant="ghost" size="sm" onPress={onShow}>
          <Text>Show what is stored</Text></Button>}
        {back && <Button testID="parked-came-back-ok" variant="ghost" size="sm"
          onPress={() => { clearParkedMissed(databaseName); setBack(false); }}><Text>OK</Text></Button>}
      </View>
    </View></View>
  );
}

/** In place of everything that sends or lists the waiting receipt emails. */
export const ReceiptEmailsOff = () => <Text testID="receipt-email-off" className="text-sm text-muted-foreground">{EMAILS_OFF}</Text>;
