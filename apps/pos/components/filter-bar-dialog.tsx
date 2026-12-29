import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { moneyFromMajor } from '@tallyui/core';
import { useFormatStoreMoney } from '../lib/money/store-money';
import type { TallyConnector } from '@tallyui/core';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, FeaturedIcon, Switch, Text } from '@tallyui/components';
import type { ProductSort } from '@tallyui/pos';
import { BUILT_IN_PILL_IDS, BUILT_IN_PILL_LABELS } from '../lib/catalogue/filter-bar-pills';
import type { BuiltInPillId } from '../lib/catalogue/filter-bar-pills';
import { describeQuickFilter, isQuickFilterValid } from '../lib/catalogue/quick-filters';
import type { CapturedQuickFilter, CatalogueFilters, QuickFilter } from '../lib/catalogue/quick-filters';
import { CaptureQuickFilter } from './capture-quick-filter';
import { CurrencyIcon, WarehouseIcon } from './catalogue-filter-chips';
import { FolderIcon } from './icons';
import { QuickFilterEditor } from './quick-filter-editor';

// v2's getFilterPillIcon (filter-bar-layout.ts:12-19): warehouse, featured, currency, and category for the terms.
const PILL_ICONS = { stock_status: WarehouseIcon, featured: FeaturedIcon, on_sale: CurrencyIcon, categories: FolderIcon, tags: FolderIcon, brands: FolderIcon };

type Editing = { mode: 'new' } | { mode: 'edit'; quickFilter: QuickFilter } | null;

