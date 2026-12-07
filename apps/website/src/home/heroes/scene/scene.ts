/**
 * The hero's picture: an AWS setup as a stack of four cartons, sealed with one strip of the logo's tape.
 *
 * The cartons are drawn in an oblique projection. Their fronts face the viewer true to shape, so the tape on them is
 * the flat piece from the logo, and depth runs up and to the right. Every position is computed here, so the tape
 * follows the cartons when a size changes.
 */

/** How far one unit of depth moves a point to the right and up. */
const KX = 0.4;
const KY = 0.28;
/** The length on screen of one unit of depth. */
const K = Math.hypot(KX, KY);

type Point = readonly [number, number];

const round = (value: number) => Math.round(value * 100) / 100;
const at = (x: number, y: number, z: number): Point => [round(x + KX * z), round(-y - KY * z)];
const points = (list: readonly Point[]) => list.map((point) => point.join(',')).join(' ');

const COLOR = {
  ink: '#33230f',
  print: '#573a1b',
  edge: '#f0d6a8',
  shade: '#6f4f2b',
  paper: '#f7f3e8',
  paperInk: '#152020',
  /* The logo's tape: its gradient across the strip's width, and one flat tone where the strip lies on a top. */
  tapeLight: '#1c8a85',
  tapeDark: '#14706d',
  tapeTop: '#219089',
  core: '#dcbb8a',
  coreDark: '#6f4f2b',
  page: '#141919'
};

/** The strip of tape: its left edge, its width, and the teeth on each torn end (four, as on the logo). */
const TAPE_X = 80;
const TAPE_WIDTH = 66;
const TOOTH = TAPE_WIDTH / 8;
const TOOTH_DEPTH = TAPE_WIDTH * 0.116;
/** Where the strip ends: this far above the floor on the lowest carton, and this far back on the highest one. */
const TAPE_FOOT = 26;
const TAPE_BACK = 96;

type Mark = 'up' | 'fragile';

type Carton = {
  x: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  /** The label stuck on the carton: what the resource is and what it costs a month. */
  name: string;
  price: string;
  /** The label's turn in degrees: labels are stuck on by hand. */
  turn: number;
  /** Printed on the carton itself: the AWS service inside. */
  service: string;
  /** Handling marks printed left of the tape, or at the right end of the front. */
  marks: Mark[];
  marksRight?: boolean;
};

/** Bottom to top. The four prices add up to the total. */
const CARTONS: Carton[] = [
  {
    x: 0,
    z: 0,
    width: 300,
    height: 150,
    depth: 190,
    name: 'WEB SERVICE',
    price: '$78',
    turn: -0.7,
    service: 'ECS FARGATE',
    marks: ['up'],
    marksRight: true
  },
  {
    x: 20,
    z: 16,
    width: 266,
    height: 172,
    depth: 160,
    name: 'POSTGRES',
    price: '$55',
    turn: 1,
    service: 'RDS',
    marks: ['fragile']
  },
  {
    x: 52,
    z: 30,
    width: 220,
    height: 124,
    depth: 136,
    name: 'REDIS',
    price: '$18',
    turn: -1.3,
    service: 'ELASTICACHE',
    marks: ['up'],
    marksRight: true
  },
  {
    x: 70,
    z: 42,
    width: 192,
    height: 110,
    depth: 112,
    name: 'WORKER',
    price: '$43',
    turn: 0.8,
    service: 'ECS FARGATE',
    marks: []
  }
];
const TOTAL = '$194';

const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace";
/** Monospace text set to a fixed width per character, so a label fits whichever monospace font the visitor has. */
const mono = (text: string, size: number, attrs: string) =>
  `<text font-size="${size}" textLength="${round(text.length * size * 0.6)}" lengthAdjust="spacingAndGlyphs" ${attrs}>${text}</text>`;

/** Deterministic bar widths for a label's barcode. */
const bars = (seed: number, width: number, height: number) => {
  const out: string[] = [];
  let x = 0;
  let state = seed;
  while (x < width - 3) {
    state = (state * 73 + 41) % 97;
    const bar = 0.9 + (state % 3) * 0.75;
    out.push(`<rect x="${round(x)}" width="${round(bar)}" height="${height}"/>`);
    x += bar + 1.1 + ((state >> 2) % 3) * 0.7;
  }
  return out.join('');
};

const LABEL_SIZE = 12.5;
const labelWidth = (carton: Carton) => round((carton.name.length + carton.price.length) * LABEL_SIZE * 0.6 + 26);

