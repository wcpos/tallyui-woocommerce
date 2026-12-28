// The cashier sheet's register: its row under the Store row, the pane "Switch" opens in the same dialog, and the
// question a register asks first. v2's register rows of the user sheet, without the live state v2 shows on each.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import type { RegisterInfo } from '@tallyui/core';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, DialogHeader, DialogTitle, IconButton, Text } from '@tallyui/components';
import type { useRegister } from '../lib/register/register-context';
import { CheckIcon, ChevronLeftIcon } from './icons';

export interface SheetRegister {
  name: string;
  registers: RegisterInfo[];
  boundId: string;
  /** Why the till cannot move now; the row says it and nothing switches. */
  blocked?: string;
  /** The pane was opened: the list may be asked for again. */
  onOpen?(): void;
  /** True only when the till moved. Never rejects. */
  onSwitch(id: string): Promise<boolean>;
}

/** The sheet's register, or none: with sessions off, before a register is bound, or with no other in the list to go to. */
export function sheetRegister(register: ReturnType<typeof useRegister> | null, rest: Pick<SheetRegister, 'blocked' | 'onOpen' | 'onSwitch'>): SheetRegister | undefined {
  if (!register?.enabled || !register.boundRegisterId || !register.registers?.some(({ id }) => id !== register.boundRegisterId)) return undefined;
  return { name: register.registerName ?? 'This till', registers: register.registers, boundId: register.boundRegisterId, ...rest };
}

const canPick = (register: SheetRegister, info: RegisterInfo) => info.id !== register.boundId && info.currencyMismatch !== 'other';

/** The pane's state, held by the sheet so that the question can stand beside the sheet's other questions. */
export function useRegisterPane(register: SheetRegister | undefined, paying: boolean, closeSheet: () => void) {
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Read at once, before a render: two confirms in one batch switch once.
  const running = useRef(false);
  // The opening of the sheet a switch was confirmed in: a late answer must not close a sheet opened again since.
  const visit = useRef(0);
  // The page's own button takes the focus when Switch or Back was pressed, never when the sheet opens: as the
  // button is mounted, for the dialog draws its page through a portal, later than an effect of this hook.
  const moveFocus = useRef(false);
  const focusRef = useCallback((button: View | null) => {
    if (!button || !moveFocus.current) return;
    moveFocus.current = false;
    button.focus();
  }, []);
  const held = paying || !register || !!register.blocked;
  useEffect(() => { if (held) setAsking(null); }, [held]);
  const target = held ? undefined : register.registers.find(info => info.id === asking && canPick(register, info));
  return {
    shown: shown && !!register, held, busy, target, ask: setAsking, focusRef,
    show: () => { moveFocus.current = true; setShown(true); register?.onOpen?.(); },
    back: () => { moveFocus.current = true; setShown(false); },
    /** Each opening of the sheet starts at its first page. */
    reset: () => { visit.current += 1; moveFocus.current = false; setShown(false); setAsking(null); },
    confirm: async (id: string) => {
      if (!register || held || running.current) return;
      const here = visit.current;
      running.current = true;
      setAsking(null);
      setBusy(true);
      const moved = await register.onSwitch(id);
      running.current = false;
      setBusy(false);
      if (moved && here === visit.current) closeSheet();
    },
  };
}
type Pane = ReturnType<typeof useRegisterPane>;

/** The Store row's twin: the register's name, why it cannot change, and Switch at the end. */
export function RegisterRow({ register, paying, pane }: { register: SheetRegister; paying?: boolean; pane: Pane }): JSX.Element {
  return <View testID="user-sheet-row-register" className="min-h-11 flex-row items-center gap-3 py-1">
    <View className="min-h-9 w-32 shrink-0 justify-center"><Text className="text-sm text-muted-foreground">Register</Text></View>
    <View className="min-w-0 flex-1">
      <Text className="text-base text-foreground">{register.name}</Text>
      {/* While a payment runs the sheet's own "Finish the payment first" says why. */}
      {register.blocked && !paying && <Text testID="user-sheet-register-blocked" className="text-sm text-muted-foreground">{register.blocked}</Text>}
    </View>
    <Button ref={pane.focusRef} variant="link" size="sm" testID="user-sheet-register-switch" disabled={pane.held} onPress={pane.show}><Text>Switch</Text></Button>
  </View>;
}

function registerLine(info: RegisterInfo): string | null {
  if (info.currencyMismatch === 'other') return "Another store's currency";
  const last = info.counters?.lastClosureNumber ?? 0;
  return last > 0 ? `Last closure #${last}` : null;
}

export function RegisterPane({ register, pane }: { register: SheetRegister; pane: Pane }): JSX.Element {
  return <>
    <DialogHeader className="flex-row items-center gap-3 pr-6">
      <IconButton ref={pane.focusRef} testID="user-sheet-pane-back" accessibilityLabel="Back" onPress={pane.back}><ChevronLeftIcon size={18} /></IconButton>
      <DialogTitle numberOfLines={1} className="min-w-0 flex-1">Switch register</DialogTitle>
    </DialogHeader>
    <ScrollView className="min-h-0 flex-1">
      <View testID="user-sheet-register-band" role="radiogroup" aria-label="Switch register">
        {register.registers.map(info => {
          const bound = info.id === register.boundId;
          const line = registerLine(info);
          const off = !canPick(register, info);
          return <Pressable key={info.id} testID={`user-sheet-register-${info.id}`} role="radio" aria-checked={bound}
            disabled={off || pane.held || pane.busy} onPress={() => pane.ask(info.id)}
            className={`flex-row items-center gap-2 rounded-md px-2.5 py-1.5 min-h-11 web:hover:bg-accent active:bg-accent${off || pane.held || pane.busy ? ' opacity-45' : ''}`}>
            <View className="w-5">{bound && <CheckIcon testID={`user-sheet-register-${info.id}-check`} size={18} className="text-primary" />}</View>
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-base text-foreground">{info.name}</Text>
              {line && <Text className="text-sm text-muted-foreground">{line}</Text>}
            </View>
          </Pressable>;
        })}
      </View>
    </ScrollView>
  </>;
}

/** v2's switch-confirm, as the hand-over's: Cancel and Escape only close the question, an outside press does nothing. */
export function SwitchRegisterQuestion({ pane }: { pane: Pane }): JSX.Element | null {
  const { target } = pane;
  if (!target) return null;
  return <AlertDialog open onOpenChange={next => { if (!next) pane.ask(null); }}>
    <AlertDialogContent testID="switch-confirm">
      <AlertDialogHeader>
        <AlertDialogTitle>{`Switch to ${target.name}?`}</AlertDialogTitle>
        <AlertDialogDescription>{`This device moves to ${target.name}. You'll open it with a float.`}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel asChild onPress={() => pane.ask(null)}><Button variant="outline" testID="switch-confirm-cancel"><Text>Cancel</Text></Button></AlertDialogCancel>
        <AlertDialogAction asChild onPress={() => { void pane.confirm(target.id); }}>
          <Button testID="switch-confirm-confirm"><Text>{`Switch to ${target.name}`}</Text></Button>
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
