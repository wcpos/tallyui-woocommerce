import type { JSX } from 'react';
import { Pressable, View } from 'react-native';
import { SearchIcon, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, Text, XIcon } from '@tallyui/components';
import { CHIP_CLEAR_GLYPH_SIZE, chipInkClassName, chipToneClassName, TermSearchMenu } from './catalogue-filter-chips';
import { CheckIcon } from './icons';
import type { ProductAttribute, VariationMatch } from './product-attributes';

const chip = 'h-8 max-w-full flex-row items-center gap-1.5 rounded-full border px-2.5 ';
const clearCell = 'min-w-8 -mr-2.5 items-center justify-center self-stretch';

/** v2's variations/filters.tsx and variation-select.tsx, with the search first and a small chip per attribute. */
export function VariationFilterStrip({ attributes, matches, onChange, search, onClearSearch }: {
  attributes: readonly ProductAttribute[];
  matches: readonly VariationMatch[];
  onChange(matches: VariationMatch[]): void;
  search: string;
  onClearSearch(): void;
}): JSX.Element | null {
  const filters = attributes.filter(attribute => attribute.variation).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  if (!filters.length && !search) return null;
  return <View testID="products-variation-filters" className="min-h-11 flex-row flex-wrap items-center gap-2 bg-muted px-2 py-0.5">
    {search ? <View className={chip + chipToneClassName(true)}>
      <SearchIcon size={16} className={chipInkClassName(true)} />
      <Text numberOfLines={1} className={'shrink text-sm ' + chipInkClassName(true)}>{search}</Text>
      <Pressable testID="products-variation-search" role="button" accessibilityLabel={`Clear search: ${search}`} className={clearCell} onPress={onClearSearch}>
        <XIcon size={CHIP_CLEAR_GLYPH_SIZE} className={chipInkClassName(true)} />
      </Pressable>
    </View> : null}
    {filters.map(({ name, options = [] }) => {
      const testID = `variation-filter-${name}`;
      const match = matches.find(entry => entry.name === name);
      const others = matches.filter(entry => entry.name !== name);
      const items = options.map(value => ({ value, label: value, testID: `${testID}-option-${value}` }));
      const selected = items.find(item => item.value === match?.option);
      const choose = (option: string) => {
        if (option !== match?.option) onChange([...others, { name, option }]);
      };
      const face = <>
        <CheckIcon size={16} className={chipInkClassName(!!match)} />
        <Text numberOfLines={1} className={'shrink text-sm ' + chipInkClassName(!!match)}>{match ? `${name}: ${match.option}` : name}</Text>
      </>;
      return <View key={name} className={chip + chipToneClassName(!!match)}>
        {items.length > 10 ? <View className="shrink">
          <TermSearchMenu testID={testID} options={items} selected={selected} onChoose={choose}
            search="Search variations" emptyText="No variation found">{face}</TermSearchMenu>
        </View> : <Select value={selected} onValueChange={option => { if (option) choose(option.value); }}>
          <SelectTrigger testID={testID} chevron={false} className="h-auto w-auto shrink justify-start gap-1.5 rounded-none border-0 bg-transparent px-0 py-0">
            {face}
          </SelectTrigger>
          <SelectContent><SelectGroup>
            {items.map(item => <SelectItem key={item.value} {...item}><Text>{item.label}</Text></SelectItem>)}
          </SelectGroup></SelectContent>
        </Select>}
        {match && <Pressable testID={`variation-filter-remove-${name}`} role="button" accessibilityLabel="Remove"
          className={clearCell} onPress={() => onChange(others)}>
          <XIcon size={CHIP_CLEAR_GLYPH_SIZE} className={chipInkClassName(true)} />
        </Pressable>}
      </View>;
    })}
  </View>;
}
