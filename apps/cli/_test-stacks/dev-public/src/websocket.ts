import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createHash } from 'node:crypto';

/**
 * A minimal WebSocket server for the canaries, with no dependency: it accepts the handshake, sends `greeting`, and
 * answers each text or binary message with `answer(message)`. Messages up to 64 KB; a close frame is answered with the
 * same code.
 */
export const acceptWebSocket = (
  request: IncomingMessage,
  socket: Duplex,
  { greeting, answer }: { greeting: string; answer: (message: Buffer, binary: boolean) => Buffer | string }
) => {
  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  const send = (opcode: number, payload: Buffer) => {
    const length = payload.length;
    const head =
      length < 126
        ? Buffer.from([0x80 | opcode, length])
        : Buffer.from([0x80 | opcode, 126, (length >> 8) & 0xff, length & 0xff]);
    socket.write(Buffer.concat([head, payload]));
  };
  send(1, Buffer.from(greeting));
  let buffered = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      const opcode = buffered[0]! & 0x0f;
      let length = buffered[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      }
      const masked = (buffered[1]! & 0x80) !== 0;
      const mask = masked ? buffered.subarray(offset, offset + 4) : undefined;
      offset += masked ? 4 : 0;
      if (buffered.length < offset + length) return;
      const payload = Buffer.from(buffered.subarray(offset, offset + length));
      if (mask) for (let index = 0; index < payload.length; index++) payload[index]! ^= mask[index % 4]!;
      buffered = buffered.subarray(offset + length);
      if (opcode === 8) {
        send(8, payload.subarray(0, 2));
        socket.end();
        return;
      }
      if (opcode === 9) send(10, payload);
      if (opcode === 1 || opcode === 2) {
        const reply = answer(payload, opcode === 2);
        send(typeof reply === 'string' ? 1 : 2, typeof reply === 'string' ? Buffer.from(reply) : reply);
      }
    }
  });
  socket.on('error', () => socket.destroy());
};
