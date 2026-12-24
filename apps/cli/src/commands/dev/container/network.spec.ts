import { afterEach, expect, test } from 'bun:test';
import { Agent, createServer as createHttpServer, get } from 'node:http';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import {
  createRunRoute,
  ensureLoopbackRelays,
  findSpareLoopbackPort,
  isInIpv4Subnet,
  parseBridgeIpam,
  startLoopbackRelay,
  startPortSwitch,
  stopLoopbackRelays
} from './network';

const servers: { close: () => unknown }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A loopback-only server that answers each connection with `greeting`, as a local database's published port does. */
const loopbackServer = async (greeting: string) => {
  const server = createServer((socket) => socket.end(greeting));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return (server.address() as AddressInfo).port;
};

const read = (host: string, port: number) =>
  new Promise<string>((resolve) => {
    let data = '';
    const socket = connect({ host, port });
    socket.on('data', (chunk) => (data += chunk.toString()));
    socket.on('close', () => resolve(data));
    socket.on('error', () => resolve(data));
  });

test('the default bridge gives the IPv4 gateway that host.docker.internal points at', () => {
  expect(
    parseBridgeIpam('[{"Subnet":"fd00::/64","Gateway":"fd00::1"},{"Subnet":"172.17.0.0/16","Gateway":"172.17.0.1"}]')
  ).toEqual({ subnet: '172.17.0.0/16', gateway: '172.17.0.1' });
  expect(parseBridgeIpam('[]')).toBeUndefined();
  expect(parseBridgeIpam('')).toBeUndefined();
});

test('only clients in the bridge subnet count as containers', () => {
  expect(isInIpv4Subnet('172.17.0.5', '172.17.0.0/16')).toBeTrue();
  expect(isInIpv4Subnet('::ffff:172.17.255.254', '172.17.0.0/16')).toBeTrue();
  expect(isInIpv4Subnet('172.18.0.5', '172.17.0.0/16')).toBeFalse();
  expect(isInIpv4Subnet('192.168.1.20', '172.17.0.0/16')).toBeFalse();
  expect(isInIpv4Subnet('::1', '172.17.0.0/16')).toBeFalse();
});

test('a relay passes connections from allowed clients to the loopback port and refuses others', async () => {
  const port = await loopbackServer('loopback-only');
  // 127.0.0.2 stands in for the bridge gateway: an address of this machine where the database does not listen.
  expect(await read('127.0.0.2', port)).toBe('');
  const relay = await startLoopbackRelay({ bindAddress: '127.0.0.2', port, subnet: '127.0.0.0/8' });
  servers.push(relay!);
  expect(await read('127.0.0.2', port)).toBe('loopback-only');

  const otherPort = await loopbackServer('not for you');
  const strict = await startLoopbackRelay({ bindAddress: '127.0.0.2', port: otherPort, subnet: '172.17.0.0/16' });
  servers.push(strict!);
  expect(await read('127.0.0.2', otherPort)).toBe('');
});

test('a port that already listens on every address needs no relay', async () => {
  const wildcard: Server = createServer((socket) => socket.end('published'));
  await new Promise<void>((resolve) => wildcard.listen(0, '0.0.0.0', resolve));
  servers.push(wildcard);
  const port = (wildcard.address() as AddressInfo).port;
  expect(await startLoopbackRelay({ bindAddress: '127.0.0.2', port })).toBeUndefined();
  expect(await read('127.0.0.2', port)).toBe('published');
});

test('a relay that failed to start is started again on the next attempt', async () => {
  const port = await loopbackServer('second try');
  // 192.0.2.1 (TEST-NET-1) is no address of this machine, so the relay cannot listen there.
  const unbindable = { mode: 'bridge' as const, dockerArgs: [], gatewayAddress: '192.0.2.1' };
  await expect(ensureLoopbackRelays(unbindable, [port])).rejects.toThrow();
  await ensureLoopbackRelays({ mode: 'bridge', dockerArgs: [], gatewayAddress: '127.0.0.2' }, [port]);
  try {
    expect(await read('127.0.0.2', port)).toBe('second try');
  } finally {
    await stopLoopbackRelays();
  }
});

// r2cc finding 3: a rebuilt container that crashed on start left nothing serving. The stable port is a switch: the new
// run takes it over only once it serves, and a connection to a run that does not listen is closed.
test('a port switch passes connections to the current run and switches to the next one', async () => {
  const previous = await loopbackServer('previous build');
  const next = await loopbackServer('next build');
  const stablePort = await findSpareLoopbackPort();
  const portSwitch = await startPortSwitch({ port: stablePort, targetPort: previous });
  servers.push(portSwitch);
  expect(await read('127.0.0.1', stablePort)).toBe('previous build');
  portSwitch.setTarget(next);
  expect(await read('127.0.0.1', stablePort)).toBe('next build');
  portSwitch.setTarget(await findSpareLoopbackPort());
  expect(await read('127.0.0.1', stablePort)).toBe('');
  // Loopback only: not on another address of this machine.
  expect(await read('127.0.0.2', stablePort)).toBe('');
});

