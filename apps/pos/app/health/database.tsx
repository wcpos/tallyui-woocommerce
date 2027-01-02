import { Redirect, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { HealthScreen } from '../../components/health-screen';
import { useSession } from '../../lib/auth/session-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
import { useReopenRefused } from '../../lib/orders/use-reopen-refused';
import { SENDING_A_SALE, useStorageStop } from '../../lib/storage-health';
import { toast } from '../../lib/toast/toast';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function HealthDatabase() {
  const { session, ready, hold } = useSession();
  const { catalogue, error } = useCatalogue();
  const storage = useStorageStop(catalogue?.db);
  const reopen = useReopenRefused();
  const router = useRouter();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />
  );
  return <HealthScreen receiptEmails={catalogue.receiptEmails} runner={catalogue.cadence} clockSkew$={catalogue.clockSkew$}
    permissions={{ ...catalogue.permissions, refresh: async () => {
      // The token of the press: a sign-in renewed during the read is not the one the store refused.
      const { accessToken } = session.tokens;
      const result = await catalogue.permissions.refresh();
      if (result?.kind === 'expired') hold(accessToken);
      return result;
    } }}
    storageRefuses={() => storage.refuses(SENDING_A_SALE)}
    onReopen={reopen && (async (order, withoutCoupon) => {
      const answer = await reopen(order, withoutCoupon);
      if (answer.reopened) {
        toast({ type: 'success', title: 'Sale reopened.', description: 'It is with the open orders.' });
        // A cashier who left this page while the sale was reopened is not pulled away.
        if (mounted.current) router.dismissTo('/catalogue');
      }
      return answer;
    })}
    collections={[
      { key: 'products', label: 'Products', collection: catalogue.db.products, onSyncNow: () => catalogue.replication.resume(),
        onClear: () => catalogue.clearAndSync('products') },
      { key: 'coupons', label: 'Coupons', collection: catalogue.coupons, onSyncNow: () => catalogue.couponReplication.resume(),
        onClear: () => catalogue.clearAndSync('coupons') },
      { key: 'parked', label: 'Parked sales', collection: catalogue.parkedCarts },
    ]} />;
}