const label = (carton: Carton, baseY: number, index: number) => {
  const [x, y] = at(TAPE_X + TAPE_WIDTH + 12, baseY + carton.height - 19, carton.z);
  const width = labelWidth(carton);
  const height = 42;
  return `<g transform="translate(${x} ${y}) rotate(${carton.turn})">
    <rect x="1.5" y="1.8" width="${width}" height="${height}" fill="#000" opacity="0.22"/>
    <rect width="${width}" height="${height}" fill="${COLOR.paper}"/>
    ${mono(carton.name, LABEL_SIZE, `x="8" y="18.5" font-weight="700" fill="${COLOR.paperInk}"`)}
    ${mono(carton.price, LABEL_SIZE, `x="${width - 8}" y="18.5" font-weight="700" fill="${COLOR.paperInk}" text-anchor="end"`)}
    <g transform="translate(8 26.500)" fill="${COLOR.paperInk}">${bars(11 + index * 17, width - 16, 8)}</g>
  </g>`;
};

const total = (carton: Carton, baseY: number) => {
  const [x, y] = at(carton.x + 8, baseY + 126, carton.z);
  return `<g transform="translate(${x} ${y}) rotate(-1.5)">
    <rect x="1.5" y="1.8" width="64" height="84" fill="#000" opacity="0.22"/>
    <rect width="64" height="84" fill="${COLOR.paper}"/>
    <rect width="64" height="20" fill="${COLOR.paperInk}"/>
    ${mono('TOTAL', 9, `x="32" y="13.6" font-weight="700" fill="${COLOR.paper}" text-anchor="middle"`)}
    ${mono(TOTAL, 20, `x="32" y="48" font-weight="700" fill="${COLOR.paperInk}" text-anchor="middle"`)}
    ${mono('a month', 9.5, `x="32" y="62.500" fill="${COLOR.paperInk}" opacity="0.72" text-anchor="middle"`)}
    <g transform="translate(8 70)" fill="${COLOR.paperInk}">${bars(5, 48, 6)}</g>
  </g>`;
};

const MARK: Record<Mark, string> = {
  up: '<path d="M4.5 19.5h15M8.5 16.5v-9M5.2 10.4l3.300-3.600 3.300 3.600M15.500 16.500v-9M12.200 10.400l3.300-3.600 3.300 3.600"/>',
  fragile:
    '<path d="M7.500 4.500h9c0 5.800-1.600 9.300-4.500 9.300s-4.500-3.500-4.500-9.300zM12 13.800v5.700M8.500 19.500h7M11 7.200l1.800 2.100-1.600 1.700"/>'
};

/** What the carton's maker printed on it: the service inside, and how to handle it. */
const print = (carton: Carton, baseY: number) => {
  const [serviceX, serviceY] = at(TAPE_X + TAPE_WIDTH + 12, baseY + 15, carton.z);
  const service = mono(
    carton.service,
    11,
    `x="${serviceX}" y="${serviceY}" font-weight="700" fill="${COLOR.print}" opacity="0.74"`
  );
  /* The marks sit in a row that ends just left of the tape, or just inside the front's right edge. */
  const end = carton.marksRight ? carton.x + carton.width - 10 : TAPE_X - 5;
  const first = end - carton.marks.length * 24 - (carton.marks.length - 1) * 4;
  const marks = carton.marks
    .map((mark, index) => {
      const [x, y] = at(first + index * 28, baseY + 35, carton.z);
      return `<g transform="translate(${x} ${y})" fill="none" stroke="${COLOR.print}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.74">
        <rect x="0.75" y="0.75" width="22.5" height="22.5"/>${MARK[mark]}</g>`;
    })
    .join('');
  return service + marks;
};

/** The torn end of the strip on the lowest carton's front: four teeth pointing down. */
const foot = (x: number, top: number, bottom: number) => {
  const list: Point[] = [
    [x, top],
    [round(x + TAPE_WIDTH), top],
    [round(x + TAPE_WIDTH), bottom]
  ];
  for (let tooth = 0; tooth < 4; tooth++) {
    const right = x + TAPE_WIDTH - tooth * 2 * TOOTH;
    list.push([round(right - TOOTH), round(bottom + TOOTH_DEPTH)], [round(right - 2 * TOOTH), bottom]);
  }
  return points(list);
};

/** The word from the logo, printed on the strip in the logo's lettering and at its size, reading up the strip. */
const word = (x: number, y: number) =>
  `<text transform="translate(${round(x + TAPE_WIDTH * 0.746)} ${round(y)}) rotate(-90)" font-family="Montserrat, system-ui, sans-serif" font-size="${round(TAPE_WIDTH * 0.725)}" font-weight="700" fill="#f1f6f6" text-anchor="middle" letter-spacing="-0.4">tape</text>`;