/** Controlled: v2 opens it from Product settings › Customise filter bar (ui-settings-form.tsx), not from the chip row. */
export function FilterBarDialog({ open, onOpenChange, quickFilters, onChange, order, onOrderChange, hiddenPills, onShowPill, products, connector, currency, baseline, baselineSort, captured = null, start = null }: {
  open: boolean;
  onOpenChange(open: boolean): void;
  quickFilters: QuickFilter[];
  onChange(next: QuickFilter[]): void;
  /** v2's one ordered list of pills and quick filters (filter-bar-list.tsx:36-68). */
  order: readonly string[];
  onOrderChange(next: string[]): void;
  /** v2's pill rows (filter-bar-list.tsx:28-55): the built-ins switched off, and showPill. */
  hiddenPills: readonly BuiltInPillId[];
  onShowPill(id: BuiltInPillId, show: boolean): void;
  products: any[];
  connector: TallyConnector;
  currency: string;
  baseline: CatalogueFilters;
  baselineSort: ProductSort | null;
  /** v2's capture mode (modal.tsx:40,114): the bar's Save as button opens the dialog on what is on screen now. */
  captured?: CapturedQuickFilter | null;
  /** A chip menu's Edit or Remove from bar (v2 filter-bar.tsx:205-249, modal.tsx:51-66): each new object seeds the editor or the confirm. */
  start?: { mode: 'edit' | 'delete'; quickFilter: QuickFilter } | null;
}): JSX.Element {
  const formatMoney = useFormatStoreMoney();
  const [editing, setEditing] = useState<Editing>(null);
  const [captureDraft, setCaptureDraft] = useState<QuickFilter | null>(null);
  const [deleting, setDeleting] = useState<QuickFilter | null>(null);
  useEffect(() => {
    if (start?.mode === 'edit') setEditing({ mode: 'edit', quickFilter: start.quickFilter });
    else if (start?.mode === 'delete') setDeleting(start.quickFilter);
  }, [start]);
  const { height } = useWindowDimensions();
  const formatPrice = (value: number) => {
    const money = moneyFromMajor(value, currency);
    return (money && formatMoney(money)) ?? String(value);
  };
  function close() {
    onOpenChange(false);
    setEditing(null);
    setDeleting(null);
    setCaptureDraft(null);
  }
  function handleSave(quickFilter: QuickFilter) {
    const next = quickFilters.some(qf => qf.id === quickFilter.id)
      ? quickFilters.map(qf => qf.id === quickFilter.id ? quickFilter : qf)
      : [...quickFilters, quickFilter];
    onChange(next);
    setEditing(null);
  }
  function move(index: number, neighbour: number) {
    const next = [...order];
    [next[index], next[neighbour]] = [next[neighbour], next[index]];
    onOrderChange(next);
  }

  return <>
    {open && <Dialog open onOpenChange={next => { if (!next) close(); }}>
      <DialogContent testID="filter-bar-modal" className="w-full max-w-3xl">
        <DialogHeader><DialogTitle>{captured ? 'Save as button' : 'Filter bar'}</DialogTitle></DialogHeader>
        <ScrollView style={{ maxHeight: Math.round(height * 0.7) }}>
          {captured ? <CaptureQuickFilter captured={captured} products={products} currency={currency} onDraftChange={setCaptureDraft} />
          : <View className="flex-col gap-4 md:flex-row">
            <View className="gap-2 md:w-2/5">
              {/* v2's hint (`pos_products.filter_bar_hint`) starts "Drag to reorder."; that sentence returns when the bar is draggable. */}
              <Text testID="filter-bar-list-hint" className="text-sm text-muted-foreground">Switch a filter off to take it off the bar.</Text>
              {/* v2's one list keeps built-in pills and quick filters in their saved order. */}
              {order.map((itemId, index) => {
                const id = itemId as BuiltInPillId;
                const Icon = PILL_ICONS[id];
                if (BUILT_IN_PILL_IDS.includes(id)) return <View key={id} testID={`filter-bar-pill-${id}`} className="min-h-9 flex-row items-center gap-2">
                  <Icon size={16} />
                  <Text className="flex-1" numberOfLines={1}>{BUILT_IN_PILL_LABELS[id]}</Text>
                  <Switch testID={`filter-bar-toggle-${id}`} size="sm" accessibilityLabel={BUILT_IN_PILL_LABELS[id]}
                    checked={!hiddenPills.includes(id)} onCheckedChange={show => onShowPill(id, show)} />
                  <Button variant="ghost" testID={`filter-bar-move-up-${id}`} accessibilityLabel={`Move ${BUILT_IN_PILL_LABELS[id]} up`}
                    disabled={index === 0} onPress={() => move(index, index - 1)}><Text>↑</Text></Button>
                  <Button variant="ghost" testID={`filter-bar-move-down-${id}`} accessibilityLabel={`Move ${BUILT_IN_PILL_LABELS[id]} down`}
                    disabled={index === order.length - 1} onPress={() => move(index, index + 1)}><Text>↓</Text></Button>
                </View>;
                const qf = quickFilters.find(qf => qf.id === itemId);
                if (!qf) return null;
                return <View key={qf.id} testID={`filter-bar-item-${qf.id}`} className="gap-1">
                <View>
                  <Text>{qf.label}</Text>
                  <Text className="text-sm text-muted-foreground">{describeQuickFilter(qf, formatPrice)}</Text>
                </View>
                <View className="flex-row flex-wrap items-center gap-2">
                {/* v2 reorders by drag; buttons work the same on touch and keyboard. */}
                <Button variant="ghost" testID={`filter-bar-move-up-${qf.id}`} accessibilityLabel={`Move ${qf.label} up`}
                  disabled={index === 0} onPress={() => move(index, index - 1)}><Text>↑</Text></Button>
                <Button variant="ghost" testID={`filter-bar-move-down-${qf.id}`} accessibilityLabel={`Move ${qf.label} down`}
                  disabled={index === order.length - 1} onPress={() => move(index, index + 1)}><Text>↓</Text></Button>
                <Button variant="ghost" testID={`filter-bar-edit-${qf.id}`}
                  onPress={() => setEditing({ mode: 'edit', quickFilter: qf })}><Text>Edit</Text></Button>
                <Button variant="ghost" testID={`filter-bar-delete-${qf.id}`} onPress={() => setDeleting(qf)}><Text>Delete</Text></Button>
                </View>
              </View>;
              })}
              <Button variant="outline" testID="filter-bar-add-quick-filter" onPress={() => setEditing({ mode: 'new' })}>
                <Text>Add quick filter</Text>
              </Button>
            </View>
            <View className="md:flex-1">
              {editing ? <QuickFilterEditor key={editing.mode === 'new' ? 'new' : editing.quickFilter.id}
                initial={editing.mode === 'edit' ? editing.quickFilter : null} products={products} connector={connector}
                currency={currency} baseline={baseline} baselineSort={baselineSort} onSave={handleSave} onCancel={() => setEditing(null)} />
                : <Text testID="filter-bar-hint">Select a quick filter to edit it, or add a new one.</Text>}
            </View>
          </View>}
        </ScrollView>
        <DialogFooter>
          <Button variant={captured ? 'outline' : 'default'} testID="filter-bar-modal-close" onPress={close}><Text>Close</Text></Button>
          {captured && <Button testID="quick-filter-add" disabled={!captureDraft || !isQuickFilterValid(captureDraft)}
            onPress={() => { if (captureDraft && isQuickFilterValid(captureDraft)) { handleSave({ ...captureDraft, label: captureDraft.label.trim() }); close(); } }}><Text>Add to bar</Text></Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {deleting && <AlertDialog open onOpenChange={next => { if (!next) setDeleting(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete quick filter?</AlertDialogTitle>
          <AlertDialogDescription>This removes the quick filter from the filter bar.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild onPress={() => setDeleting(null)}>
            <Button variant="outline" testID="filter-bar-delete-cancel"><Text>Cancel</Text></Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild onPress={() => {
            onChange(quickFilters.filter(qf => qf.id !== deleting.id));
            if (editing?.mode === 'edit' && editing.quickFilter.id === deleting.id) setEditing(null);
            setDeleting(null);
          }}>
            <Button variant="destructive" testID="filter-bar-delete-confirm"><Text>Delete</Text></Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </>;
}
