// v2's one layout boundary (WCPOS monorepo `packages/components/src/lib/device.ts`): a window at least
// 768 wide and 480 tall gets the rail; anything smaller gets the phone layout. There is no layout in between.
import { Platform, useWindowDimensions } from 'react-native';

/** v2 `device.ts`: 768 is the narrowest tablet where the register's two columns hold (every iPad but the mini in portrait). */
export const WIDE_MIN_WIDTH = 768;
/** v2 `device.ts`: a phone on its side is 844–932 wide but 390–430 tall; the shortest tablet on its side is 600. */
export const WIDE_MIN_HEIGHT = 480;
/** The sale screen shows products and cart side by side from this width, and only when the window is also
 *  `WIDE_MIN_HEIGHT` tall; below that, the phone tabs. The width is a recorded difference from v2's 768
 *  (docs/PARITY.md, recorded rulings). */
export const SALE_SPLIT_MIN_WIDTH = 900;
/** Below this width a data table (customers, coupons, products) becomes a list of rows. */
export const NARROW_WIDTH = 600;

export function isWideWindow({ width, height }: { width: number; height: number }): boolean {
  return width >= WIDE_MIN_WIDTH && height >= WIDE_MIN_HEIGHT;
}

export function isSaleSplitWindow({ width, height }: { width: number; height: number }): boolean {
  return width >= SALE_SPLIT_MIN_WIDTH && height >= WIDE_MIN_HEIGHT;
}

function useWindowSize(): { width: number; height: number } {
  const dimensions = useWindowDimensions();
  // v2 #505: RN-web's height follows the visual viewport, which an on-screen keyboard shrinks; the
  // layout viewport (window.innerHeight) does not.
  const web = Platform.OS === 'web' && typeof window !== 'undefined';
  const height = web ? window.innerHeight : dimensions.height;
  return { width: dimensions.width, height };
}

export function useIsWide(): boolean {
  return isWideWindow(useWindowSize());
}

export function useIsSaleSplit(): boolean {
  return isSaleSplitWindow(useWindowSize());
}
