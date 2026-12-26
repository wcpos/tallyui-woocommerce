import { expect, test } from 'vitest';
import { visibleAreaColumns } from '../lib/area-columns';

test('returns the visible columns in the settings\' order', () => {
  const columns = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const settings = [
    { id: 'c', visible: true },
    { id: 'a', visible: true },
    { id: 'b', visible: false },
  ];
  expect(visibleAreaColumns(columns, settings)).toEqual([{ id: 'c' }, { id: 'a' }]);
});

test('hides a column with no setting', () => {
  const columns = [{ id: 'a' }, { id: 'b' }];
  expect(visibleAreaColumns(columns, [{ id: 'a', visible: true }])).toEqual([{ id: 'a' }]);
});

test('returns no columns for empty settings', () => {
  expect(visibleAreaColumns([{ id: 'a' }], [])).toEqual([]);
});
