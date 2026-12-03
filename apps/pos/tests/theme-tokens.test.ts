vi.mock('uniwind', () => ({ Uniwind: { setTheme: vi.fn() } }));
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { THEME_CHOICES } from '../lib/theme/theme-setting';

const read = (file: string): string => readFileSync(resolve(process.cwd(), file), 'utf8');
const themesCss = read('apps/pos/themes.css');
const globalCss = read('apps/pos/global.css');
const tokensCss = read('apps/pos/node_modules/@tallyui/theme/src/tokens.css');
const EXTRA_THEMES = ['ocean', 'sunset', 'monochrome', 'paper', 'warm', 'bold', 'market'];

/** The body of the first `@variant <theme> { … }` block, or '' when there is none. */
function variantBlock(css: string, theme: string): string {
  const start = css.indexOf(`@variant ${theme} {`);
  if (start === -1) return '';
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < css.length; index++) {
    if (css[index] === '{') depth++;
    if (css[index] === '}' && --depth === 0) return css.slice(open + 1, index);
  }
  return '';
}

function declarations(block: string): [string, string][] {
  const body = block.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...body.matchAll(/(--color-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]);
}

const names = (block: string): string[] => declarations(block).map(([name]) => name);
const value = (theme: string, name: string): string | undefined =>
  Object.fromEntries(declarations(variantBlock(themesCss, theme)))[name];
const lightNames = [...new Set([...names(variantBlock(tokensCss, 'light')), ...names(variantBlock(globalCss, 'light'))])].sort();

test('every extra theme defines exactly the variables light defines, once each', () => {
  // 38 plus v2's --selected pair (apps/main/global.css l.400-401), TallyUI 3.20.0's --color-scrim, v2's chart c1-c5
  // and v2's --warning-text (l.112), plus v2's --ok-bg / --warning-bg (l.111, l.113), plus v2's --rail-accent (l.107),
  // plus @tallyui/theme 4.0.0's sidebar trio, chart-1..5, ok, bad and bad-bg, plus @tallyui/theme 6.x's destructive-text
  expect(lightNames).toHaveLength(62);
  expect(lightNames).toContain('--color-destructive-text');
  expect(lightNames).toContain('--color-warning-text');
  expect(lightNames).toContain('--color-ok-bg');
  expect(lightNames).toContain('--color-warning-bg');
  expect(lightNames).toContain('--color-tile-tint-5');
  for (const theme of EXTRA_THEMES) {
    const declared = names(variantBlock(themesCss, theme));
    expect(declared.length, theme).toBe(new Set(declared).size);
    expect([...declared].sort(), theme).toEqual(lightNames);
  }
});

