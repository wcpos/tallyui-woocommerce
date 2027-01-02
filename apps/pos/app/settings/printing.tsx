import { useState } from 'react';
import { Redirect } from 'expo-router';
import type { PrinterProfileCollection } from '@tallyui/pos';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { PrintingSettings } from '../../components/settings/printing-settings';
import { useSession } from '../../lib/auth/session-context';
import { useRequestContext } from '../../lib/auth/request-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
import { deletePrinterProfile, savePrinterProfile, setDefaultPrinterProfile, usePrinterProfiles } from '../../lib/printing/printer-profiles';
import { useStoreTemplates } from '../../lib/receipts/use-store-templates';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function PrintingSettingsRoute() {
  const { session, ready } = useSession();
  const { catalogue, error } = useCatalogue();
  const connector = catalogue?.connector;
  const context = useRequestContext(connector, session);
  const receipt = useStoreTemplates(connector, context, 'receipt');
  const report = useStoreTemplates(connector, context, 'report');
  const closure = useStoreTemplates(connector, context, 'closure');
  const profiles = usePrinterProfiles(catalogue?.printerProfiles);
  const [printersError, setPrintersError] = useState<string>();
  // A refused command shows its message under the Printers section; the next one clears it.
  const run = (command: (collection: PrinterProfileCollection) => Promise<void>) => {
    setPrintersError(undefined);
    if (!catalogue?.printerProfiles) return;
    command(catalogue.printerProfiles).catch((cause: unknown) => setPrintersError((cause as Error).message));
  };
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />;
  return <PrintingSettings templates={{ receipt, report, closure }} profiles={profiles} printersMissing={!catalogue.printerProfiles} printersError={printersError}
    onSavePrinter={profile => run(collection => savePrinterProfile(collection, profile))}
    onSetDefault={id => run(collection => setDefaultPrinterProfile(collection, id))}
    onDeletePrinter={id => run(collection => deletePrinterProfile(collection, id))} />;
}
