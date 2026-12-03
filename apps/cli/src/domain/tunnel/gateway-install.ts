import { gzipSync } from 'node:zlib';

/**
 * How the tunnel gateway reaches the dev box, the way the relay does: its source is in SSM parameters of the gateway
 * stack, and a starter installs it from there whenever the gateway service starts. The box's user data never changes,
 * so the service itself is installed by SSM Run Command the first time a `--websockets` tunnel needs it, and again
 * when the running gateway reports an older version than the CLI's. systemd starts it at every boot from then on.
 *
 * The service runs as a dynamic, unprivileged user, with the file system read-only except its state directory.
 */

/**
 * A standard SSM parameter holds at most 4 KB and costs nothing; an advanced one holds 8 KB and costs $0.05 a month. The
 * gateway is split into two standard parameters, `<name>/1` and `<name>/2`.
 */
export const GATEWAY_PARAMETER_PART_BYTES = 4096;
export const GATEWAY_PARAMETER_PARTS = 2;
export const GATEWAY_PARAMETER_LIMIT_BYTES = GATEWAY_PARAMETER_PART_BYTES * GATEWAY_PARAMETER_PARTS;

/** The names of the parameters that hold the gateway, in order. */
export const getGatewayParameterPartNames = (sourceParameterName: string) =>
  Array.from({ length: GATEWAY_PARAMETER_PARTS }, (_, index) => `${sourceParameterName}/${index + 1}`);

/**
 * The gateway as the box runs it: comment lines and one-line docstrings removed, and each level of indentation one
 * space instead of four, so that it fits into one parameter. Lines inside brackets keep a consistent indentation too.
 */
export const packGatewaySource = (source: string) =>
  source
    .split('\n')
    .filter((line, index) => {
      const trimmed = line.trim();
      if (index === 0) return true;
      return !trimmed.startsWith('#') && !/^"{3}.*"{3}$/.test(trimmed) && trimmed !== '';
    })
    .map((line) => {
      const indentation = line.length - line.trimStart().length;
      return ' '.repeat(Math.floor(indentation / 4) + (indentation % 4)) + line.trimStart();
    })
    .join('\n');

/** The gateway as its parameters hold it: packed, gzip, then base64, with a fixed gzip OS byte. */
export const encodeGatewayForParameter = (source: string) => {
  const compressed = gzipSync(packGatewaySource(source), { level: 9 });
  compressed[9] = 255;
  return compressed.toString('base64');
};

/** `encodeGatewayForParameter`, cut into the values of the parameters `getGatewayParameterPartNames` names. */
export const splitGatewayForParameters = (source: string) => {
  const encoded = encodeGatewayForParameter(source);
  if (encoded.length > GATEWAY_PARAMETER_LIMIT_BYTES)
    throw new Error(
      `The packed tunnel gateway takes ${encoded.length} bytes; its parameters hold ${GATEWAY_PARAMETER_LIMIT_BYTES}.`
    );
  return Array.from({ length: GATEWAY_PARAMETER_PARTS }, (_, index) =>
    encoded.slice(index * GATEWAY_PARAMETER_PART_BYTES, (index + 1) * GATEWAY_PARAMETER_PART_BYTES)
  );
};

/**
 * Installs the gateway of the parameters `<parameter>/1` and `<parameter>/2`, then runs it on the box's private IP with
 * the key parameter's name. Without credentials or an answer from SSM it runs the gateway installed before, and fails
 * when there is none, so systemd starts it again. `STACKTAPE_IMDS_URL`, `STACKTAPE_GATEWAY_PATH` and `STACKTAPE_PYTHON` exist for tests.
 */
export const GATEWAY_STARTER_SCRIPT = `#!/bin/bash
set -uo pipefail
parameter=$1
key_parameter=$2
imds=\${STACKTAPE_IMDS_URL:-http://169.254.169.254}
gateway=\${STACKTAPE_GATEWAY_PATH:-\${STATE_DIRECTORY:-/var/lib/stacktape-gateway}/gateway.py}
token=$(curl -sf --max-time 2 -X PUT "$imds/latest/api/token" -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
meta() { curl -sf --max-time 2 -H "X-aws-ec2-metadata-token: $token" "$imds/latest/meta-data/$1"; }
region=$(meta placement/region)
private_ip=$(meta local-ipv4)
export AWS_REGION=$region AWS_DEFAULT_REGION=$region
mkdir -p "$(dirname "$gateway")"
fetched=$(mktemp "$gateway.XXXXXX")
part() {
  aws ssm get-parameter --region "$region" --name "$parameter/$1" --query Parameter.Value --output text \\
    --cli-connect-timeout 5 --cli-read-timeout 10
}
if { part 1 && part 2; } | tr -d '\\n' | base64 -d | gunzip > "$fetched" && [ -s "$fetched" ]; then
  chmod 644 "$fetched"
  mv -f "$fetched" "$gateway"
else
  rm -f "$fetched"
  echo "stacktape-gateway: could not read $parameter, starting the gateway installed before"
fi
if [ ! -s "$gateway" ]; then
  echo "stacktape-gateway: no gateway is installed yet"
  exit 1
fi
exec \${STACKTAPE_PYTHON:-/usr/bin/python3} "$gateway" "$private_ip" "$key_parameter"`;

const STARTER_PATH = '/usr/local/bin/stacktape-gateway';

/** The gateway service. */
export const getGatewayServiceUnit = ({
  sourceParameterName,
  keyParameterName
}: {
  sourceParameterName: string;
  keyParameterName: string;
}) => `[Unit]
Description=Stacktape tunnel gateway
After=network-online.target stacktape-relay.service
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
ExecStart=${STARTER_PATH} ${sourceParameterName} ${keyParameterName}
Restart=always
RestartSec=2
DynamicUser=yes
StateDirectory=stacktape-gateway
Environment=HOME=/var/lib/stacktape-gateway
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target`;

/**
 * Installs or updates the gateway service on a running box and restarts it, which installs the gateway of the
 * parameter. Run through SSM Run Command. Sessions connected to the gateway reconnect within seconds.
 */
export const getGatewayInstallScript = (parameters: { sourceParameterName: string; keyParameterName: string }) =>
  `#!/bin/bash
set -euo pipefail
cat > ${STARTER_PATH} <<'STARTER'
${GATEWAY_STARTER_SCRIPT}
STARTER
chmod 755 ${STARTER_PATH}
cat > /etc/systemd/system/stacktape-gateway.service <<'UNIT'
${getGatewayServiceUnit(parameters)}
UNIT
systemctl daemon-reload
systemctl enable stacktape-gateway
systemctl restart stacktape-gateway
echo "stacktape-devbox: gateway restarted"`;
