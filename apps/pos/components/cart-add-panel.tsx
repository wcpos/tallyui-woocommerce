import { useContext } from 'react';
import type { JSX, ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Dialog, DialogOverlay, DialogPortal, DialogTitle, IconButton, useShortcutBlock, XIcon } from '@tallyui/components';
import { Dialog as DialogPrimitive } from '@tallyui/primitives';
import type { PanelPosition } from '../lib/catalogue/catalogue-view-state';
import { AppRailShown, BESIDE_RAIL } from './app-rail';
import { CART_SHEET } from './cart-settings';
import { SHEET_TITLE } from './sheet';

export function CartAddPanel({ testID, title, side, onClose, children }: {
  testID: string; title: string; side: PanelPosition; onClose(): void; children: ReactNode;
}): JSX.Element {
  const railShown = useContext(AppRailShown);
  useShortcutBlock();
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogPortal>
    <DialogOverlay testID={`${testID}-overlay`} className={railShown && side === 'left' ? BESIDE_RAIL : undefined} />
    <DialogPrimitive.Content testID={testID} dataSet={{ side }} className={CART_SHEET[side](railShown)}>
      <View className="pl-4 pr-11">
        <DialogTitle testID={`${testID}-title`} className={SHEET_TITLE}>{title}</DialogTitle>
      </View>
      <View className="absolute right-1 top-1">
        <IconButton variant="ghost" className="h-11 w-11" testID={`${testID}-x`} accessibilityLabel="Close" onPress={onClose}><XIcon size={18} /></IconButton>
      </View>
      <ScrollView className="flex-1" contentContainerClassName="grow gap-4 px-4" keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </DialogPrimitive.Content>
  </DialogPortal></Dialog>;
}
