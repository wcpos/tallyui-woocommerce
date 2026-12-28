import { useLayoutEffect, useRef } from 'react';
import type { ScrollViewProps } from 'react-native';

/** `list` names the rows' first page: a new one asks afresh, although rows as tall as the old ones send no event. */
export function useNearEnd(onEndReached?: () => void, list?: number): ScrollViewProps {
  // v2's list (data-table/index.tsx:388, FlatList `onEndReachedThreshold={0.1}`): it asks for more within a tenth
  // of a viewport of its end, which also covers rows that do not fill it; the screen guards the rest.
  const size = useRef({ viewport: 0, content: 0, fired: 0 });
  // RNW fires a throttled scroll 100 ms late, even after the list is gone: the newest callback answers it, or none.
  const latest = useRef(onEndReached);
  useLayoutEffect(() => { latest.current = onEndReached; return () => { latest.current = undefined; }; });
  useLayoutEffect(() => { size.current.fired = 0; nearEnd(); }, [list]); // After the effect above: it asks through the newest callback.
  function nearEnd(offset = 0) {
    const { viewport, content, fired } = size.current;
    if (!latest.current || !viewport || !content || content === fired || content - viewport - offset > viewport * 0.1) return;
    size.current.fired = content;
    latest.current();
  }
  return {
    scrollEventThrottle: 16,
    onLayout: event => { size.current.viewport = event.nativeEvent.layout.height; nearEnd(); },
    onContentSizeChange: (_, height) => { size.current.content = height; nearEnd(); },
    onScroll: ({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
      Object.assign(size.current, { viewport: layoutMeasurement.height, content: contentSize.height });
      nearEnd(contentOffset.y);
    },
  };
}
