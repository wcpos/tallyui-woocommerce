import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button, Checkbox, Text } from '@tallyui/components';
import { clearParkedMissed } from '../lib/catalogue/missing-lists';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { countOf, listFile, storedEntry, type ListKind } from '../lib/catalogue/stored-list-text';
import { emptyUnopened, readUnopened, type StoredRow } from '../lib/catalogue/unopened-list';
import { syncLogger } from '../lib/logs/log-store';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { saveTextFile } from '../lib/save-text-file';
import { toast } from '../lib/toast/toast';
import { reloadApp } from './missing-lists-notice';
import { HealthSection } from './performance-screen';

const LISTS = {
  parked: { name: 'parked_carts', title: 'Parked sales' },
  emails: { name: 'receipt_emails', title: 'Receipt emails' },
} as const;
const MUTED = 'text-sm text-muted-foreground';
const ON_DEVICE = 'The file is saved on this device';

type StoredCatalogue = Pick<Catalogue, 'db' | 'store' | 'missing' | 'flushLogs'>;

function question(kind: ListKind, rows: StoredRow[]): string {
  const one = rows.length === 1;
  const unsent = kind === 'emails' ? rows.filter(({ status }) => status !== 'sent').length : 0;
  return [
    `${countOf(kind, rows.length)} will be deleted from this device for good.`,
    ...(unsent ? [`${one ? 'It' : `${unsent} of them`} ${unsent === 1 ? 'was' : 'were'} not sent yet and will not be sent.`] : []),
    `After that ${one ? 'it is' : 'they are'} only in the file you saved.`,
  ].join(' ');
}

