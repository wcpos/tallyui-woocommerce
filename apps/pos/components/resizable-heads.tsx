import { useState } from 'react';
import { ColumnResizeHandle, useColumnWidths } from '@tallyui/components';

export function useResizableHeads(ids: readonly string[]) {
  const columns = useColumnWidths(ids);
  const [dragging, setDragging] = useState(false);
  // Keep the table's own flex classes until the first resize freezes the measured widths.
  const resized = Object.keys(columns.widths).length > 0;
  const style = (id: string) => {
    if (!resized || !ids.includes(id)) return undefined;
    // The library's 64 px minimum pushes the right edge out of view in a narrow table; only the last column keeps it.
    return id === ids[ids.length - 1] ? columns.style(id, 1) : { ...columns.style(id, 1), minWidth: 0 };
  };
  return {
    className: dragging ? 'web:select-none' : undefined,
    style,
    head: (id: string, label: string) => ids.includes(id)
      ? { 'aria-label': label, style: style(id), onLayout: columns.onHeadLayout(id) } : {},
    handle: (area: string, id: string, label: string) => ids.includes(id) && id !== ids[ids.length - 1]
      ? <ColumnResizeHandle testID={`${area}-resize-${id}`} label={`Resize ${label} column`}
          range={columns.range(id)} onResize={width => columns.resize(id, width)} onDragChange={setDragging} />
      : null,
  };
}