// The previous container runs for another 2 s after the switch. A browser that keeps its connection must not get its
// answers from there.
test('after a switch, a kept connection reaches the next run, and a request in progress is still answered', async () => {
  const httpServer = async (build: string) => {
    const server = createHttpServer((request, response) => {
      setTimeout(() => response.end(build), request.url === '/slow' ? 300 : 0);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push({ close: () => server.closeAllConnections() }, server);
    return (server.address() as AddressInfo).port;
  };
  const previous = await httpServer('previous build');
  const next = await httpServer('next build');
  const stablePort = await findSpareLoopbackPort();
  const portSwitch = await startPortSwitch({ port: stablePort, targetPort: previous });
  servers.push(portSwitch);
  const browser = () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    servers.push({ close: () => agent.destroy() });
    return (path: string) =>
      new Promise<string>((resolve, reject) => {
        get({ host: '127.0.0.1', port: stablePort, path, agent }, (response) => {
          let body = '';
          response.on('data', (chunk) => (body += chunk));
          response.on('end', () => resolve(body));
        }).on('error', reject);
      });
  };
  const idle = browser();
  const busy = browser();
  expect(await idle('/')).toBe('previous build');
  const inProgress = busy('/slow');
  await new Promise((resolve) => setTimeout(resolve, 100));

  portSwitch.setTarget(next);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await idle('/')).toBe('next build');
  expect(await inProgress).toBe('previous build');
});

// A crashed run's published port is free, and another program can take it: the stable port and the public URL must
// lead nowhere until the replacement serves, on its own network as on the host network.
test('the stable port and the public URL lead nowhere after the routed run exits, until its replacement serves', async () => {
  const crashed = await loopbackServer('crashed build');
  const replacement = await loopbackServer('replacement build');
  const stablePort = await findSpareLoopbackPort();
  const portSwitch = await startPortSwitch({ port: stablePort });
  servers.push(portSwitch);
  const publicTargets: unknown[] = [];
  type Run = { publishedPorts: number[]; served: boolean; exited: boolean; listenHost?: '127.0.0.1' | '::1' };
  const route = createRunRoute<Run>({
    portSwitches: [portSwitch],
    publicPort: stablePort,
    switched: true,
    servePublicUrl: (target) => publicTargets.push(target)
  });
  const first: Run = { publishedPorts: [crashed], served: false, exited: false };
  route.routeTo(first);
  route.serves(first);
  expect(await read('127.0.0.1', stablePort)).toBe('crashed build');
  expect(publicTargets.at(-1)).toEqual({ port: stablePort, host: '127.0.0.1' });

  first.exited = true;
  route.ends(first);
  // Another program now listens on the port the crashed run published.
  expect(await read('127.0.0.1', stablePort)).toBe('');
  expect(publicTargets.at(-1)).toBeUndefined();

  const second: Run = { publishedPorts: [replacement], served: false, exited: false };
  route.routeTo(second);
  expect(publicTargets.at(-1)).toBeUndefined();
  route.serves(second);
  expect(await read('127.0.0.1', stablePort)).toBe('replacement build');
  expect(publicTargets.at(-1)).toEqual({ port: stablePort, host: '127.0.0.1' });

  // A run that is not routed to (the previous build once the next one took over) changes nothing when it stops.
  route.ends(first);
  expect(publicTargets.at(-1)).toEqual({ port: stablePort, host: '127.0.0.1' });
});

test('on the host network the public URL leads to the loopback address on which the container accepted', () => {
  const publicTargets: unknown[] = [];
  type Run = { publishedPorts: number[]; served: boolean; exited: boolean; listenHost?: '127.0.0.1' | '::1' };
  const route = createRunRoute<Run>({
    portSwitches: [],
    publicPort: 3000,
    switched: false,
    servePublicUrl: (target) => publicTargets.push(target)
  });
  const run: Run = { publishedPorts: [3000], served: false, exited: false, listenHost: '::1' };
  route.routeTo(run);
  route.serves(run);
  expect(publicTargets.at(-1)).toEqual({ port: 3000, host: '::1' });
  route.ends(run);
  expect(publicTargets.at(-1)).toBeUndefined();
});
