import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

let server: ReturnType<typeof Bun.serve> | undefined;
let directory: string | undefined;

afterEach(() => {
  server?.stop(true);
  if (directory) rmSync(directory, { recursive: true, force: true });
  server = undefined;
  directory = undefined;
});

test('the packed gateway fits into two standard parameters', () => {
  const parts = splitGatewayForParameters(TUNNEL_GATEWAY_SOURCE);
  expect(parts).toHaveLength(2);
  for (const part of parts) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(GATEWAY_PARAMETER_PART_BYTES);
  expect(parts.join('')).toBe(encodeGatewayForParameter(TUNNEL_GATEWAY_SOURCE));
});

/**
 * Runs the gateway starter as systemd does, by real bash, base64 and gunzip, against a scripted instance metadata
 * server. A fake `aws` answers the parameter's value or fails; a fake Python records what it was asked to run.
 */
const runStarter = async ({ parameter, installed }: { parameter?: string[]; installed?: string }) => {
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
    `#!/bin/bash\necho "aws $*" >> ${JSON.stringify(calls)}\nname=$6\nvalue=${JSON.stringify(directory)}/value-\${name##*/}\n[ -f "$value" ] || { echo 'Unable to locate credentials' >&2; exit 253; }\ncat "$value"\n`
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

test("the gateway service installs the parameter's gateway, then runs it on the private IP with the key's name", async () => {
  const run = await runStarter({ parameter: splitGatewayForParameters(TUNNEL_GATEWAY_SOURCE), installed: 'old' });
  expect(run.exitCode).toBe(0);
  expect(run.gateway).toBe(packGatewaySource(TUNNEL_GATEWAY_SOURCE));
  expect(run.calls).toEqual([
    ...[1, 2].map(
      (part) =>
        `aws ssm get-parameter --region eu-west-1 --name ${sourceParameterName}/${part} --query Parameter.Value --output text --cli-connect-timeout 5 --cli-read-timeout 10`
    ),
    `python ${run.gatewayPath} 10.230.9.138 ${keyParameterName} eu-west-1`
  ]);
});

test('without the parameter it runs the gateway installed before, and without one it fails so systemd retries', async () => {
  const kept = await runStarter({ installed: 'installed gateway' });
  expect({ exitCode: kept.exitCode, gateway: kept.gateway, ran: kept.calls.at(-1) }).toEqual({
    exitCode: 0,
    gateway: 'installed gateway',
    ran: `python ${kept.gatewayPath} 10.230.9.138 ${keyParameterName} eu-west-1`
  });
  server?.stop(true);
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
