import clsx from 'clsx';

export type Layer = {
  /** The instruction that makes the layer, as it stands in the Dockerfile. */
  text: string;
  /** Why it is built again or where it comes from, in a few words. */
  detail?: string;
  /** Built again. A layer without it comes from the cache. */
  again?: boolean;
  /** A darker slab: there, but not what the picture compares. */
  quiet?: boolean;
};

/** How far one layer stands above the one under it, in pixels; the labels beside it keep the same step. */
const STEP = 54;
const [HALF, DEPTH, BODY] = [78, 30, 15];

/** One slab, its top face in the middle of its own row. */
const Slab = ({ again, quiet, y }: { again: boolean; quiet: boolean; y: number }) => {
  const x = HALF + 4;
  const tone = again ? 'layers__slab--again' : quiet ? 'layers__slab--quiet' : 'layers__slab--kept';
  return (
    <g className={clsx('layers__slab', tone)} transform={`translate(${x} ${y})`}>
      <path className="layers__left" d={`M${-HALF} 0L0 ${DEPTH}v${BODY}L${-HALF} ${BODY}z`} />
      <path className="layers__right" d={`M${HALF} 0L0 ${DEPTH}v${BODY}L${HALF} ${BODY}z`} />
      <path className="layers__top" d={`M0 ${-DEPTH}L${HALF} 0L0 ${DEPTH}L${-HALF} 0z`} />
      <path className="layers__edge" d={`M${-HALF} 0L0 ${DEPTH}L${HALF} 0`} />
    </g>
  );
};

/**
 * The layers of a container image as a stack of slabs, the base at the bottom. `layers` are in the Dockerfile's order,
 * so the first one is at the bottom: what is built again reaches from the changed layer to the top.
 *
 * `compact` is for three stacks side by side whose layers are named in words: smaller slabs and text that wraps.
 */
export function LayerStack({ layers, compact = false }: { layers: Layer[]; compact?: boolean }) {
  const shown = layers.toReversed();
  const height = shown.length * STEP + DEPTH + BODY;
  const middle = (index: number) => index * STEP + DEPTH + 4;
  return (
    <div className={clsx('layers', compact && 'layers--compact')}>
      <svg
        aria-hidden="true"
        height={height}
        preserveAspectRatio="none"
        viewBox={`0 0 ${2 * HALF + 8} ${height}`}
        width={2 * HALF + 8}
      >
        {shown
          .map((layer, index) => (
            <Slab
              again={Boolean(layer.again)}
              key={`${layer.text} ${layer.detail}`}
              quiet={Boolean(layer.quiet)}
              y={middle(index)}
            />
          ))
          .toReversed()}
      </svg>
      <ol style={{ gridAutoRows: STEP }}>
        {shown.map((layer) => (
          <li className={clsx(layer.again && 'layers__again')} key={`${layer.text} ${layer.detail}`}>
            <code>{layer.text}</code>
            <small>{layer.detail ?? (layer.again ? 'Runs again' : 'From the cache')}</small>
          </li>
        ))}
      </ol>
    </div>
  );
}
