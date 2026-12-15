/*
 * How wide a piece of text is in the docs' faces, close enough to reserve room for it at build time, where there is no
 * browser to ask. Widths are in em, by class of character, read from Geist and rounded up a little.
 */
const CLASSES: Array<[RegExp, number]> = [
  [/[\sil.,:;'|!·]/, 0.29],
  [/[fjrt()[\]/-]/, 0.39],
  [/[mwMW@%]/, 0.88],
  [/[A-Z&]/, 0.69],
  [/[0-9$+–—]/, 0.61]
];

export const textWidth = (text: string, size: number, face: 'normal' | 'bold' | 'mono') => {
  if (face === 'mono') return text.length * size * 0.602;
  const em = [...text].reduce((sum, char) => sum + (CLASSES.find(([match]) => match.test(char))?.[1] ?? 0.57), 0);
  return em * size * (face === 'bold' ? 1.06 : 1);
};
