import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  encodeGatewayForParameter,
  GATEWAY_PARAMETER_PART_BYTES,
  GATEWAY_STARTER_SCRIPT,
  getGatewayInstallScript,
  packGatewaySource,
  splitGatewayForParameters
} from './gateway-install';
import { TUNNEL_GATEWAY_SOURCE } from './gateway-source';

const sourceParameterName = '/stacktape/dev-network/stacktape-dev-network/gateway';
const keyParameterName = '/stacktape/dev-network/stacktape-dev-network/gateway-key';

// A gateway that grew: random text compresses badly, so it needs more than two parameters.
const largerGateway = `${TUNNEL_GATEWAY_SOURCE}\n${Array.from({ length: 120 }, () => `x = '${randomBytes(48).toString('hex')}'`).join('\n')}\n`;

let server: ReturnType<typeof Bun.serve> | undefined;
let directory: string | undefined;

afterEach(async () => {
  await server?.stop(true);
  if (directory) rmSync(directory, { recursive: true, force: true });
  server = undefined;
  directory = undefined;
});

test('the packed gateway takes as many standard parameters as its size needs', () => {
  for (const source of [TUNNEL_GATEWAY_SOURCE, largerGateway]) {
    const parts = splitGatewayForParameters(source);
    const encoded = encodeGatewayForParameter(source);
    expect(parts).toHaveLength(Math.ceil(encoded.length / GATEWAY_PARAMETER_PART_BYTES));
    for (const part of parts) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(GATEWAY_PARAMETER_PART_BYTES);
    expect(parts.join('')).toBe(encoded);
  }
  expect(splitGatewayForParameters(largerGateway).length).toBeGreaterThan(2);
});

/**
 * Runs the gateway starter as systemd does, by real bash, base64 and gunzip, against a scripted instance metadata
 * server. A fake `aws` answers each part's value and ParameterNotFound after the last, or fails a part as it fails
 * without credentials; a fake Python records what it was asked to run.
 */
const runStarter = async ({
  parameter,
  installed,
  failPart
}: {
  parameter?: string[];
  installed?: string;
  failPart?: number;
}) => {
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      if (path === '/latest/api/token') return new Response('token');
      if (path === '/latest/meta-data/placement/region') return new Response('eu-west-1');
      if (path === '/latest/meta-data/local-ipv4') return new Response('10.230.9.138');
      return new Response('', { status: 404 });
    }
  });
  directory = mkdtempSync(join(tmpdir(), 'stacktape-gateway-starter-'));
  const gateway = join(directory, 'state', 'gateway.py');
  if (installed !== undefined) {
    mkdirSync(dirname(gateway), { recursive: true });
    writeFileSync(gateway, installed);
  }
  const calls = join(directory, 'calls');
  // One file per parameter part, named like the part's number.
  parameter?.forEach((part, index) => writeFileSync(join(directory!, `value-${index + 1}`), `${part}\n`));
  writeFileSync(
    join(directory, 'aws'),
    [
      '#!/bin/bash',
      `echo "aws $*" >> ${JSON.stringify(calls)}`,
      'name=$6',
      `[ "\${name##*/}" = "${failPart ?? 0}" ] && { echo 'Unable to locate credentials' >&2; exit 253; }`,
      `value=${JSON.stringify(directory)}/value-\${name##*/}`,
      `[ -f "$value" ] || { echo 'An error occurred (ParameterNotFound) when calling the GetParameter operation' >&2; exit 254; }`,
      'cat "$value"',
      ''
    ].join('\n')
  );
  writeFileSync(join(directory, 'python'), `#!/bin/bash\necho "python $* $AWS_REGION" >> ${JSON.stringify(calls)}\n`);
  for (const name of ['aws', 'python']) chmodSync(join(directory, name), 0o755);
  writeFileSync(join(directory, 'starter.sh'), GATEWAY_STARTER_SCRIPT);
  const child = Bun.spawn(['bash', join(directory, 'starter.sh'), sourceParameterName, keyParameterName], {
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      STACKTAPE_IMDS_URL: `http://127.0.0.1:${server.port}`,
      STACKTAPE_GATEWAY_PATH: gateway,
      STACKTAPE_PYTHON: join(directory, 'python')
    },
    stdout: 'ignore',
    stderr: 'ignore'
  });
  return {
    exitCode: await child.exited,
    calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [],
    gateway: existsSync(gateway) ? readFileSync(gateway, 'utf8') : undefined,
    gatewayPath: gateway
  };
};

const readPart = (part: number) =>
  `aws ssm get-parameter --region eu-west-1 --name ${sourceParameterName}/${part} --query Parameter.Value --output text --cli-connect-timeout 5 --cli-read-timeout 10`;

test("the gateway service installs the parameters' gateway, then runs it on the private IP with the key's name", async () => {
  const parts = splitGatewayForParameters(TUNNEL_GATEWAY_SOURCE);
  const run = await runStarter({ parameter: parts, installed: 'old' });
  expect(run.exitCode).toBe(0);
  expect(run.gateway).toBe(packGatewaySource(TUNNEL_GATEWAY_SOURCE));
  expect(run.calls).toEqual([
    // Every part, then the one after the last, which does not exist.
    ...Array.from({ length: parts.length + 1 }, (_, index) => readPart(index + 1)),
    `python ${run.gatewayPath} 10.230.9.138 ${keyParameterName} eu-west-1`
  ]);
});

test('a gateway that grew past two parameters installs from all of them', async () => {
  const parts = splitGatewayForParameters(largerGateway);
  const run = await runStarter({ parameter: parts, installed: 'old' });
  expect(run.exitCode).toBe(0);
  expect(run.gateway).toBe(packGatewaySource(largerGateway));
  expect(run.calls.filter((call) => call.startsWith('aws'))).toHaveLength(parts.length + 1);
});

test('a part SSM does not answer keeps the gateway installed before, never a cut-off one', async () => {
  const run = await runStarter({
    parameter: splitGatewayForParameters(largerGateway),
    installed: 'installed gateway',
    failPart: 2
  });
  expect({ exitCode: run.exitCode, gateway: run.gateway }).toEqual({ exitCode: 0, gateway: 'installed gateway' });
});

test('without the parameter it runs the gateway installed before, and without one it fails so systemd retries', async () => {
  const kept = await runStarter({ installed: 'installed gateway' });
  expect({ exitCode: kept.exitCode, gateway: kept.gateway, ran: kept.calls.at(-1) }).toEqual({
    exitCode: 0,
    gateway: 'installed gateway',
    ran: `python ${kept.gatewayPath} 10.230.9.138 ${keyParameterName} eu-west-1`
  });
  await server?.stop(true);
  rmSync(directory!, { recursive: true, force: true });
  const corrupt = await runStarter({ parameter: ['not base64 gzip', 'either'] });
  expect({ exitCode: corrupt.exitCode, gateway: corrupt.gateway }).toEqual({ exitCode: 1, gateway: undefined });
});

test('the install script writes the starter and an unprivileged service, enables it and restarts it', () => {
  const script = getGatewayInstallScript({ sourceParameterName, keyParameterName });
  expect(script).toContain(GATEWAY_STARTER_SCRIPT);
  expect(script).toContain(`ExecStart=/usr/local/bin/stacktape-gateway ${sourceParameterName} ${keyParameterName}\n`);
  expect(script).toContain('DynamicUser=yes\n');
  expect(script).toContain('systemctl enable stacktape-gateway\n');
  expect(script.trim().split('\n').slice(-2)[0]).toBe('systemctl restart stacktape-gateway');
});
