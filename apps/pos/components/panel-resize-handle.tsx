// Mirrors WCPOS v2's products/cart resize handle.
import { useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { PanResponder, View, type ViewProps } from 'react-native';
import {
  dragProductsWidth, moveProductsWidth, PRODUCTS_WIDTH_DEFAULT, PRODUCTS_WIDTH_MIN,
  PRODUCTS_WIDTH_MAX, PRODUCTS_WIDTH_STEP, type PanelPosition,
} from '../lib/catalogue/catalogue-view-state';
import { usePointer } from '../lib/layout/pointer';

// Two releases within these movement/time limits reset to the default width.
const TAP_DISTANCE = 3;
const DOUBLE_TAP_MS = 300;

export interface PanelResizeHandleProps {
  width: number;
  position: PanelPosition;
  groupWidth: number;
  onResize: (width: number | null) => void; // null drops the preview
  onCommit: (width: number) => void;
}

interface WebViewProps extends ViewProps {
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  'aria-orientation': 'vertical';
}

export function PanelResizeHandle(props: PanelResizeHandleProps): JSX.Element {
  const latest = useRef(props);
  latest.current = props;
  const pointer = usePointer();
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const start = useRef(props.width);
  const lastTap = useRef<number | null>(null);
  const responder = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (responder.current === null) {
    responder.current = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { start.current = latest.current.width; setDragging(true); },
      onPanResponderMove: (_, gesture) => {
        const { groupWidth, position, onResize } = latest.current;
        onResize(dragProductsWidth(start.current, gesture.dx, groupWidth, position));
      },
      onPanResponderRelease: (_, gesture) => {
        setDragging(false);
        const { groupWidth, position, onCommit } = latest.current;
        const now = Date.now();
        const isTap = Math.abs(gesture.dx) < TAP_DISTANCE;
        if (isTap && lastTap.current !== null && now - lastTap.current < DOUBLE_TAP_MS) {
          lastTap.current = null;
          onCommit(PRODUCTS_WIDTH_DEFAULT);
        } else {
          lastTap.current = isTap ? now : null;
          onCommit(dragProductsWidth(start.current, gesture.dx, groupWidth, position));
        }
      },
      onPanResponderTerminate: () => { setDragging(false); latest.current.onResize(null); },
    });
  }
  const webProps: WebViewProps = {
    'aria-orientation': 'vertical',
    onKeyDown: event => {
      let delta: number;
      switch (event.key) {
        case 'ArrowRight': delta = PRODUCTS_WIDTH_STEP; break;
        case 'ArrowLeft': delta = -PRODUCTS_WIDTH_STEP; break;
        case 'End': delta = 100; break;
        case 'Home': delta = -100; break;
        default: return;
      }
      props.onCommit(moveProductsWidth(props.width, delta, props.position));
      event.preventDefault();
    },
  };
  // v2's grip (panels/index.tsx, PanelResizeHandle): dragging wins over hovered; on a touch screen the dots stay on.
  const grip = dragging ? 'bg-primary' : hovered ? 'bg-muted-foreground' : 'bg-border';
  const dot = dragging ? 'bg-primary-foreground opacity-100' : hovered ? 'bg-background opacity-100'
    : pointer === 'coarse' ? 'bg-muted-foreground opacity-60' : 'bg-muted-foreground opacity-0';
  // v2's handle is one page gutter wide over the products column's inner edge (packages/components/src/panels/
  // index.tsx:30-36, GUTTER_UNITS wide, zIndex 20): `w-3`, 12 px, and above the column the screen bleeds under it.
  return (
    <View {...responder.current.panHandlers} {...webProps as ViewProps}
      testID="pos-resize-handle" role="separator" aria-label="Resize products and cart"
      aria-valuemin={PRODUCTS_WIDTH_MIN} aria-valuemax={PRODUCTS_WIDTH_MAX}
      aria-valuenow={Math.round(props.width)} focusable tabIndex={0}
      onPointerEnter={() => { if (pointer === 'fine') setHovered(true); }} onPointerLeave={() => setHovered(false)}
      className="z-10 w-3 items-center justify-center cursor-ew-resize select-none">
      <View testID="pos-resize-grip" aria-hidden
        className={`h-12 w-1 items-center justify-center rounded-full web:transition-colors ${grip}`}>
        <View className="items-center gap-1">
          {[0, 1, 2].map(n => <View key={n} testID={`pos-resize-dot-${n}`} className={`size-1 rounded-full ${dot}`} />)}
        </View>
      </View>
    </View>
  );
}
