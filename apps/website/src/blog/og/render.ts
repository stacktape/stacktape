/**
 * A blog post's Open Graph image, drawn at build time: satori lays out the title in the brand font as SVG and resvg
 * turns it into a 1200 × 630 PNG. No browser is involved.
 */
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import logo from '../../../public/brand/logo-wordmark.svg?raw';
// Montserrat Bold: a static instance of the site's variable font (src/brand/fonts), because satori reads neither WOFF2
// nor variable fonts.
import font from './Montserrat-Bold.ttf?inline';

type Node = { type: string; props: Record<string, unknown> & { children?: Node | string | (Node | string)[] } };
const node = (type: string, style: Record<string, unknown>, children?: Node['props']['children'], extra = {}) => ({
  type,
  props: { style, children, ...extra }
});

const fontData = Buffer.from(font.slice(font.indexOf(',') + 1), 'base64');
const logoSrc = `data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}`;

/** The teeth on the short ends of a piece of the logo's tape, `tooth` pixels deep, for a piece `width` wide. */
const tapeEnds = (width: number, tooth: number) =>
  `polygon(${[
    [tooth, 0],
    [width - tooth, 0],
    ...[12.5, 25, 37.5, 50, 62.5, 75, 87.5].map((y, index) => [index % 2 ? width - tooth : width, `${y}%`]),
    [width - tooth, '100%'],
    [tooth, '100%'],
    ...[87.5, 75, 62.5, 50, 37.5, 25, 12.5].map((y, index) => [index % 2 ? tooth : 0, `${y}%`])
  ]
    .map(([x, y]) => `${x}px ${typeof y === 'number' ? `${y}px` : y}`)
    .join(', ')})`;

/**
 * The page a post opens with, as a picture: the wordmark, then the post's label on a piece of teal tape (as over the
 * post's title) and the title in the logo's white.
 */
export const renderOpenGraphImage = async ({ title, label }: { title: string; label?: string }) => {
  const size = title.length > 70 ? 56 : title.length > 40 ? 66 : 76;
  // Montserrat Bold at 30 px is about 0.62 em a character; the tape is its words and 22 px on each side.
  const tapeWidth = label ? Math.round(label.length * 30 * 0.62) + 44 : 0;
  const tree = node(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      // Satori sizes boxes without their padding: 1200 × 630 in all.
      width: 1200 - 2 * 80,
      height: 630 - 2 * 72,
      boxSizing: 'content-box',
      padding: '72px 80px',
      background: '#141919',
      fontFamily: 'Montserrat',
      color: '#f1f6f6'
    },
    [
      node('img', { width: 266, height: 64 }, undefined, { src: logoSrc, width: 266, height: 64 }),
      node('div', { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 30 }, [
        ...(label
          ? [
              node(
                'div',
                {
                  display: 'flex',
                  justifyContent: 'center',
                  width: tapeWidth,
                  padding: '9px 0 12px',
                  background: 'linear-gradient(180deg, #1c8a85, #14706d)',
                  clipPath: tapeEnds(tapeWidth, 7),
                  transform: 'rotate(-1.5deg)',
                  fontSize: 30,
                  letterSpacing: '-0.01em',
                  color: '#fff'
                },
                label
              )
            ]
          : []),
        node('div', { display: 'flex', width: 1000, fontSize: size, lineHeight: 1.1, letterSpacing: '-0.035em' }, title)
      ])
    ]
  );
  const svg = await satori(tree as Parameters<typeof satori>[0], {
    width: 1200,
    height: 630,
    fonts: [{ name: 'Montserrat', data: fontData, weight: 700, style: 'normal' }]
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
};