function StoredList({ kind, first, catalogue, databaseName }: {
  kind: ListKind; first: boolean; catalogue: StoredCatalogue; databaseName: string;
}) {
  const { name, title } = LISTS[kind], { db } = catalogue;
  const id = `stored-${kind}`;
  const money = useFormatStoreMoney();
  const format = { money, currency: catalogue.store.currency, zone: useStoreZone() };
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<StoredRow[] | 'reading' | 'failed'>('reading');
  // Bound to the very rows it holds: rows that are read again need a file again.
  const [file, setFile] = useState<{ rows: StoredRow[]; how: 'saved' | 'downloaded' | 'confirmed' | 'unavailable' }>();
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<string>();
  const [emptied, setEmptied] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    let current = true;
    setRead('reading');
    readUnopened(db, name).then(rows => { if (current) setRead(rows); }, () => { if (current) setRead('failed'); });
    return () => { current = false; };
  }, [db, name, reads]);

  const run = (on: boolean) => { running.current = on; setBusy(on); };
  async function save(rows: StoredRow[]) {
    if (running.current) return;
    run(true);
    try {
      const made = listFile(kind, rows, new Date(), format);
      const how = await saveTextFile(made.name, made.text);
      if (how !== 'cancelled') { setFile({ rows, how }); setMessage(undefined); }
    } catch {
      toast({ type: 'error', title: 'The file could not be saved.' });
    }
    run(false);
  }
  async function empty(rows: StoredRow[]) {
    if (running.current) return;
    run(true);
    setAsking(false);
    let done: boolean | undefined;
    try {
      const refusal = await runBeforeLeave();
      if (refusal !== null) { toast({ type: 'error', title: refusal }); run(false); return; }
      done = await emptyUnopened(db, name, rows);
    } catch { /* The reason can quote a stored row, so it is not shown. */ }
    if (!done) {
      setMessage(done === false ? 'The stored rows have changed. Look at them again.'
        : 'The list could not be emptied completely. Look at what is still stored.');
      setRead('reading');
      setReads(count => count + 1);
      return run(false);
    }
    syncLogger.warn('A list that could not be opened was emptied', { list: name, count: rows.length });
    await catalogue.flushLogs().catch(() => {});
    if (kind === 'parked') clearParkedMissed(databaseName);
    // The section stays off: the page goes, or only says what is left to do.
    if (!reloadApp()) setEmptied(true);
  }

  if (emptied) return <HealthSection testID={id} title={title} first={first}>
    <Text testID={`${id}-emptied`}>The list is empty. Close the app completely and open it again.</Text>
  </HealthSection>;
  const how = file?.rows === read ? file.how : undefined;
  const kept = how === 'saved' || how === 'confirmed';
  return (
    <HealthSection testID={id} title={title} first={first}>
      {message && <Text testID={`${id}-message`} role="alert" className="text-sm font-medium">{message}</Text>}
      {read === 'reading' ? <Text testID={`${id}-loading`} className={MUTED}>Reading the stored rows…</Text>
        : read === 'failed' ? <View className="items-start gap-3">
          <Text testID={`${id}-error`} role="alert" className="text-sm">These rows could not be read. They are still stored on this device.</Text>
          <Button testID={`${id}-retry`} variant="outline" size="sm" onPress={() => setReads(count => count + 1)}><Text>Read again</Text></Button>
        </View>
        : <>
          <Text testID={`${id}-count`} className={MUTED}>{countOf(kind, read.length)}</Text>
          {read.map(row => storedEntry(kind, row, format)).map(entry => (
            <View key={entry.id} testID={`${id}-row-${entry.id}`} className="gap-0.5 rounded-md border border-border px-3 py-2">
              <Text className="text-sm font-medium">{entry.title}</Text>
              {entry.details.map((detail, index) => <Text key={index} className={MUTED}>{detail}</Text>)}
            </View>
          ))}
          <Text className="text-sm">The file holds customer names and email addresses. Keep it where only the shop can read it.</Text>
          <View className="flex-row flex-wrap items-center gap-3">
            <Button testID={`${id}-save`} variant="outline" size="sm" disabled={busy} onPress={() => void save(read)}><Text>Save as a file</Text></Button>
            {how === 'saved' && <Text testID={`${id}-saved`} className={MUTED}>The list is saved.</Text>}
            {how === 'unavailable' && <Text testID={`${id}-unavailable`} className={MUTED}>This build can't save a file, so the list can't be emptied here.</Text>}
            {(how === 'downloaded' || how === 'confirmed') && <View className="flex-row items-center gap-2">
              <Checkbox testID={`${id}-confirm-saved`} accessibilityLabel={ON_DEVICE} disabled={busy} checked={how === 'confirmed'}
                onCheckedChange={on => setFile({ rows: read, how: on ? 'confirmed' : 'downloaded' })} />
              <Text className="text-sm">{ON_DEVICE}</Text>
            </View>}
          </View>
          <View className="flex-row flex-wrap items-center gap-3">
            <Button testID={`${id}-empty`} variant="destructive" size="sm" disabled={busy || !kept} onPress={() => setAsking(true)}>
              <Text>Start with an empty list</Text></Button>
            {!kept && how !== 'unavailable' && <Text className={MUTED}>Save the list first.</Text>}
          </View>
          {asking && kept && <AlertDialog open onOpenChange={next => { if (!next) setAsking(false); }}>
            <AlertDialogContent testID={`${id}-question`}>
              <AlertDialogHeader>
                <AlertDialogTitle>Start with an empty list?</AlertDialogTitle>
                <AlertDialogDescription>{question(kind, read)}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel asChild onPress={() => setAsking(false)}><Button variant="outline" testID={`${id}-cancel`}><Text>Cancel</Text></Button></AlertDialogCancel>
                <AlertDialogAction asChild onPress={() => void empty(read)}>
                  <Button variant="destructive" testID={`${id}-confirm`}><Text>Delete and start empty</Text></Button></AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
        </>}
    </HealthSection>
  );
}

/** What the lists hold that this start could not open, and the way to start them empty once the rows are in a file. */
export function StoredListsScreen({ catalogue, databaseName }: { catalogue: StoredCatalogue; databaseName: string }) {
  const { parkedCarts, receiptEmails } = catalogue.missing;
  return (
    <View testID="screen-stored-lists" className="gap-6">
      <Text role="heading" aria-level={1} className="text-xl font-semibold">What is stored on this device</Text>
      {parkedCarts && <StoredList kind="parked" first catalogue={catalogue} databaseName={databaseName} />}
      {receiptEmails && <StoredList kind="emails" first={!parkedCarts} catalogue={catalogue} databaseName={databaseName} />}
    </View>
  );
}
