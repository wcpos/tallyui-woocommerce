import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, IconButton, Text, XIcon } from '@tallyui/components';
import { useIsWide } from '../lib/layout/wide';
import { PHONE_PAGE, RIGHT_SHEET_XL, SHEET_TITLE, SheetCloseButton } from './sheet';

/** The sheet a document opens in before it prints: the register panel's X-report and the Reports documents. */
export function PrintSheet({ title, description, printLabel, testID, printed, onPrint, onClose, children }: {
  title: string; description: string; printLabel: string; testID: string; printed: boolean; onPrint(): void; onClose(): void; children: ReactNode;
}) {
  const wide = useIsWide();
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent testID={testID} className={wide ? RIGHT_SHEET_XL : PHONE_PAGE}>
        <DialogHeader className="pl-4 pr-11">
          <DialogTitle className={SHEET_TITLE}>{title}</DialogTitle>
          <DialogDescription testID="print-sheet-description">{description}</DialogDescription>
        </DialogHeader>
        {wide && <View className="absolute right-1 top-1">
          <IconButton variant="ghost" className="h-11 w-11" testID="print-sheet-x" accessibilityLabel="Close" onPress={onClose}><XIcon size={18} /></IconButton>
        </View>}
        <ScrollView testID="print-sheet-body" className="min-h-0 flex-1">{children}</ScrollView>
        <View className={wide ? 'flex-row justify-end gap-2 border-t border-border px-4 pt-4' : 'flex-col-reverse gap-2 border-t border-border px-4 pt-4'}>
          <SheetCloseButton testID="print-sheet-close" className={wide ? undefined : 'w-full'} onPress={onClose} />
          <Button testID="print-sheet-print" className={wide ? 'h-11' : 'h-11 w-full'} onPress={onPrint}>
            <Text>{printed ? 'Print again' : printLabel}</Text>
          </Button>
        </View>
      </DialogContent>
    </Dialog>
  );
}
