import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The wire contract between the tunnel gateway on the dev box (`gateway-source.ts`) and `stacktape tunnel --websockets`
 * (`relay-client.ts`). The gateway's source interpolates these values, so both sides always agree.
 *
 * The CLI holds one WebSocket to the gateway, opened through the tunnel's own CloudFront distribution at
 * `GATEWAY_CONNECT_PATH` with a ticket (see `signGatewayTicket`). Every visitor connection travels over it as a stream:
 * binary WebSocket messages of one type byte, a 4-byte stream id and a payload (see `MuxFrame`). Text messages carry
 * session events (`GatewayEvent`).
 *
 * Each direction of each stream has a window of `STREAM_WINDOW_BYTES`: the sender sends no more body bytes than the
 * receiver granted, and the receiver grants more (`window`) once it has passed bytes on. A slow visitor therefore slows
 * the app's response down instead of filling the box's memory, and a slow app does the same for an upload.
 */
export const GATEWAY_PROTOCOL_VERSION = 1;
/** The gateway's port on the box's private IP. The box security group opens it to CloudFront's VPC origin only. */
export const GATEWAY_PORT = 7836;
/** Paths the gateway answers itself; visitors' requests to them never reach the app. */
export const GATEWAY_PATH_PREFIX = '/__stacktape_tunnel/';
export const GATEWAY_CONNECT_PATH = `${GATEWAY_PATH_PREFIX}connect`;
export const GATEWAY_HEALTH_PATH = `${GATEWAY_PATH_PREFIX}health`;
export const GATEWAY_STATUS_PATH = `${GATEWAY_PATH_PREFIX}status`;
/** Served by the offline page function, through CloudFront, when the gateway cannot be reached (a stopped box). */
export const GATEWAY_OFFLINE_PATH = `${GATEWAY_PATH_PREFIX}offline`;
/** The request header that carries the ticket. */
export const GATEWAY_TICKET_HEADER = 'x-stacktape-tunnel-ticket';
/** A ticket is valid this long after it was signed; the gateway refuses one that claims a longer lifetime. */
export const GATEWAY_TICKET_TTL_SECONDS = 60;
export const GATEWAY_TICKET_MAX_TTL_SECONDS = 300;
/** Body bytes one side may send on a stream before the other grants more. */
export const STREAM_WINDOW_BYTES = 256 * 1024;
/** The largest body chunk in one data message. */
export const MAX_DATA_BYTES = 64 * 1024;
/**
 * Visitor connections the gateway serves at once, across all tunnels of the box; more get 503. A stream holds at most
 * about 450 KB: one window of response body (256 KB), the visitor connection's read buffer (128 KB) and its write
 * buffer (64 KB). 160 streams hold 72 MB at most, which the 512 MB box can spare next to the NAT, the relay and the
 * SSM agent, and which is more than a developer's tunnels need.
 */
export const GATEWAY_MAX_STREAMS = 160;
/** The CLI pings this often; CloudFront closes a WebSocket after 10 minutes without traffic. */
export const KEEPALIVE_INTERVAL_MS = 15_000;
/** Either side gives the connection up after this long without a message from the other. */
export const CONNECTION_IDLE_TIMEOUT_MS = 45_000;

export const MUX = { open: 1, head: 2, data: 3, end: 4, reset: 5, window: 6 } as const;
export type MuxType = (typeof MUX)[keyof typeof MUX];

/** The head of a visitor's request, in an `open` message. */
export type GatewayRequestHead = {
  /** Method. */
  m: string;
  /** Path and query string, as the visitor sent them. */
  u: string;
  /** Headers in order, as CloudFront passed them on. */
  h: Array<[string, string]>;
  /** The visitor's IP address. */
  ip: string;
  /** The tunnel's public host name. */
  host: string;
  /** The request asks to upgrade the connection (a WebSocket). */
  up?: boolean;
};

/** The head of the app's response, in a `head` message. A 101 makes the stream a raw two-way byte stream. */
export type GatewayResponseHead = { s: number; h: Array<[string, string]> };

export type GatewayEvent =
  | { type: 'ready'; version: number }
  /** Another session took the tunnel over; this connection closes next. */
  | { type: 'taken-over'; label: string };

export const encodeFrame = (type: MuxType, stream: number, payload: Uint8Array = new Uint8Array(0)) => {
  const frame = Buffer.allocUnsafe(5 + payload.length);
  frame[0] = type;
  frame.writeUInt32BE(stream, 1);
  frame.set(payload, 5);
  return frame;
};

export const encodeWindow = (stream: number, bytes: number) => {
  const payload = Buffer.allocUnsafe(4);
  payload.writeUInt32BE(bytes, 0);
  return encodeFrame(MUX.window, stream, payload);
};

export const decodeFrame = (message: Buffer) => {
  if (message.length < 5) return undefined;
  const type = message[0] as MuxType;
  if (type < MUX.open || type > MUX.window) return undefined;
  return { type, stream: message.readUInt32BE(1), payload: message.subarray(5) };
};

/** A ticket's claims. */
export type GatewayTicket = {
  v: number;
  /** What the ticket allows: serving the tunnel, or reading who serves it. */
  purpose: 'serve' | 'status';
  /** The tunnel's public host name; the gateway accepts the ticket only on requests for that host. */
  host: string;
  /** The tunnel's name. */
  name: string;
  session: string;
  label: string;
  /** Moves the tunnel from a session that serves it now. */
  takeOver: boolean;
  /** Seconds since the epoch, AWS time. */
  exp: number;
};

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/**
 * Signs a ticket with the network's gateway key, which only principals that may read the key's SSM parameter can do:
 * who may serve a tunnel is decided by IAM. `<claims>.<signature>`, both base64url, the signature an HMAC-SHA256 of the
 * encoded claims.
 */
export const signGatewayTicket = ({
  key,
  claims,
  now,
  ttlSeconds = GATEWAY_TICKET_TTL_SECONDS
}: {
  key: string;
  claims: Omit<GatewayTicket, 'v' | 'exp'>;
  /** AWS time in milliseconds. */
  now: number;
  ttlSeconds?: number;
}) => {
  const payload = base64url(
    JSON.stringify({ v: GATEWAY_PROTOCOL_VERSION, ...claims, exp: Math.floor(now / 1000) + ttlSeconds })
  );
  return `${payload}.${base64url(createHmac('sha256', key).update(payload).digest())}`;
};

/** The ticket's claims when its signature is valid and it has not expired; the gateway's check, for tests. */
export const verifyGatewayTicket = ({ key, ticket, now }: { key: string; ticket: string; now: number }) => {
  const [payload, signature, ...rest] = ticket.split('.');
  if (!payload || !signature || rest.length) return undefined;
  const expected = createHmac('sha256', key).update(payload).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  let claims: GatewayTicket;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  const seconds = Math.floor(now / 1000);
  if (claims.v !== GATEWAY_PROTOCOL_VERSION || claims.exp <= seconds) return undefined;
  if (claims.exp - seconds > GATEWAY_TICKET_MAX_TTL_SECONDS) return undefined;
  return claims;
};

/** A new gateway key: 32 random bytes, base64url. */
export const createGatewayKey = () => randomBytes(32).toString('base64url');
