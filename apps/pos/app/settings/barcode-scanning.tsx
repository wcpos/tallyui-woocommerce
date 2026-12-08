import { BarcodeScanningSettings } from '../../components/settings/barcode-scanning-settings';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

// Per device: no session or catalogue gate.
export default function BarcodeScanningSettingsRoute() {
  return <BarcodeScanningSettings />;
}
