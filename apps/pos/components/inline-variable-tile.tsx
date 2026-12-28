import { useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Pressable } from 'react-native';
import { Popover, PopoverContent, PopoverTrigger } from '@tallyui/components';
import type { CatalogueEntry } from '@tallyui/pos';
import type { ProductTraits, VariantOptionGroup } from '@tallyui/core';
import { VariationPicker } from './variation-picker';
import { needsSearch } from './variation-select';

/**
 * v2's inline variationsStyle in grid view (tiles/variable-product-tile.tsx:23-25, tiles/inline-variable-tile.tsx:154-262):
 * the variable product's tile opens a popover holding the variation picker, and Add closes it (:143-151).
 */
export function InlineVariableTile({ doc, entries, groups, currency, traits, tile, onAdd }: {
  doc: any; entries: CatalogueEntry<any>[]; groups: VariantOptionGroup[]; currency: string; traits: ProductTraits<any>;
  tile: ReactNode; onAdd(entry: CatalogueEntry<any>): void;
}): JSX.Element {
  const id = traits.getId(doc);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  // TallyUI 6.58.0 opens a bottom sheet on phones. Anchored panels open only above or below the tile, unlike v2's side="right".
  // An option with a search field stays anchored because the phone keyboard would cover a bottom sheet.
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Pressable accessibilityRole="button" testID={`variable-product-tile-${id}`}>{tile}</Pressable>
      </PopoverTrigger>
      <PopoverContent sheet={!groups.some(group => needsSearch(group.values))} align="center"
        className="w-auto max-w-80 p-2" testID={`variations-popover-${id}`}>
        <VariationPicker variant="popover" entries={entries} groups={groups} currency={currency} traits={traits}
          onSelect={entry => { onAdd(entry); close(); }} onClose={close} />
      </PopoverContent>
    </Popover>
  );
}