const carton = (box: Carton, baseY: number, index: number) => {
  const above = CARTONS[index + 1];
  const x0 = box.x;
  const x1 = box.x + box.width;
  const y1 = baseY + box.height;
  const z0 = box.z;
  const z1 = box.z + box.depth;
  const [frontX, frontY] = at(x0, y1, z0);
  const [tapeX] = at(TAPE_X, y1, z0);
  const tapeBottom = index === 0 ? TAPE_FOOT : baseY;
  const tapeEnd = above ? above.z : TAPE_BACK;
  const clip = `scene-top-${index}`;
  const tapeFoot = round(-tapeBottom - KY * z0);
  const side = points([at(x1, baseY, z0), at(x1, y1, z0), at(x1, y1, z1), at(x1, baseY, z1)]);
  const topFace = points([at(x0, y1, z0), at(x1, y1, z0), at(x1, y1, z1), at(x0, y1, z1)]);
  /* On the lowest carton the strip ends in its teeth; on the others it runs the whole front. */
  const frontTape =
    index === 0
      ? foot(tapeX, frontY, tapeFoot)
      : points([
          [tapeX, frontY],
          [round(tapeX + TAPE_WIDTH), frontY],
          [round(tapeX + TAPE_WIDTH), tapeFoot],
          [tapeX, tapeFoot]
        ]);

  /* The strip on this carton's top: on to the next carton's front, or to its torn end on the highest carton. */
  const topTape: Point[] = [at(TAPE_X, y1, z0), at(TAPE_X + TAPE_WIDTH, y1, z0), at(TAPE_X + TAPE_WIDTH, y1, tapeEnd)];
  if (above) topTape.push(at(TAPE_X, y1, tapeEnd));
  else {
    for (let tooth = 0; tooth < 4; tooth++) {
      const right = TAPE_X + TAPE_WIDTH - tooth * 2 * TOOTH;
      topTape.push(at(right - TOOTH, y1, tapeEnd + TOOTH_DEPTH / K), at(right - 2 * TOOTH, y1, tapeEnd));
    }
  }

  /* The carton above keeps the light off a band of this top, to its right. */
  const shadow = above
    ? `<polygon clip-path="url(#${clip})" fill="${COLOR.shade}" opacity="0.5" points="${points([
        at(above.x + above.width, y1, above.z),
        at(above.x + above.width + 34, y1, above.z + 18),
        at(above.x + above.width + 34, y1, above.z + above.depth + 18),
        at(above.x + above.width, y1, above.z + above.depth)
      ])}"/>`
    : '';
  /* The flaps meet under the tape; past its torn end the seam shows. */
  const seamFrom = at(TAPE_X + TAPE_WIDTH / 2, y1, tapeEnd + 6);
  const seamTo = at(TAPE_X + TAPE_WIDTH / 2, y1, z1);
  const seam = above
    ? ''
    : `<line x1="${seamFrom[0]}" y1="${seamFrom[1]}" x2="${seamTo[0]}" y2="${seamTo[1]}" stroke="${COLOR.ink}" stroke-width="0.9" opacity="0.5"/>`;

  return `<g stroke="${COLOR.ink}" stroke-width="1.1" stroke-linejoin="round">
      <polygon fill="url(#scene-side)" points="${side}"/>
      <polygon fill="url(#scene-hatch)" stroke="none" points="${side}"/>
      <polygon fill="url(#scene-lid)" points="${topFace}"/>
    </g>
    <clipPath id="${clip}"><polygon points="${topFace}"/></clipPath>
    ${shadow}${seam}
    <polygon fill="${COLOR.tapeTop}" points="${points(topTape)}"/>
    <rect x="${frontX}" y="${frontY}" width="${box.width}" height="${box.height}" fill="url(#scene-front)" stroke="${COLOR.ink}" stroke-width="1.1" stroke-linejoin="round"/>
    <line x1="${frontX + 1}" y1="${round(frontY + 1.3)}" x2="${round(frontX + box.width - 1)}" y2="${round(frontY + 1.3)}" stroke="${COLOR.edge}" stroke-width="1.2" opacity="0.75"/>
    <line x1="${frontX + 0.6}" y1="${frontY + 8}" x2="${round(frontX + box.width - 0.6)}" y2="${frontY + 8}" stroke="${COLOR.ink}" stroke-width="0.7" opacity="0.26"/>
    ${print(box, baseY)}
    <polygon fill="#000" opacity="0.2" transform="translate(1.7 0)" points="${frontTape}"/>
    <polygon fill="url(#scene-tape)" points="${frontTape}"/>
    <line x1="${tapeX + 0.5}" y1="${frontY}" x2="${tapeX + 0.5}" y2="${tapeFoot}" stroke="#fff" stroke-opacity="0.16"/>
    <line x1="${tapeX}" y1="${round(frontY + 0.5)}" x2="${round(tapeX + TAPE_WIDTH)}" y2="${round(frontY + 0.5)}" stroke="#000" stroke-opacity="0.26" stroke-width="1"/>
    ${index === 1 ? word(tapeX, frontY + box.height / 2) : ''}
    ${label(box, baseY, index)}
    ${index === 0 ? total(box, baseY) : ''}`;
};

