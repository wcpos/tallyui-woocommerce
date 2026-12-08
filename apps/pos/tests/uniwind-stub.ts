/**
 * Test-only stand-in for uniwind under jsdom, loaded through the `uniwind` alias in vitest.config.ts,
 * as TallyUI's own suite does (#1686).
 */
export function useResolveClassNames(_className: string): Record<string, unknown> {
  return {};
}

export function useCSSVariable(_name: string | string[]): undefined {
  return undefined;
}

export function useUniwind(): { theme: string } {
  return { theme: 'light' };
}

export const Uniwind = {
  setTheme(_theme: string): void {},
};
