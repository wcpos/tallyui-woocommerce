import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PortalHost } from '@tallyui/primitives';
import { VariationFilterStrip } from '../components/variation-filter-strip';

afterEach(cleanup);

test('ten options open a plain menu and choosing the active option leaves the match alone', () => {
  const options = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const onChange = vi.fn();
  render(<>
    <VariationFilterStrip attributes={[{ name: 'Size', variation: true, options }]} matches={[{ name: 'Size', option: '1' }]}
      onChange={onChange} search="" onClearSearch={vi.fn()} />
    <PortalHost />
  </>);
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  expect(screen.getAllByTestId(/^variation-filter-Size-option-/)).toHaveLength(10);
  expect(screen.queryByTestId('variation-filter-Size-search')).toBeNull();
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-1'));
  expect(onChange).not.toHaveBeenCalled();
});

test('eleven options open a searchable menu that narrows, shows a miss and chooses once', () => {
  const options = Array.from({ length: 11 }, (_, i) => String(i + 1));
  const onChange = vi.fn();
  render(<>
    <VariationFilterStrip attributes={[{ name: 'Size', variation: true, options }]} matches={[]}
      onChange={onChange} search="" onClearSearch={vi.fn()} />
    <PortalHost />
  </>);
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  expect(screen.getByTestId('variation-filter-Size-overlay')).not.toBeNull();
  expect(screen.getByTestId('variation-filter-Size-menu')).not.toBeNull();
  const search = screen.getByTestId('variation-filter-Size-search');
  expect(search.getAttribute('placeholder')).toBe('Search variations');
  expect(screen.getAllByTestId(/^variation-filter-Size-option-/)).toHaveLength(11);
  const list = screen.getByTestId('variation-filter-Size-list');
  expect(screen.getAllByTestId(/^variation-filter-Size-option-/).every(el => list.contains(el))).toBe(true);
  expect(list.contains(search)).toBe(false);
  fireEvent.change(search, { target: { value: '1' } });
  expect(screen.getAllByTestId(/^variation-filter-Size-option-/).map(el => el.textContent)).toEqual(['1', '10', '11']);
  fireEvent.change(search, { target: { value: '12' } });
  expect(screen.queryAllByTestId(/^variation-filter-Size-option-/)).toHaveLength(0);
  expect(screen.getByTestId('variation-filter-Size-empty').textContent).toBe('No variation found');
  fireEvent.change(search, { target: { value: '11' } });
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-11'));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith([{ name: 'Size', option: '11' }]);
});

test('without a variation attribute or a search the strip draws nothing', () => {
  const { container } = render(<VariationFilterStrip attributes={[{ name: 'Fabric', variation: false, options: ['Cotton'] }]}
    matches={[]} onChange={vi.fn()} search="" onClearSearch={vi.fn()} />);
  expect(container.firstChild).toBeNull();
});
