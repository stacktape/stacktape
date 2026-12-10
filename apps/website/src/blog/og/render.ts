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

export const renderOpenGraphImage = async ({ title, label }: { title: string; label?: string }) => {
  const size = title.length > 70 ? 56 : title.length > 40 ? 66 : 76;
  const tree = node(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      // Satori sizes boxes without their padding and border: 1200 × 630 in all.
      width: 1200 - 2 * 80,
      height: 630 - 2 * 72 - 12,
      boxSizing: 'content-box',
      padding: '72px 80px',
      background: '#141919',
      borderBottom: '12px solid #1c8a85',
      fontFamily: 'Montserrat',
      color: '#f1f6f6'
    },
    [
      node('img', { width: 266, height: 64 }, undefined, { src: logoSrc, width: 266, height: 64 }),
      node('div', { display: 'flex', flexDirection: 'column', gap: 28 }, [
        ...(label ? [node('div', { fontSize: 30, color: '#36bebe', letterSpacing: '-0.01em' }, label)] : []),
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
