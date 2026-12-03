import { TUNNEL_STACK_NAME_PREFIX } from '@stacktape/naming/shared-stacks';
import {
  CONNECTION_IDLE_TIMEOUT_MS,
  GATEWAY_CONNECT_PATH,
  GATEWAY_HEALTH_PATH,
  GATEWAY_PORT,
  GATEWAY_PROTOCOL_VERSION,
  GATEWAY_STATUS_PATH,
  GATEWAY_TICKET_HEADER,
  GATEWAY_TICKET_MAX_TTL_SECONDS,
  GATEWAY_MAX_STREAMS,
  MAX_DATA_BYTES,
  MUX,
  STREAM_WINDOW_BYTES
} from './gateway-protocol';
import { TUNNEL_OFFLINE_PAGE, tunnelPageHtml } from './protocol';

/** Increment when the gateway changes: the CLI updates a gateway that reports an older version. */
export const TUNNEL_GATEWAY_VERSION = 2;

/**
 * The tunnel gateway: the dev box program behind the CloudFront distributions of `stacktape tunnel --websockets`. It
 * uses only the standard library of Python 3.9, the interpreter Amazon Linux 2023 ships, and runs as its own
 * unprivileged systemd service next to the relay (see `gateway-install.ts`).
 *
 * It listens on the box's private IP; the box security group admits only CloudFront's VPC origin to that port, so every
 * connection is a CloudFront distribution of this account. Each tunnel has its own distribution, and the `Host` header
 * names it.
 *
 * - `GATEWAY_CONNECT_PATH` with a valid ticket (see `signGatewayTicket`; the key is in an SSM parameter only IAM
 *   principals of the account can read) opens the session of a tunnel: one WebSocket, over which every visitor
 *   connection travels as a stream (see `gateway-protocol.ts`). One session serves a host at a time. Another session of
 *   the same host is refused with 409 and the holder, unless its ticket says `takeOver`: the session serving now is told
 *   `taken-over` and closed. The same session connecting again replaces its old connection.
 * - Any other request for a host with a session goes to that session as a stream: the head, the body as it arrives, and
 *   back the response head and body. A response the session started with 101 makes the stream a raw byte stream both
 *   ways, which carries a WebSocket of the visitor to the app. Without a session, the visitor gets the offline page.
 * - `GATEWAY_HEALTH_PATH` answers the version; `GATEWAY_STATUS_PATH`, with a status ticket, who serves the host.
 *
 * While a session is connected, the gateway holds a presence connection to the relay for it, so the box keeps running;
 * the relay stops the box as before once no session and no dev session has been connected for its idle time. The key is
 * read with the AWS CLI when the gateway starts, and again when a ticket fails the check (a key created later).
 * `STACKTAPE_GATEWAY_KEY` and `STACKTAPE_GATEWAY_PORT` exist for tests.
 */
