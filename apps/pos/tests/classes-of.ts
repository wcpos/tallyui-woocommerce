import { screen } from '@testing-library/react';

type Props = { testID?: string; className?: unknown; accessibilityHint?: unknown };
type Fiber = { memoizedProps?: Props; return?: Fiber; alternate?: Fiber };
/** The props of the components that took the testID, the innermost first: react-native-web drops some of them from the DOM. */
export function propsOf(testID: string): Props[] {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  const found: Props[] = [];
  for (; fiber; fiber = fiber.return) if (fiber.memoizedProps?.testID === testID) found.push(fiber.memoizedProps);
  return found;
}
/** Their classes (as products-screen.test). */
export const classesOf = (testID: string): string[] =>
  propsOf(testID).flatMap(({ className }) => typeof className === 'string' ? className.split(/\s+/) : []);

/** v2's table card in a window (data-table/surface.tsx `TableSurface`). */
export const CARD_CLASSES = ['rounded-lg', 'border', 'bg-card'];

/** The classes and numberOfLines on the components that draw `element` (a Text with no testID of its own): every
 * component fiber between its DOM node and the next DOM node up. */
export function textPropsOf(element: HTMLElement): { classes: string[]; numberOfLines: unknown } {
  const node = element as unknown as Record<string, unknown>;
  type TextFiber = { type?: unknown; memoizedProps?: { className?: unknown; numberOfLines?: unknown }; return?: TextFiber };
  let fiber = (node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as TextFiber).return;
  const classes: string[] = [];
  let numberOfLines: unknown;
  for (; fiber && typeof fiber.type !== 'string'; fiber = fiber.return) {
    const { className, numberOfLines: lines } = fiber.memoizedProps ?? {};
    if (typeof className === 'string') classes.push(...className.split(/\s+/));
    if (lines !== undefined) numberOfLines = lines;
  }
  return { classes, numberOfLines };
}
