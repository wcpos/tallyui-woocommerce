// v2's paper widths (packages/printer/src/print-html.ts): the store template's paper chooses one
// (lib/receipts/store-receipt.ts receiptPaperWidth). The built-in receipt prints at 80 mm, the common thermal roll.
export type ReceiptPaperWidth = '58mm' | '80mm' | 'a4';
export const RECEIPT_PAPER_WIDTH: ReceiptPaperWidth = '80mm';

// The report documents (closure-print, sales-summary-print, sales-table-print). The till stays mounted under Reports, so
// the NO_REPORT prefix lets a mounted one print instead of a receipt left open there.
export const REPORT_DOCUMENTS = '[data-print="closure"], [data-print="summary"], [data-print="table"]';
const NO_REPORT = `:root:not(:has(${REPORT_DOCUMENTS}))`;
let areas = 0;
// Each mounted receipt sheet prints from its own area, so a receipt left on a hidden stack screen never prints with another.
export function nextReceiptArea(): string { areas += 1; return `receipt-${areas}`; }
// A paper width change reinstalls the style, but the area keeps its original place.
const places = new Map<string, number>();
const active: { area: string; place: number; style: HTMLStyleElement }[] = [];
export function isPrintedReceipt(area: string): boolean { return active[active.length - 1]?.area === area; }
function refresh() { active.forEach(({ style }, index) => { style.media = index === active.length - 1 ? 'all' : 'not all'; }); }

// size: auto uses the printer's thermal roll; 80mm auto is invalid and 80mm alone is an 80 mm square.
// jsdom cannot compute styles while any @page rule is mounted, so it is installed only between beforeprint and afterprint.
export const RECEIPT_PAGE_CSS = '@page { size: auto; margin: 0; }';
// v2 prints an A4 template on an A4 page, its content 210 mm wide (print-html.ts:27-28).
export function receiptPageCss(paperWidth: ReceiptPaperWidth): string {
  return paperWidth === 'a4' ? '@page { size: A4; margin: 0; }' : RECEIPT_PAGE_CSS;
}

export function receiptPrintCss(paperWidth: ReceiptPaperWidth, area: string): string {
  const AREA = `[data-receipt="${area}"]`;
  const width = paperWidth === 'a4' ? '210mm' : paperWidth;
  return `
@media print {
  ${NO_REPORT}:has(${AREA}), ${NO_REPORT} :has(${AREA}) { display: block !important; position: static !important; width: auto !important; min-width: 0 !important; max-width: none !important; height: auto !important; min-height: 0 !important; max-height: none !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; border: 0 !important; transform: none !important; background: #fff !important; }
  ${NO_REPORT} :has(${AREA}) > :not(:has(${AREA})):not(${AREA}), ${NO_REPORT} ${AREA} [data-print="hide"] { display: none !important; }
  ${NO_REPORT} ${AREA} { display: block !important; width: ${width} !important; max-width: ${width} !important; margin: 0 auto !important; background: #fff !important; }
  ${NO_REPORT} ${AREA} * { color: #000 !important; background-color: transparent !important; border-color: #000 !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;
}

export function installReceiptPrintStyle(area: string, paperWidth: ReceiptPaperWidth = RECEIPT_PAPER_WIDTH): () => void {
  if (typeof document === 'undefined') return () => {};
  const style = document.createElement('style');
  style.setAttribute('data-receipt-print', paperWidth);
  style.textContent = receiptPrintCss(paperWidth, area);
  document.head.appendChild(style);
  const place = places.get(area) ?? places.size;
  places.set(area, place);
  const entry = { area, place, style };
  active.push(entry);
  active.sort((a, b) => a.place - b.place);
  refresh();
  const page = document.createElement('style');
  page.setAttribute('data-receipt-page', '');
  page.textContent = receiptPageCss(paperWidth);
  // A mounted report document prints with its own margins, as the receipt CSS already steps aside for it.
  const beforeprint = () => {
    if (active[active.length - 1] === entry && !page.isConnected && !document.querySelector(REPORT_DOCUMENTS)) document.head.appendChild(page);
  };
  const afterprint = () => page.remove();
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('beforeprint', beforeprint); window.addEventListener('afterprint', afterprint);
  }
  return () => {
    if (typeof window.addEventListener === 'function') {
      window.removeEventListener('beforeprint', beforeprint); window.removeEventListener('afterprint', afterprint);
    }
    page.remove(); style.remove(); const index = active.indexOf(entry); if (index >= 0) active.splice(index, 1); refresh();
  };
}

/** Opens the print dialog; null when it ran, else why it did not. `subject` names the document in that message. */
export function printReceipt(subject = 'receipt'): string | null {
  if (typeof window === 'undefined' || typeof window.print !== 'function') return 'This browser cannot open the print dialog.';
  try {
    window.print();
    return null;
  } catch (error) {
    return `The ${subject} did not print: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// One auto-print attempt per sale, in memory: a remount or replay of the receipt stage never prints again.
const autoPrinted = new Set<string>();

export function claimReceiptAutoPrint(orderId: string): boolean {
  if (autoPrinted.has(orderId)) return false;
  autoPrinted.add(orderId);
  return true;
}