export const TUNNEL_GATEWAY_SOURCE = String.raw`#!/usr/bin/env python3
import asyncio
import base64
import hashlib
import hmac
import json
import os
import sys
import time
from http import HTTPStatus

VERSION = ${TUNNEL_GATEWAY_VERSION}
PROTOCOL = ${GATEWAY_PROTOCOL_VERSION}
LISTEN_HOST = sys.argv[1]
KEY_PARAMETER = sys.argv[2] if len(sys.argv) > 2 else ''
PORT = int(os.environ.get('STACKTAPE_GATEWAY_PORT', '${GATEWAY_PORT}'))
RELAY_PORT = int(os.environ.get('STACKTAPE_RELAY_CONTROL_PORT', '7835'))
CONNECT_PATH = '${GATEWAY_CONNECT_PATH}'
HEALTH_PATH = '${GATEWAY_HEALTH_PATH}'
STATUS_PATH = '${GATEWAY_STATUS_PATH}'
TICKET_HEADER = '${GATEWAY_TICKET_HEADER}'
TUNNEL_STACK_PREFIX = '${TUNNEL_STACK_NAME_PREFIX}'
MAX_TICKET_TTL = ${GATEWAY_TICKET_MAX_TTL_SECONDS}
WINDOW = ${STREAM_WINDOW_BYTES}
MAX_DATA = ${MAX_DATA_BYTES}
IDLE_SECONDS = ${CONNECTION_IDLE_TIMEOUT_MS / 1000}
OPEN, HEAD, DATA, END, RESET, GRANT = ${MUX.open}, ${MUX.head}, ${MUX.data}, ${MUX.end}, ${MUX.reset}, ${MUX.window}
OFFLINE_PAGE = ${JSON.stringify(tunnelPageHtml(TUNNEL_OFFLINE_PAGE))}
WS_GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
MAX_HEAD_BYTES = 65536
MAX_MESSAGE_BYTES = 4 * 1024 * 1024
MAX_STREAMS = int(os.environ.get('STACKTAPE_GATEWAY_MAX_STREAMS', '${GATEWAY_MAX_STREAMS}'))

sessions = {}
active = {'streams': 0}
background = set()
key_state = {'key': None, 'loaded_at': -60.0}


def log(message):
    print('stacktape-gateway: ' + message, flush=True)


class BadRequest(Exception):
    def __init__(self, status):
        Exception.__init__(self, status)
        self.status = status


def header(headers, name):
    for key, value in headers:
        if key.lower() == name:
            return value
    return None


def is_upgrade(headers):
    connection = (header(headers, 'connection') or '').lower()
    return bool(header(headers, 'upgrade')) and 'upgrade' in connection


def b64decode(text):
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


# --- Keys and tickets -------------------------------------------------------------------------------------------------

async def load_key(force=False):
    if os.environ.get('STACKTAPE_GATEWAY_KEY'):
        return os.environ['STACKTAPE_GATEWAY_KEY']
    if key_state['key'] and not force:
        return key_state['key']
    # A ticket that fails the check reads the key again, at most every 10 s.
    if time.monotonic() - key_state['loaded_at'] < 10:
        return key_state['key']
    key_state['loaded_at'] = time.monotonic()
    try:
        process = await asyncio.create_subprocess_exec(
            'aws', 'ssm', 'get-parameter', '--name', KEY_PARAMETER, '--with-decryption', '--query', 'Parameter.Value',
            '--output', 'text', '--cli-connect-timeout', '5', '--cli-read-timeout', '10',
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await asyncio.wait_for(process.communicate(), 40)
        if process.returncode == 0 and out.strip():
            key_state['key'] = out.decode().strip()
        else:
            log('could not read the key from %s: %s' % (KEY_PARAMETER, err.decode(errors='replace').strip()[-300:]))
    except Exception as error:
        log('could not read the key from %s: %s' % (KEY_PARAMETER, error))
    return key_state['key']


def check_ticket(key, ticket, host, purpose):
    payload, _, signature = ticket.partition('.')
    if not payload or not signature or '.' in signature:
        return None
    expected = hmac.new(key.encode(), payload.encode(), hashlib.sha256).digest()
    try:
        if not hmac.compare_digest(b64decode(signature), expected):
            return None
        claims = json.loads(b64decode(payload))
    except Exception:
        return None
    if not isinstance(claims, dict) or claims.get('v') != PROTOCOL:
        return None
    expires = claims.get('exp')
    now = time.time()
    if not isinstance(expires, (int, float)) or expires <= now or expires - now > MAX_TICKET_TTL:
        return None
    if claims.get('host') != host or claims.get('purpose') != purpose:
        return None
    for name in ('name', 'session', 'label'):
        if not isinstance(claims.get(name), str):
            return None
    return claims


async def verify_ticket(ticket, host, purpose):
    if not ticket or not host:
        return None
    key = await load_key()
    claims = check_ticket(key, ticket, host, purpose) if key else None
    if claims is None:
        key = await load_key(force=True)
        claims = check_ticket(key, ticket, host, purpose) if key else None
    return claims


# --- WebSocket framing --------------------------------------------------------------------------------------------------

def ws_frame(opcode, payload):
    length = len(payload)
    if length < 126:
        head = bytes([128 | opcode, length])
    elif length < 65536:
        head = bytes([128 | opcode, 126]) + length.to_bytes(2, 'big')
    else:
        head = bytes([128 | opcode, 127]) + length.to_bytes(8, 'big')
    return head + payload


def unmask(payload, mask):
    if not payload:
        return payload
    repeated = (mask * (len(payload) // 4 + 1))[:len(payload)]
    return (int.from_bytes(payload, 'big') ^ int.from_bytes(repeated, 'big')).to_bytes(len(payload), 'big')


async def ws_read_frame(reader):
    first, second = await reader.readexactly(2)
    length = second & 127
    if length == 126:
        length = int.from_bytes(await reader.readexactly(2), 'big')
    elif length == 127:
        length = int.from_bytes(await reader.readexactly(8), 'big')
    if length > MAX_MESSAGE_BYTES:
        raise ValueError('frame too large')
    mask = await reader.readexactly(4) if second & 128 else None
    payload = await reader.readexactly(length)
    return first & 128, first & 15, unmask(payload, mask) if mask else payload


async def ws_read_message(reader):
    """One whole message; control frames between the fragments of a message are returned on their own."""
    parts = []
    opcode = None
    while True:
        fin, frame_opcode, payload = await ws_read_frame(reader)
        if frame_opcode >= 8:
            return frame_opcode, payload
        if frame_opcode != 0:
            opcode = frame_opcode
            parts = []
        parts.append(payload)
        if sum(len(part) for part in parts) > MAX_MESSAGE_BYTES:
            raise ValueError('message too large')
        if fin and opcode is not None:
            return opcode, b''.join(parts)


def mux(kind, stream_id, payload=b''):
    return bytes([kind]) + stream_id.to_bytes(4, 'big') + payload


# --- Sessions -------------------------------------------------------------------------------------------------------

class Stream:
    def __init__(self, session, stream_id):
        self.session = session
        self.id = stream_id
        self.credit = WINDOW
        self.credit_changed = asyncio.Event()
        self.head = asyncio.get_event_loop().create_future()
        self.incoming = asyncio.Queue()
        self.failed = False

    async def send_data(self, data):
        view = memoryview(data)
        while len(view):
            while self.credit <= 0:
                if self.failed:
                    raise ConnectionError('the stream was reset')
                self.credit_changed.clear()
                await self.credit_changed.wait()
            if self.failed:
                raise ConnectionError('the stream was reset')
            part = bytes(view[:min(len(view), self.credit, MAX_DATA)])
            self.credit -= len(part)
            await self.session.send(mux(DATA, self.id, part))
            view = view[len(part):]

    def grant(self, count):
        self.credit += count
        self.credit_changed.set()

    def fail(self):
        if self.failed:
            return
        self.failed = True
        self.credit_changed.set()
        if not self.head.done():
            self.head.set_exception(ConnectionError('the session ended'))
            self.head.exception()
        self.incoming.put_nowait(ConnectionError('the stream was reset'))

    async def reset(self):
        self.fail()
        self.session.streams.pop(self.id, None)
        try:
            await self.session.send(mux(RESET, self.id))
        except Exception:
            pass

    def done(self):
        self.session.streams.pop(self.id, None)


class Session:
    def __init__(self, reader, writer, claims, since):
        self.reader = reader
        self.writer = writer
        self.host = claims['host']
        self.name = claims['name']
        self.session = claims['session']
        self.label = claims['label']
        self.since = since
        self.streams = {}
        self.next_id = 1
        self.lock = asyncio.Lock()
        self.closed = False
        self.last_seen = time.monotonic()

    async def send(self, payload, opcode=2):
        if self.closed:
            raise ConnectionError('the session ended')
        async with self.lock:
            self.writer.write(ws_frame(opcode, payload))
            await self.writer.drain()

    def open_stream(self):
        stream = Stream(self, self.next_id)
        self.next_id += 1
        self.streams[stream.id] = stream
        return stream

    def dispatch(self, payload):
        if len(payload) < 5:
            return
        kind = payload[0]
        stream = self.streams.get(int.from_bytes(payload[1:5], 'big'))
        if stream is None:
            return
        body = payload[5:]
        if kind == HEAD and not stream.head.done():
            try:
                head = json.loads(body)
                stream.head.set_result(head)
            except Exception:
                stream.fail()
        elif kind == DATA:
            stream.incoming.put_nowait(body)
        elif kind == END:
            stream.incoming.put_nowait(None)
        elif kind == RESET:
            stream.fail()
            stream.done()
        elif kind == GRANT and len(body) == 4:
            stream.grant(int.from_bytes(body, 'big'))

    async def watch(self):
        while not self.closed:
            await asyncio.sleep(5)
            if time.monotonic() - self.last_seen > IDLE_SECONDS:
                log('session of %s silent for %d s, closing it' % (self.host, IDLE_SECONDS))
                self.close()

    async def run(self):
        watchdog = asyncio.ensure_future(self.watch())
        try:
            while not self.closed:
                opcode, payload = await ws_read_message(self.reader)
                self.last_seen = time.monotonic()
                if opcode == 8:
                    try:
                        await self.send(payload[:2], opcode=8)
                    except Exception:
                        pass
                    break
                if opcode == 9:
                    await self.send(payload, opcode=10)
                elif opcode == 2:
                    self.dispatch(payload)
        except (asyncio.IncompleteReadError, ConnectionError, ValueError, OSError):
            pass
        finally:
            watchdog.cancel()
            self.close()

    async def take_over(self, label):
        try:
            await asyncio.wait_for(self.send(json.dumps({'type': 'taken-over', 'label': label}).encode(), opcode=1), 5)
            await asyncio.wait_for(self.send(b'\x0f\xa0', opcode=8), 5)
        except Exception:
            pass
        self.close()

    def close(self):
        if self.closed:
            return
        self.closed = True
        for stream in list(self.streams.values()):
            stream.fail()
        self.streams.clear()
        try:
            self.writer.transport.abort()
        except Exception:
            pass


async def hold_presence(session):
    """Keeps the box running while the session is connected: a presence connection to the relay, as dev sessions hold."""
    message = {'Presence': {'owner': 'stacktape-tunnel', 'label': session.label, 'session': session.session,
                            'stack': TUNNEL_STACK_PREFIX + session.name, 'exclusive': False, 'held': False,
                            'takeOver': False}}
    while not session.closed:
        writer = None
        try:
            reader, writer = await asyncio.open_connection('127.0.0.1', RELAY_PORT)
            writer.write(json.dumps(message).encode() + b'\0')
            await writer.drain()
            while not session.closed:
                await reader.readuntil(b'\0')
        except asyncio.CancelledError:
            if writer:
                writer.close()
            raise
        except Exception:
            pass
        if writer:
            writer.close()
        await asyncio.sleep(5)


# --- HTTP ----------------------------------------------------------------------------------------------------------

async def read_request(reader):
    try:
        data = await reader.readuntil(b'\r\n\r\n')
    except asyncio.LimitOverrunError:
        raise BadRequest(431)
    except asyncio.IncompleteReadError as error:
        if error.partial.strip():
            raise BadRequest(400)
        return None
    lines = data[:-4].decode('latin-1').split('\r\n')
    parts = lines[0].split(' ')
    if len(parts) != 3 or not parts[2].startswith('HTTP/1.'):
        raise BadRequest(400)
    headers = []
    for line in lines[1:]:
        name, separator, value = line.partition(':')
        if not separator or not name.strip():
            raise BadRequest(400)
        headers.append((name.strip(), value.strip()))
    return parts[0], parts[1], headers


async def body_chunks(reader, headers):
    encoding = (header(headers, 'transfer-encoding') or '').lower()
    if 'chunked' in encoding:
        while True:
            line = await reader.readuntil(b'\r\n')
            size = int(line.split(b';')[0].strip() or b'0', 16)
            if size == 0:
                while (await reader.readuntil(b'\r\n')) != b'\r\n':
                    pass
                return
            remaining = size
            while remaining:
                part = await reader.read(min(remaining, MAX_DATA))
                if not part:
                    raise ConnectionError('the request body ended early')
                remaining -= len(part)
                yield part
            await reader.readexactly(2)
    else:
        remaining = int(header(headers, 'content-length') or '0')
        while remaining > 0:
            part = await reader.read(min(remaining, MAX_DATA))
            if not part:
                raise ConnectionError('the request body ended early')
            remaining -= len(part)
            yield part


async def skip_body(reader, headers):
    async for _ in body_chunks(reader, headers):
        pass


def reason(status):
    try:
        return HTTPStatus(status).phrase
    except ValueError:
        return 'Status'


def response_head(status, headers):
    lines = ['HTTP/1.1 %d %s' % (status, reason(status))]
    for name, value in headers:
        if '\r' in name or '\n' in name or '\r' in value or '\n' in value:
            continue
        lines.append('%s: %s' % (name, value))
    return ('\r\n'.join(lines) + '\r\n\r\n').encode('latin-1', errors='replace')


async def respond(writer, status, body, content_type='text/plain; charset=utf-8', extra=()):
    if isinstance(body, str):
        body = body.encode()
    writer.write(response_head(status, [('Content-Type', content_type), ('Cache-Control', 'no-store'),
                                        ('Content-Length', str(len(body)))] + list(extra)) + body)
    await writer.drain()


def viewer_ip(headers):
    # CloudFront appends the visitor's address to X-Forwarded-For; only CloudFront reaches this port.
    forwarded = header(headers, 'x-forwarded-for') or ''
    return forwarded.split(',')[-1].strip()


async def accept_session(reader, writer, host, headers):
    claims = await verify_ticket(header(headers, TICKET_HEADER), host, 'serve')
    if claims is None or not is_upgrade(headers) or not header(headers, 'sec-websocket-key'):
        await respond(writer, 403, json.dumps({'error': 'The ticket is missing, expired or not valid for this address.'}),
                      'application/json')
        return
    current = sessions.get(host)
    if current and current.session != claims['session'] and not claims.get('takeOver'):
        await respond(writer, 409, json.dumps({'holder': {'label': current.label, 'since': current.since}}),
                      'application/json')
        return
    accept = base64.b64encode(hashlib.sha1(header(headers, 'sec-websocket-key').encode() + WS_GUID).digest())
    writer.write(response_head(101, [('Upgrade', 'websocket'), ('Connection', 'Upgrade'),
                                     ('Sec-WebSocket-Accept', accept.decode())]))
    since = current.since if current and current.session == claims['session'] else int(time.time() * 1000)
    session = Session(reader, writer, claims, since)
    sessions[host] = session
    if current:
        if current.session != session.session:
            log('%s taken over by another session' % host)
            task = asyncio.ensure_future(current.take_over(session.label))
            background.add(task)
            task.add_done_callback(background.discard)
        else:
            current.close()
    log('session for %s connected' % host)
    presence = asyncio.ensure_future(hold_presence(session))
    try:
        await session.send(json.dumps({'type': 'ready', 'version': VERSION}).encode(), opcode=1)
        await session.run()
    except Exception:
        pass
    finally:
        presence.cancel()
        session.close()
        if sessions.get(host) is session:
            del sessions[host]
            log('session for %s ended' % host)


async def pump_request_body(stream, reader, headers):
    async for chunk in body_chunks(reader, headers):
        await stream.send_data(chunk)
    await stream.session.send(mux(END, stream.id))


async def pump_raw(stream, reader):
    try:
        while True:
            data = await reader.read(MAX_DATA)
            if not data:
                break
            await stream.send_data(data)
        await stream.session.send(mux(END, stream.id))
    except Exception:
        await stream.reset()


async def write_incoming(stream, writer, chunked):
    """Writes the response body from the session; False when the stream was reset or the visitor went away."""
    while True:
        item = await stream.incoming.get()
        if item is None:
            if chunked:
                writer.write(b'0\r\n\r\n')
                await writer.drain()
            return True
        if isinstance(item, Exception):
            return False
        if item:
            writer.write(b'%x\r\n%s\r\n' % (len(item), item) if chunked else item)
            await writer.drain()
            try:
                await stream.session.send(mux(GRANT, stream.id, len(item).to_bytes(4, 'big')))
            except Exception:
                return False


async def relay_request(session, reader, writer, method, target, headers, host):
    """Passes one request to the session and its response back. True when the connection can take another request."""
    upgrade = is_upgrade(headers)
    stream = session.open_stream()
    head = {'m': method, 'u': target, 'h': [[name, value] for name, value in headers], 'ip': viewer_ip(headers),
            'host': host}
    if upgrade:
        head['up'] = True
    pump = None
    try:
        await session.send(mux(OPEN, stream.id, json.dumps(head).encode()))
        if not upgrade:
            pump = asyncio.ensure_future(pump_request_body(stream, reader, headers))
            await asyncio.wait([stream.head, pump], return_when=asyncio.FIRST_COMPLETED)
            if not stream.head.done() and (pump.cancelled() or pump.exception() is not None):
                await stream.reset()
                return False
        response = await stream.head
    except Exception:
        if pump:
            pump.cancel()
        stream.done()
        await respond(writer, 502, 'The session that served this address ended before the app answered. Try again.\n')
        return False
    status = int(response.get('s') or 502)
    response_headers = [(str(name), str(value)) for name, value in response.get('h') or []]
    if upgrade and status == 101:
        writer.write(response_head(101, response_headers))
        await writer.drain()
        upstream = asyncio.ensure_future(pump_raw(stream, reader))
        try:
            await write_incoming(stream, writer, False)
        except Exception:
            pass
        upstream.cancel()
        await stream.reset()
        return False
    no_body = method == 'HEAD' or status in (204, 304) or status < 200
    kept = [(name, value) for name, value in response_headers
            if name.lower() not in ('transfer-encoding', 'connection', 'keep-alive', 'content-length')]
    if not no_body:
        kept.append(('Transfer-Encoding', 'chunked'))
    try:
        writer.write(response_head(status, kept))
        complete = await write_incoming(stream, writer, not no_body)
    except Exception:
        complete = False
    if not complete:
        if pump:
            pump.cancel()
        await stream.reset()
        return False
    if pump:
        # The app answered; the rest of the request body still has to be read before the next request.
        try:
            await asyncio.wait_for(pump, 5)
        except Exception:
            await stream.reset()
            return False
    stream.done()
    return not upgrade and (header(headers, 'connection') or '').lower() != 'close'


async def handle(reader, writer):
    try:
        while True:
            try:
                request = await read_request(reader)
            except BadRequest as error:
                await respond(writer, error.status, 'Bad request.\n', extra=[('Connection', 'close')])
                return
            if request is None:
                return
            method, target, headers = request
            host = (header(headers, 'host') or '').lower()
            path = target.split('?', 1)[0]
            if path == CONNECT_PATH:
                await accept_session(reader, writer, host, headers)
                return
            if path == HEALTH_PATH:
                await skip_body(reader, headers)
                await respond(writer, 200, json.dumps({'version': VERSION}), 'application/json')
                continue
            if path == STATUS_PATH:
                await skip_body(reader, headers)
                if await verify_ticket(header(headers, TICKET_HEADER), host, 'status') is None:
                    await respond(writer, 403, json.dumps({'error': 'The ticket is missing, expired or not valid.'}),
                                  'application/json')
                    continue
                current = sessions.get(host)
                await respond(writer, 200, json.dumps({'version': VERSION, 'session': {
                    'label': current.label, 'since': current.since, 'session': current.session} if current else None}),
                    'application/json')
                continue
            session = sessions.get(host)
            if session is None or session.closed:
                if is_upgrade(headers):
                    await respond(writer, 503, OFFLINE_PAGE, 'text/html; charset=utf-8')
                    return
                await skip_body(reader, headers)
                await respond(writer, 503, OFFLINE_PAGE, 'text/html; charset=utf-8', [('Retry-After', '5')])
                continue
            if active['streams'] >= MAX_STREAMS:
                await respond(writer, 503, 'The tunnel gateway serves as many connections as it can hold. Try again.\n',
                              extra=[('Retry-After', '5'), ('Connection', 'close')])
                return
            active['streams'] += 1
            try:
                if not await relay_request(session, reader, writer, method, target, headers, host):
                    return
            finally:
                active['streams'] -= 1
    except (asyncio.IncompleteReadError, ConnectionError, OSError, ValueError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def main():
    await load_key()
    server = await asyncio.start_server(handle, LISTEN_HOST, PORT, reuse_address=True, limit=MAX_HEAD_BYTES)
    log('ready (version %d) on %s:%d' % (VERSION, LISTEN_HOST, PORT))
    async with server:
        await server.serve_forever()


asyncio.run(main())
`;
