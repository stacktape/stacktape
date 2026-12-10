import { Transform } from 'node:stream';

const QUOTE = 0x22;
const NEWLINE = 0x0a;

/** The start of an AWS price file's header row: TermType is the fourth column. */
const PRICE_FILE_HEADER = '"SKU","OfferTermCode","RateCode","TermType",';
/** A row whose TermType is Reserved. The first three columns are identifiers without quotes or commas. */
const RESERVED_ROW = /^"[^",]*","[^",]*","[^",]*","Reserved",/;
/** Long enough for the first four columns of any row (they take about 85 bytes). */
const ROW_START_BYTES = 128;
/** Far longer than any row (about 800 bytes). A longer one means an unbalanced quote, and filtering stops. */
const MAX_ROW_BYTES = 1024 * 1024;

/**
 * Removes the rows whose TermType is Reserved from an AWS price file before it is parsed as CSV. About 70% of the EC2
 * file's 7.7 million rows are Reserved, and parsing them took most of a refresh.
 *
 * Rows are removed whole: a row ends at a line break outside quotes, because a quoted field may contain one. The
 * metadata lines before the header pass through. A file whose header does not start with SKU, OfferTermCode, RateCode,
 * TermType passes through unchanged, and so does the rest of a file after a row longer than 1 MB (an unbalanced quote
 * would otherwise make the rest of the file one row held in memory).
 */
export const skipReservedRows = () => {
  /** The bytes after the last complete row, already scanned; they always start a row. */
  let tail: Buffer = Buffer.alloc(0);
  /** Whether the end of `tail` is inside a quoted field. */
  let inQuotes = false;
  let headerSeen = false;
  let filtering = true;

  const isReservedRow = (buffer: Buffer, start: number, end: number) => {
    const rowStart = buffer.toString('latin1', start, Math.min(end, start + ROW_START_BYTES));
    if (!headerSeen) {
      headerSeen = rowStart.startsWith(PRICE_FILE_HEADER);
      return false;
    }
    return RESERVED_ROW.test(rowStart);
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (!filtering) return callback(null, chunk);
      const buffer = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      let rowStart = 0;
      let keptFrom = 0;
      for (let index = tail.length; index < buffer.length; index++) {
        const byte = buffer[index];
        if (byte === QUOTE) {
          inQuotes = !inQuotes;
        } else if (byte === NEWLINE && !inQuotes) {
          if (isReservedRow(buffer, rowStart, index)) {
            if (rowStart > keptFrom) this.push(buffer.subarray(keptFrom, rowStart));
            keptFrom = index + 1;
          }
          rowStart = index + 1;
        }
      }
      if (rowStart > keptFrom) this.push(buffer.subarray(keptFrom, rowStart));
      tail = buffer.subarray(rowStart);
      if (tail.length > MAX_ROW_BYTES) {
        filtering = false;
        this.push(tail);
        tail = Buffer.alloc(0);
      }
      callback();
    },
    flush(callback) {
      // The last row has no line break after it.
      if (tail.length && !(filtering && isReservedRow(tail, 0, tail.length))) this.push(tail);
      callback();
    }
  });
};
