import { useRef } from 'react';
import type { ScrollViewProps } from 'react-native';

export function useNearEnd(onEndReached?: () => void): ScrollViewProps {
  // v2's list (data-table/index.tsx:388, FlatList `onEndReachedThreshold={0.1}`): it asks for more within a tenth
  // of a viewport of its end, which also covers rows that do not fill it; the screen guards the rest.
  const size = useRef({ viewport: 0, content: 0, fired: 0 });
  function nearEnd(offset = 0) {
    const { viewport, content, fired } = size.current;
    if (!onEndReached || !viewport || !content || content === fired || content - viewport - offset > viewport * 0.1) return;
    size.current.fired = content;
    onEndReached();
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
