import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { parsePricingCsvFile } from './internal/pricing';
import { skipReservedRows } from './internal/reserved-rows';

const METADATA = ['"FormatVersion","v1.0"', '"Publication Date","2026-12-01T19:55:09Z"', '"OfferCode","AmazonEC2"'];
const HEADER = '"SKU","OfferTermCode","RateCode","TermType","PriceDescription","Unit"';

const row = (sku: string, termType: string, description: string) =>
  `"${sku}","JRTCKXETXF","${sku}.JRTCKXETXF.6YS6EN2CT7","${termType}","${description}","Hrs"`;

/** Runs `input` through the filter in chunks of `chunkSize` bytes, so rows and quoted fields span chunks. */
const filter = (input: string, chunkSize: number) => {
  const bytes = Buffer.from(input);
  const chunks = Array.from({ length: Math.ceil(bytes.length / chunkSize) }, (_, index) =>
    bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
  );
  return text(Readable.from(chunks).pipe(skipReservedRows()));
};

describe('removing Reserved rows from a price file', () => {
  const onDemand = row('A', 'OnDemand', '$0.0104 per On Demand Linux t3.micro Instance Hour');
  const reserved = row('B', 'Reserved', 'Linux/UNIX (Amazon VPC), t3.micro reserved instance applied');
  // A quoted line break that starts a line which looks like a Reserved row.
  const onDemandWithLineBreak = row('C', 'OnDemand', `first line\n${row('X', 'Reserved', 'not a row')}`);
  const reservedWithLineBreak = row('D', 'Reserved', 'first line\nsecond line');
  const reservedTermInDescription = row('E', 'OnDemand', '""Reserved"", in a description');

  test.each([1, 7, 64, 100_000])('keeps every other row whole, in %i-byte chunks', async (chunkSize) => {
    const input = [
      ...METADATA,
      HEADER,
      onDemand,
      reserved,
      onDemandWithLineBreak,
      reservedWithLineBreak,
      reservedTermInDescription,
      reserved
    ].join('\n');
    const expected = [...METADATA, HEADER, onDemand, onDemandWithLineBreak, reservedTermInDescription, ''].join('\n');
    expect(await filter(input, chunkSize)).toBe(expected);
  });

  test('removes a Reserved last row without a line break after it', async () => {
    expect(await filter([HEADER, onDemand, reserved].join('\n'), 5)).toBe(`${HEADER}\n${onDemand}\n`);
    expect(await filter([HEADER, reserved, onDemand].join('\n'), 5)).toBe(`${HEADER}\n${onDemand}`);
  });

  test('leaves a file with another header unchanged', async () => {
    const input = ['"SKU","TermType","OfferTermCode","RateCode"', '"A","Reserved","B","C"', reserved].join('\n');
    expect(await filter(input, 3)).toBe(input);
  });

  test('stops filtering after a row longer than 1 MB, without holding the rest of the file', async () => {
    const unbalanced = `"F","JRTCKXETXF","F.JRTCKXETXF.6YS6EN2CT7","OnDemand","${'x'.repeat(1024 * 1024)}`;
    const input = [HEADER, reserved, unbalanced, reserved, onDemand].join('\n');
    expect(await filter(input, 64 * 1024)).toBe([HEADER, unbalanced, reserved, onDemand].join('\n'));
  });
});

test('an EC2 price file parses to the same prices with its Reserved rows removed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-pricing-'));
  try {
    const fixture = (await Bun.file(join(import.meta.dir, 'fixtures', 'AmazonEC2.csv')).text()).trimEnd().split('\n');
    // Reserved rows of the same products, as AWS lists them next to the on-demand rows.
    const reservedRows = fixture
      .filter((line) => line.includes('"OnDemand"'))
      .flatMap((line) => [
        line.replace('"OnDemand","$', '"Reserved","Upfront Fee $'),
        line.replace('"OnDemand"', '"Reserved"').replace('"0.0', '"0.00')
      ]);
    expect(reservedRows.length).toBeGreaterThan(0);
    const path = join(directory, 'AmazonEC2.csv');
    await writeFile(path, [...fixture.slice(0, 6), ...reservedRows, ...fixture.slice(6), ...reservedRows].join('\n'));
    const parsed = await parsePricingCsvFile(path);
    expect(Object.keys(parsed).length).toBeGreaterThan(0);
    expect(await parsePricingCsvFile(path, { skipReserved: true })).toEqual(parsed);
    expect(parsed).toEqual(await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'AmazonEC2.csv')));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
