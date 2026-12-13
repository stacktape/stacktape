import clsx from 'clsx';

/**
 * A Console capture with an optional caption. Rendered statically — the built-site validator fails
 * the build when a referenced capture is missing, so there is no runtime placeholder to hydrate for.
 * `width` and `height` are the file's pixel size; with them the browser reserves the image's space before the lazy
 * load, so the text below does not jump.
 */
export function ConsoleScreenshot({
  src,
  alt,
  caption,
  maxWidth = 900,
  border = true,
  width,
  height
}: {
  src: string;
  alt: string;
  caption?: string;
  maxWidth?: number;
  border?: boolean;
  width?: number;
  height?: number;
}) {
  return (
    <figure className="my-[30px] flex flex-col items-center">
      <div
        className={clsx('w-full', border && 'border border-[var(--docs-sheet-border)] shadow-[var(--brand-shadow)]')}
        style={{ maxWidth: `${maxWidth}px` }}
      >
        <img src={src} alt={alt} width={width} height={height} loading="lazy" className="block h-auto w-full" />
      </div>
      {caption && (
        <figcaption className="mt-[10px] text-[13px] leading-[1.5] text-fc-light text-center">{caption}</figcaption>
      )}
    </figure>
  );
}
