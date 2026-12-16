/**
 * Colours for the few components that pass a colour to a third-party React component (an icon's `color`, an inline
 * `style`) instead of styling in CSS. Each one is the CSS custom property global.css and the brand layer define, so
 * the two never disagree.
 */
export const colors = {
  brand: 'var(--brand-teal)',
  text: 'var(--docs-text)',
  quiet: 'var(--docs-quiet)',
  line: 'var(--docs-line)',
  sheet: 'var(--docs-sheet)',
  required: '#ed8b00',
  /** The copy button's icon in CodeBlockNew.tsx, which reads this name. */
  fontColorPrimary: 'var(--docs-text)'
} as const;

/** The code face, for JS-side styles. Self-hosted by `@stacktape/design-tokens/brand`. */
export const fontFamilyMono = 'var(--brand-font-mono)';