function luminance(palette: Record<string, string>, name: string): number {
  const color = palette[name];
  const reference = /^var\((--color-[\w-]+)\)$/.exec(color);
  if (reference) return luminance(palette, reference[1]);

  let red: number, green: number, blue: number;
  if (/^#[\da-f]{6}$/i.test(color)) {
    [red, green, blue] = [1, 3, 5].map(start => {
      const channel = parseInt(color.slice(start, start + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
  } else {
    const match = /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)$/.exec(color);
    if (!match) throw new Error(`Unsupported ${name}: ${color}`);
    const [lightness, chroma, hue] = match.slice(1).map(Number);
    const labA = chroma * Math.cos(hue * Math.PI / 180), labB = chroma * Math.sin(hue * Math.PI / 180);
    const long = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
    const medium = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
    const short = (lightness - 0.0894841775 * labA - 1.2914855480 * labB) ** 3;
    red = 4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short;
    green = -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short;
    blue = -0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short;
  }
  const clamp = (channel: number) => Math.min(1, Math.max(0, channel));
  return 0.2126 * clamp(red) + 0.7152 * clamp(green) + 0.0722 * clamp(blue);
}

test("every extra theme's destructive-text reads at AA on its surfaces", () => {
  for (const theme of ['light', 'dark', ...EXTRA_THEMES]) {
    const palette = Object.fromEntries(EXTRA_THEMES.includes(theme) ? declarations(variantBlock(themesCss, theme)) : [
      ...declarations(variantBlock(tokensCss, theme)), ...declarations(variantBlock(globalCss, theme)),
    ]);
    const ink = luminance(palette, '--color-destructive-text');
    for (const surface of ['muted', 'accent', 'card', 'background', 'bad-bg']) {
      const background = luminance(palette, `--color-${surface}`);
      const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
      expect(ratio, `${theme} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the extra themes carry the v2 colour values', () => {
  const expected: [string, string, string][] = [
    ['ocean', 'oklch(0.19 0.03 230)', 'oklch(0.72 0.15 195)'],
    ['sunset', 'oklch(0.20 0.035 318)', 'oklch(0.72 0.18 45)'],
    ['monochrome', 'oklch(0.15 0 0)', 'oklch(0.92 0 0)'],
    ['paper', 'oklch(0.948 0.016 83)', 'oklch(0.227 0.016 71)'],
    ['warm', 'oklch(0.965 0.007 81)', 'oklch(0.484 0.092 41)'],
    ['bold', 'oklch(0.985 0 0)', 'oklch(0.145 0 0)'],
    ['market', 'oklch(0.991 0.010 87)', 'oklch(0.686 0.205 34)'],
  ];
  for (const [theme, background, primary] of expected) {
    expect(value(theme, '--color-background'), theme).toBe(background);
    expect(value(theme, '--color-primary'), theme).toBe(primary);
  }
  for (const [theme, scrim] of [
    ['ocean', 'oklch(0.05 0.03 230 / .5)'],
    ['sunset', 'oklch(0.05 0.03 318 / .5)'],
    ['monochrome', 'oklch(0 0 0 / .55)'],
    ['paper', 'oklch(0.25 0.02 70 / .3)'],
    ['warm', 'oklch(0.25 0.02 50 / .3)'],
    ['bold', 'oklch(0 0 0 / .35)'],
    ['market', 'oklch(0.23 0.04 290 / .35)'],
  ]) {
    expect(value(theme, '--color-scrim'), theme).toBe(scrim);
  }
  expect(value('bold', '--color-accent')).toBe('oklch(0.97 0.07 123)');
  expect(value('market', '--color-tile-tint-0')).toBe('oklch(0.90 0.09 61)');
});

test('each extra theme maps input to border, price to success and sale to destructive', () => {
  for (const theme of EXTRA_THEMES) {
    expect(value(theme, '--color-input'), theme).toBe(value(theme, '--color-border'));
    expect(value(theme, '--color-price'), theme).toBe(value(theme, '--color-success'));
    expect(value(theme, '--color-sale'), theme).toBe(value(theme, '--color-destructive'));
  }
});

/** The top-level blocks of `css` as [prelude, body] pairs, comments stripped. */
function blocks(css: string): [string, string][] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: [string, string][] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let index = 0; index < body.length; index++) {
    if (body[index] === '{' && depth++ === 0) open = index;
    if (body[index] === '}' && --depth === 0) {
      found.push([body.slice(start, open).trim(), body.slice(open + 1, index)]);
      start = index + 1;
    }
  }
  return found;
}

// On web, uniwind 1.4.0 rewrites a theme's first `&:where(.x, .x *)` rule to `.x` (css-visitor/rule-visitor.ts),
// dropping only the `&`: under a `:root` parent that is `:root .x`, which misses the class uniwind sets on <html>.
test('each extra theme is a @variant directly in @layer theme, never nested in :root', () => {
  const [layer, ...rest] = blocks(themesCss);
  expect(rest).toEqual([]);
  expect(layer[0]).toBe('@layer theme');
  const children = blocks(layer[1]);
  expect(children.map(([prelude]) => prelude)).toEqual(EXTRA_THEMES.map(theme => `@variant ${theme}`));
  for (const [prelude, body] of children) expect(body, prelude).not.toMatch(/[{}]/);
  expect(themesCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain(':root');
});

test('global.css imports themes.css right after the TallyUI tokens', () => {
  expect(globalCss).toContain("@import '@tallyui/theme/tokens.css';\n@import './themes.css';");
});

test('Metro registers each extra theme and the Uniwind types list them', () => {
  const metro = read('apps/pos/metro.config.js');
  const types = read('apps/pos/uniwind-types.d.ts');
  const quoted = (list: string | undefined): string[] => [...(list ?? '').matchAll(/'([a-z]+)'/g)].map(match => match[1]);
  expect(quoted(/extraThemes:\s*\[([^\]]*)\]/.exec(metro)?.[1])).toEqual(EXTRA_THEMES);
  expect(quoted(/themes: readonly \[([^\]]*)\]/.exec(types)?.[1])).toEqual(['light', 'dark', ...EXTRA_THEMES]);
  expect(THEME_CHOICES.filter(choice => !['system', 'light', 'dark'].includes(choice))).toEqual(EXTRA_THEMES);
});

/** The `--name: value;` declarations of every `@theme …` block in global.css, in order (later wins, as in Tailwind). */
function themeTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of body.matchAll(/@theme(?:\s+inline)?\s*\{([^}]*)\}/g)) {
    for (const [, name, raw] of block[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(name, raw.trim());
  }
  return tokens;
}

/** A ramp value in px: a px literal, or v2's `calc(var(--text-base) * k …)` worked out against the tokens. */
function px(tokens: Map<string, string>, name: string): number | undefined {
  const raw = tokens.get(name);
  if (raw === undefined) return undefined;
  const literal = /^([\d.]+)px$/.exec(raw);
  if (literal) return Number(literal[1]);
  const calc = /^calc\(var\((--[a-z0-9-]+)\)((?:\s*\*\s*[\d.]+)+)\)$/.exec(raw);
  if (!calc) return undefined;
  const base = px(tokens, calc[1]);
  if (base === undefined) return undefined;
  return [...calc[2].matchAll(/[\d.]+/g)].reduce((product, factor) => product * Number(factor[0]), base);
}

const LIGHT_DESTRUCTIVE = 'oklch(0.52 0.22 25)';    // v2 apps/main/global.css l.381
const LIGHT_DESTRUCTIVE_FG = 'oklch(0.99 0.01 25)'; // l.382
const DARK_DESTRUCTIVE = 'oklch(0.67 0.2 25)';      // l.526
const DARK_DESTRUCTIVE_FG = 'oklch(0.15 0.02 25)';  // l.527

test("global.css takes v2's type ramp: a 14 px base, sm 13 px, xs 12 px, each with a 1.35 line", () => {
  const tokens = themeTokens(globalCss);
  expect(tokens.get('--text-base')).toBe('14px');
  expect(tokens.get('--text-xs')).toBe('12px');
  expect(tokens.get('--text-2xs')).toBe('11px');
  expect(Math.round(px(tokens, '--text-sm')!)).toBe(13);
  expect(Math.round(px(tokens, '--text-lg')!)).toBe(16);
  expect(Math.round(px(tokens, '--text-xl')!)).toBe(18);
  expect(Math.round(px(tokens, '--text-2xl')!)).toBe(21);
  expect(Math.round(px(tokens, '--text-3xl')!)).toBe(26);
  for (const size of ['2xs', 'xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl']) {
    const ratio = px(tokens, `--text-${size}--line-height`)! / px(tokens, `--text-${size}`)!;
    expect(ratio, size).toBeCloseTo(1.35, 5);
  }
});

test("the light and dark themes take v2's destructive, over @tallyui/theme's #dc2626", () => {
  const light = Object.fromEntries(declarations(variantBlock(globalCss, 'light')));
  const dark = Object.fromEntries(declarations(variantBlock(globalCss, 'dark')));
  expect(light['--color-destructive']).toBe(LIGHT_DESTRUCTIVE);
  expect(light['--color-destructive-foreground']).toBe(LIGHT_DESTRUCTIVE_FG);
  expect(dark['--color-destructive']).toBe(DARK_DESTRUCTIVE);
  expect(dark['--color-destructive-foreground']).toBe(DARK_DESTRUCTIVE_FG);
  // The theme default (no variant) is the light one, so a utility outside a theme scope gets it too.
  expect(themeTokens(globalCss).get('--color-destructive')).toBe(LIGHT_DESTRUCTIVE);
  expect(themeTokens(globalCss).get('--color-destructive-foreground')).toBe(LIGHT_DESTRUCTIVE_FG);
});

const RAIL_TOKENS = ['--color-rail', '--color-rail-foreground', '--color-rail-border', '--color-rail-selected', '--color-rail-selected-foreground', '--color-rail-accent'];

test("light, dark and the seven extra themes all define v2's six rail tokens, and the default is light's", () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    for (const name of RAIL_TOKENS) expect(declared[name], `${theme} ${name}`).toMatch(/^(oklch\(|var\(--color-card\)$)/);
  }
  // v2 apps/main/global.css l.427 (light rail), l.431 (light rail-selected: var(--card)), l.708 (ocean rail).
  expect(themeTokens(globalCss).get('--color-rail')).toBe('oklch(0.935 0.016 262)');
  expect(themeTokens(globalCss).get('--color-rail-selected')).toBe('var(--color-card)');
  expect(value('ocean', '--color-rail')).toBe('oklch(0.14 0.045 235)');
});

test('light, dark and the seven extra themes all define the destructive pair', () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    expect(declared['--color-destructive'], theme).toMatch(/^oklch\(/);
    expect(declared['--color-destructive-foreground'], theme).toMatch(/^oklch\(/);
  }
});

// v2 apps/main/global.css: `@variant light` l.345-396, `@variant dark` l.498-539; sale is v2's destructive.
const V2_PALETTE: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--color-primary': 'oklch(0.42 0.24 262)', '--color-background': 'oklch(0.97 0.005 262)', '--color-card': 'oklch(1 0 0)',
    '--color-muted-foreground': 'oklch(0.45 0.01 262)', '--color-border': 'oklch(0.885 0.01 262)', '--color-sale': LIGHT_DESTRUCTIVE,
  },
  dark: {
    '--color-primary': 'oklch(0.70 0.17 240)', '--color-background': 'oklch(0.19 0.018 250)', '--color-card': 'oklch(0.23 0.018 250)',
    '--color-muted-foreground': 'oklch(0.70 0.015 250)', '--color-border': 'oklch(0.33 0.02 250)', '--color-sale': DARK_DESTRUCTIVE,
  },
};

test("the light and dark themes take v2's palette, with sale as v2's destructive, and the default is light", () => {
  for (const theme of ['light', 'dark'] as const) {
    const declared = Object.fromEntries(declarations(variantBlock(globalCss, theme)));
    for (const [name, expected] of Object.entries(V2_PALETTE[theme])) expect(declared[name], `${theme} ${name}`).toBe(expected);
  }
  const tokens = themeTokens(globalCss);
  for (const [name, expected] of Object.entries(V2_PALETTE.light)) expect(tokens.get(name), `default ${name}`).toBe(expected);
});

// v2 apps/main/global.css --c1..c5 per theme (mapped to --color-c1..c5 at l.118-122).
const V2_BLUE = ['oklch(0.50 0.18 240)', 'oklch(0.62 0.15 160)', 'oklch(0.72 0.15 70)', 'oklch(0.58 0.16 320)', 'oklch(0.70 0.02 250)'];
const V2_CHART: Record<string, string[]> = {
  light: ['oklch(0.42 0.24 262)', 'oklch(0.62 0.15 160)', 'oklch(0.72 0.15 70)', 'oklch(0.58 0.16 320)', 'oklch(0.70 0.02 262)'], // l.447-451
  dark: V2_BLUE, ocean: V2_BLUE, sunset: V2_BLUE, monochrome: V2_BLUE, // l.587-591, l.725-729, l.863-867, l.999-1003
  paper: ['oklch(0.52 0.12 45)', 'oklch(0.55 0.10 150)', 'oklch(0.70 0.13 80)', 'oklch(0.50 0.10 320)', 'oklch(0.65 0.03 84)'], // l.1104-1108
  warm: ['oklch(0.484 0.092 41)', 'oklch(0.60 0.07 131)', 'oklch(0.72 0.12 80)', 'oklch(0.55 0.12 330)', 'oklch(0.70 0.02 76)'], // l.1207-1211
  bold: ['oklch(0.145 0 0)', 'oklch(0.82 0.18 123)', 'oklch(0.72 0.15 70)', 'oklch(0.58 0.16 320)', 'oklch(0.70 0 0)'], // l.1310-1314
  market: ['oklch(0.52 0.20 34)', 'oklch(0.62 0.15 160)', 'oklch(0.80 0.15 98)', 'oklch(0.58 0.16 300)', 'oklch(0.70 0.02 290)'], // l.1417-1421
};
const CHART_TOKENS = ['--color-c1', '--color-c2', '--color-c3', '--color-c4', '--color-c5'];

test("light, dark and the seven extra themes define v2's chart colours c1 to c5, and the default is light's", () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    expect(CHART_TOKENS.map(name => declared[name]), theme).toEqual(V2_CHART[theme]);
  }
  const tokens = themeTokens(globalCss);
  expect(CHART_TOKENS.map(name => tokens.get(name)), 'default').toEqual(V2_CHART.light);
});

// v2 apps/main/global.css --warning-text (mapped to --color-warning-text at l.112): darker ink on the light-surface
// themes, the plain warning on the dark ones (v2's var(--warning) is the app's var(--color-warning)).
const V2_WARNING_INK = 'oklch(0.50 0.13 70)';
const V2_WARNING_TEXT: Record<string, string> = {
  light: V2_WARNING_INK, // l.439
  dark: 'var(--color-warning)', ocean: 'var(--color-warning)', sunset: 'var(--color-warning)', monochrome: 'var(--color-warning)', // l.579, l.717, l.855, l.991
  paper: V2_WARNING_INK, warm: V2_WARNING_INK, bold: V2_WARNING_INK, market: V2_WARNING_INK, // l.1098, l.1201, l.1304, l.1411
};

test("light, dark and the seven extra themes define v2's --color-warning-text, and the default is light's", () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    expect(declared['--color-warning-text'], theme).toBe(V2_WARNING_TEXT[theme]);
  }
  expect(themeTokens(globalCss).get('--color-warning-text'), 'default').toBe(V2_WARNING_INK);
});

// v2 apps/main/global.css --ok-bg / --warning-bg (mapped to --color-ok-bg / --color-warning-bg at l.111, l.113):
// the soft washes behind a tone disc or band, pale on the light-surface themes, deep on the dark ones.
const V2_SOFT_WASH_LIGHT = ['oklch(0.96 0.03 155)', 'oklch(0.97 0.04 85)'];
const V2_SOFT_WASH_DARK = ['oklch(0.28 0.04 155)', 'oklch(0.30 0.05 80)'];
const V2_SOFT_WASH: Record<string, string[]> = {
  light: V2_SOFT_WASH_LIGHT, // l.437, l.440
  dark: V2_SOFT_WASH_DARK, ocean: V2_SOFT_WASH_DARK, sunset: V2_SOFT_WASH_DARK, monochrome: V2_SOFT_WASH_DARK, // l.577/580, l.715/718, l.853/856, l.989/992
  paper: V2_SOFT_WASH_LIGHT, warm: V2_SOFT_WASH_LIGHT, bold: V2_SOFT_WASH_LIGHT, market: V2_SOFT_WASH_LIGHT, // l.1096/1099, l.1199/1202, l.1302/1305, l.1409/1412
};
const SOFT_WASH_TOKENS = ['--color-ok-bg', '--color-warning-bg'];

test("light, dark and the seven extra themes define v2's --color-ok-bg and --color-warning-bg, and the default is light's", () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    expect(SOFT_WASH_TOKENS.map(name => declared[name]), theme).toEqual(V2_SOFT_WASH[theme]);
  }
  const tokens = themeTokens(globalCss);
  expect(SOFT_WASH_TOKENS.map(name => tokens.get(name)), 'default').toEqual(V2_SOFT_WASH_LIGHT);
});

// v2 apps/main/global.css --rail-accent (mapped to --color-rail-accent at l.107): the rail items' hover and press wash
// (packages/components/src/pressable-surface/index.tsx:29). v2's var(--card) is the app's var(--color-card).
const V2_RAIL_ACCENT: Record<string, string> = {
  light: 'oklch(0.895 0.075 262)', // l.433
  dark: 'var(--color-card)', ocean: 'var(--color-card)', sunset: 'var(--color-card)', monochrome: 'var(--color-card)', // l.573, l.711, l.849, l.985
  paper: 'oklch(0.87 0.035 84)', // l.1092
  warm: 'oklch(0.88 0.03 41)', // l.1195
  bold: 'oklch(0.25 0 0)', // l.1298
  market: 'oklch(0.30 0.045 290)', // l.1405
};

test("light, dark and the seven extra themes define v2's --color-rail-accent, and the default is light's", () => {
  const sources: [string, string][] = [['light', globalCss], ['dark', globalCss], ...EXTRA_THEMES.map(theme => [theme, themesCss] as [string, string])];
  for (const [theme, css] of sources) {
    const declared = Object.fromEntries(declarations(variantBlock(css, theme)));
    expect(declared['--color-rail-accent'], theme).toBe(V2_RAIL_ACCENT[theme]);
  }
  expect(themeTokens(globalCss).get('--color-rail-accent'), 'default').toBe(V2_RAIL_ACCENT.light);
});