/** The roll the strip came from, standing on the highest carton and facing the viewer. */
const roll = (baseY: number) => {
  const radius = 52;
  const z = 52;
  const front = at(206, baseY + radius, z);
  const back = at(206, baseY + radius, z + TAPE_WIDTH);
  const dx = back[0] - front[0];
  const dy = back[1] - front[1];
  const length = Math.hypot(dx, dy);
  const nx = (-dy / length) * radius;
  const ny = (dx / length) * radius;
  const wall = points([
    [round(front[0] + nx), round(front[1] + ny)],
    [round(back[0] + nx), round(back[1] + ny)],
    [round(back[0] - nx), round(back[1] - ny)],
    [round(front[0] - nx), round(front[1] - ny)]
  ]);
  const layers = [46.5, 41.5, 36.5, 31.5]
    .map(
      (r) =>
        `<circle cx="${front[0]}" cy="${front[1]}" r="${r}" fill="none" stroke="#000" stroke-opacity="0.15" stroke-width="0.8"/>`
    )
    .join('');
  return `<g>
    <ellipse cx="${round(front[0] + 16)}" cy="${round(-baseY - KY * (z + TAPE_WIDTH / 2))}" rx="58" ry="7.500" fill="${COLOR.shade}" opacity="0.5"/>
    <circle cx="${back[0]}" cy="${back[1]}" r="${radius}" fill="${COLOR.tapeTop}"/>
    <polygon points="${wall}" fill="${COLOR.tapeTop}"/>
    <circle cx="${front[0]}" cy="${front[1]}" r="${radius}" fill="url(#scene-roll)"/>
    ${layers}
    <circle cx="${front[0]}" cy="${front[1]}" r="26" fill="${COLOR.core}" stroke="${COLOR.ink}" stroke-width="0.9"/>
    <clipPath id="scene-hole"><circle cx="${front[0]}" cy="${front[1]}" r="21"/></clipPath>
    <circle cx="${front[0]}" cy="${front[1]}" r="21" fill="${COLOR.coreDark}" stroke="${COLOR.ink}" stroke-width="0.9"/>
    <circle cx="${back[0]}" cy="${back[1]}" r="21" fill="${COLOR.page}" clip-path="url(#scene-hole)"/>
  </g>`;
};

const build = () => {
  let baseY = 0;
  const parts: string[] = [];
  for (const [index, box] of CARTONS.entries()) {
    parts.push(carton(box, baseY, index));
    baseY += box.height;
  }
  parts.push(roll(baseY));
  const widest = CARTONS[0];
  const right = at(widest.x + widest.width, 0, widest.depth)[0];
  const top = at(0, baseY + 104, 52 + TAPE_WIDTH)[1];
  /* The stack's shadow on the floor, to its right. */
  const floor = points([
    at(widest.width, 0, 0),
    at(widest.width, 0, widest.depth),
    at(widest.width + 190, 0, widest.depth + 50),
    at(widest.width + 190, 0, 50)
  ]);
  return {
    viewBox: `-3 ${round(top - 3)} ${round(right + 6)} ${round(-top + 3.6)}`,
    aspect: `${round(right + 6)} / ${round(-top + 3.6)}`,
    markup: `<defs>
      <linearGradient id="scene-tape" x1="0" x2="1" y1="0" y2="0"><stop stop-color="${COLOR.tapeLight}"/><stop offset="1" stop-color="${COLOR.tapeDark}"/></linearGradient>
      <linearGradient id="scene-roll" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${COLOR.tapeLight}"/><stop offset="1" stop-color="${COLOR.tapeDark}"/></linearGradient>
      <linearGradient id="scene-front" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#cfa873"/><stop offset="1" stop-color="#c2985f"/></linearGradient>
      <linearGradient id="scene-lid" x1="0" x2="1" y1="1" y2="0"><stop stop-color="#e3c492"/><stop offset="1" stop-color="#d6b47f"/></linearGradient>
      <linearGradient id="scene-side" x1="0" x2="1" y1="0" y2="0"><stop stop-color="#a47c4c"/><stop offset="1" stop-color="#8d683c"/></linearGradient>
      <linearGradient id="scene-floor" x1="0" x2="1" y1="0" y2="0"><stop stop-color="#000" stop-opacity="0.42"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
      <pattern id="scene-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(${round((Math.atan2(-KY, KX) * 180) / Math.PI)})"><line x1="0" y1="2.500" x2="5" y2="2.500" stroke="${COLOR.ink}" stroke-width="0.7" opacity="0.2"/></pattern>
    </defs>
    <polygon points="${floor}" fill="url(#scene-floor)"/>
    <g font-family="${MONO}">${parts.join('\n')}</g>`
  };
};

export const scene = build();
