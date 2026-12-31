import { useEffect, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { customerTraits } from '@tallyui/core';
import type { Customer } from '@tallyui/core';
import type { CustomerSummary } from '@tallyui/pos';
import { Button, CustomerSelect, Popover, PopoverContent, PopoverTrigger, Text } from '@tallyui/components';
import type { SvgIconProps } from '@tallyui/components';
import { customerErrorMessage } from '../lib/customers/customer-error';
import { CUSTOMERS_PAGE_SIZE } from '../lib/customers/customer-source';
import type { CustomerSource } from '../lib/customers/customer-source';
import { saleCustomer } from '../lib/customers/sale-customer';
import { customerInitials } from '../lib/customers/customer-table';
import { UserIcon } from './icons';
import { ChevronDownIcon } from './select-chevron';

// v2 field-box/index.tsx:24-40: h-ctl (44 px), rounded-field, field border; combobox.tsx:102-155: w-full px-3.
export const CUSTOMER_SELECT_FACE = 'h-11 w-full flex-row items-center gap-2 rounded-lg border border-border bg-card px-3';

export function CustomerSelectFace({ name, testID }: { name: string; testID: string }) {
  return <>
    <Text numberOfLines={1} className="flex-1">{name}</Text>
    <ChevronDownIcon testID={`${testID}-chevron`} size={16} className="text-muted-foreground" />
  </>;
}

function Initials({ text, testID }: { text: string; testID?: string }) {
  return (
    <View testID={testID} className="size-[22px] items-center justify-center rounded-full bg-muted">
      <Text className="text-[10px] font-medium">{text}</Text>
    </View>
  );
}

// v2 customer-avatar.tsx GuestAvatar, <Avatar icon="customer" variant="muted" />: the Guest is a glyph, never initials.
// avatar/index.tsx:54,69 bg-muted, text-muted-foreground; :86 xs icon, icon/index.tsx:28 size-3.5 (14 px).
function GuestMark({ testID }: { testID?: string }) {
  return (
    <View testID={testID} aria-hidden className="size-[22px] items-center justify-center rounded-full bg-muted">
      <UserIcon testID="customer-guest-icon" size={14} className="text-muted-foreground" />
    </View>
  );
}

export interface ChipAction { label: string; testID: string; muted: boolean; icon: ComponentType<SvgIconProps>; onPress(): void }

/** The pill around the chip's two presses: the customer, then the action. Without an action the chip is its own pill. */
function ChipPill({ action, onPress, children }: { action?: ChipAction; onPress(): void; children: ReactNode }) {
  if (!action) return children;
  const { icon: Icon, label, muted, testID } = action;
  return (
    <View testID={`${testID}-pill`} className="min-w-0 shrink h-11 flex-row overflow-hidden rounded-full border border-border bg-card">
      {children}
      <Pressable accessibilityRole="button" testID={testID} accessibilityLabel={label} onPress={onPress}
        className="min-w-11 h-full items-center justify-center border-l border-border web:hover:bg-accent">
        <Icon testID={`${testID}-icon`} size={18} className={muted ? 'text-muted-foreground' : 'text-foreground'} />
      </Pressable>
    </View>
  );
}

export function CustomerPicker({ source, customer, onChange, onPick, disabled, face = 'chip', label = 'Customer', testID = 'customer-select-trigger', action }: {
  source: CustomerSource;
  customer: CustomerSummary | null;
  onChange(customer: CustomerSummary | null): void;
  onPick?(customer: Customer): void;
  disabled?: boolean;
  face?: 'chip' | 'select';
  label?: string;
  testID?: string;
  /** A second press at the end of the chip; only the chip face draws it. */
  action?: ChipAction;
}) {
  const name = customer ? customer.name : 'Guest';
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Customer[]>([]);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string>();
  const request = useRef(0);
  // The default list (search '') for this open, shared by the open and every short query until close.
  const defaults = useRef<Promise<Customer[]> | null>(null);
  // The rows on the screen: their query, the last page read and what the next one does. Null until a first page is in.
  const pages = useRef<{ query: string; read: number; next: 'ready' | 'loading' | 'failed' | 'none' } | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);

  function openPanel() {
    setOpen(true);
    void load('');
  }

  function close() {
    request.current++;
    defaults.current = null;
    pages.current = null;
    setOpen(false);
    setResults([]);
    setEmpty(false);
    setError(undefined);
    setMoreFailed(false);
  }

  useEffect(() => { if (disabled && open) close(); }, [disabled, open]);

  function pick(selected: Customer) {
    if (disabled) return;
    if (onPick) onPick(selected);
    else onChange(saleCustomer(selected));
    close();
  }

  // v2 CustomerSearch: the store's customers before anything is typed (TallyUI 3.14.0 search '').
  function defaultList() {
    if (!defaults.current) {
      const loading = source.search('');
      defaults.current = loading;
      // A failed default load is not kept, so the next short query asks again.
      loading.catch(() => { if (defaults.current === loading) defaults.current = null; });
    }
    return defaults.current;
  }

  async function load(query: string) {
    const current = ++request.current;
    pages.current = null;
    setResults([]);
    setEmpty(false);
    setError(undefined);
    setMoreFailed(false);
    try {
      const found = await (query ? source.search(query) : defaultList());
      if (current === request.current) {
        pages.current = { query, read: 1, next: found.length < CUSTOMERS_PAGE_SIZE ? 'none' : 'ready' };
        setResults(found);
        setEmpty(found.length === 0);
      }
    } catch (cause) {
      if (current === request.current) setError(customerErrorMessage(cause, 'search'));
    }
  }

  // v2 CustomerList onEndReached: the list calls this on every scroll near its end, so only a 'ready' page is asked;
  // Try again asks a 'failed' one. A new query or a close replaces `pages`, so a late answer finds itself outdated.
  async function loadMore(from: 'ready' | 'failed') {
    const mine = pages.current;
    if (!source.searchPage || mine?.next !== from) return;
    mine.next = 'loading';
    setMoreFailed(false);
    try {
      const { customers, total = Infinity } = await source.searchPage(mine.query, mine.read + 1);
      if (mine !== pages.current) return;
      mine.read++;
      mine.next = customers.length < CUSTOMERS_PAGE_SIZE || mine.read * CUSTOMERS_PAGE_SIZE >= total ? 'none' : 'ready';
      setResults(rows => [...new Map([...rows, ...customers].map(c => [c.id, c])).values()]);
    } catch {
      if (mine !== pages.current) return;
      mine.next = 'failed';
      setMoreFailed(true);
    }
  }

  function search(text: string) {
    const trimmed = text.trim();
    // Under two characters, including a cleared field, shows the default list again.
    void load(trimmed.length < 2 ? '' : trimmed);
  }

  // v2 cart/customer.tsx: a muted label, then the same chip as the products column's filter pills. v2 cart-header.tsx:
  // the chip opens a dropdown over the cart (a Combobox of CustomerSearch withGuest), with no create in it.
  return (
    <View className={face === 'select' ? 'w-full' : 'flex-row items-center gap-2'}>
      {face === 'chip' && <Text className="text-muted-foreground">Customer</Text>}
      <Popover open={open} onOpenChange={next => { if (next) openPanel(); else close(); }}>
        <ChipPill action={face === 'chip' ? action : undefined} onPress={() => { if (open) close(); action?.onPress(); }}>
        <PopoverTrigger asChild disabled={disabled}>
          {face === 'select' ? (
          <Pressable accessibilityRole="button" testID={testID} disabled={disabled}
            accessibilityLabel={`${label}: ${name}`}
            className={disabled ? `${CUSTOMER_SELECT_FACE} opacity-45 web:cursor-not-allowed` : CUSTOMER_SELECT_FACE}>
            <CustomerSelectFace name={name} testID={testID} />
          </Pressable>
          ) : (
          <Pressable accessibilityRole="button" testID="cart-customer-name" disabled={disabled}
            // v2 a1c1d3340 / core.json:797: while the search is open the chip reads Select customer with the customer icon.
            accessibilityLabel={open ? 'Select customer' : `Customer: ${name}`}
            // h-11: v2's default Chip, `h-ctl px-3`, 44 px (monorepo packages/components/src/chip/index.tsx:158).
            className={action ? 'min-w-0 shrink h-full flex-row items-center gap-2 px-3 web:hover:bg-accent'
              : 'rounded-full border border-border bg-card px-3 h-11 flex-row items-center gap-2'}>
            {open || !customer ? <GuestMark testID="cart-customer-initials" />
              : <Initials testID="cart-customer-initials" text={customerInitials(customer)} />}
            <Text testID="cart-customer-select-label" numberOfLines={1} className={action && 'shrink'}>{open ? 'Select customer' : name}</Text>
          </Pressable>
          )}
        </PopoverTrigger>
        </ChipPill>
        {/* Keep the search field anchored because the phone keyboard would cover a bottom sheet. */}
        <PopoverContent testID="customer-select-panel" sheet={false} align="start" className="w-80 gap-2">
          {/* v2 lists Guest first in the customer search, even when the order already is a guest. */}
          <Pressable accessibilityRole="button" testID="customer-option-guest" className="flex-row items-center gap-2"
            onPress={() => { if (disabled) return; onChange(null); close(); }}>
            <GuestMark />
            <Text>Guest</Text>
          </Pressable>
          <CustomerSelect customers={results} selected={null} onSelect={pick} onSearch={search}
            placeholder="Search Customers" traits={customerTraits}
            onEndReached={source.searchPage && (() => { void loadMore('ready'); })} />
          {moreFailed ? <>
            <Text>More customers couldn't be loaded.</Text>
            <Button testID="customer-select-more-retry" onPress={() => { void loadMore('failed'); }}><Text>Try again</Text></Button>
          </> : null}
          {/* v2 common.no_customers_found */}
          {empty ? <Text>No customers found</Text> : null}
          {error ? <Text>{error}</Text> : null}
        </PopoverContent>
      </Popover>
    </View>
  );
}
