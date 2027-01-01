import { useEffect, useState, type JSX, type ReactNode } from 'react';
import { View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import { claimReceiptAutoPrint, installReceiptPrintStyle, isPrintedReceipt, nextReceiptArea, printReceipt, RECEIPT_PAPER_WIDTH, REPORT_DOCUMENTS, type ReceiptPaperWidth } from '../lib/receipts/print-receipt';
import { useReceiptPrintCount } from '../lib/receipts/use-receipt-print-count';

// ready: false holds the auto print until the receipt that will print is on screen.
// onAttempted: no automatic print is coming any more for this order, whether it printed, failed or was used before.
export function ReceiptPrintSheet({ orderId, paperWidth = RECEIPT_PAPER_WIDTH, autoPrint = false, ready = true, printAgain = true, onAttempted, onAutoPrinted, children }: {
  orderId: string | null; paperWidth?: ReceiptPaperWidth; autoPrint?: boolean; ready?: boolean; printAgain?: boolean; onAttempted?: (orderId: string) => void; onAutoPrinted?: () => void; children: ReactNode;
}): JSX.Element {
  const [area] = useState(nextReceiptArea);
  useEffect(() => installReceiptPrintStyle(area, paperWidth), [area, paperWidth]);
  const printed = useReceiptPrintCount(orderId) > 0;
  const [error, setError] = useState<string | null>(null);
  // Declared after the style effect, so the @page style is installed before the auto print.
  useEffect(() => {
    if (!autoPrint || !ready || orderId === null) return;
    const print = () => {
      if (!claimReceiptAutoPrint(orderId)) { onAttempted?.(orderId); return; }
      const failure = printReceipt();
      setError(failure);
      onAttempted?.(orderId);
      if (failure === null) onAutoPrinted?.();
    };
    // Wait while a mounted report document or a newer receipt would print instead of this receipt.
    const mustWait = () => typeof document !== 'undefined' && (document.querySelector(REPORT_DOCUMENTS) !== null || !isPrintedReceipt(area));
    if (!mustWait()) { print(); return; }
    const observer = new MutationObserver(() => {
      if (mustWait()) return;
      observer.disconnect();
      print();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [autoPrint, ready, orderId, area]);
  // TallyUI's Receipt keeps its own "Print receipt" button; v2 relabels that button "Print again" (receipt/print-sheet.tsx).
  // A child that owns its print button (the store receipt) turns printAgain off. Outline: New sale alone is filled, as v2.
  return (
    <View testID="receipt-print-area" dataSet={{ print: 'receipt', receipt: area }}>
      {children}
      {(printed || error !== null) && <View dataSet={{ print: 'hide' }} className="gap-2 py-2">
        {error && <Text testID="print-sheet-error" accessibilityRole="alert" className="text-destructive">{error}</Text>}
        {printAgain && <Button variant="outline" testID="receipt-print-again" onPress={() => setError(printReceipt())}><Text>Print again</Text></Button>}
      </View>}
    </View>
  );
}
