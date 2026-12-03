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
 * gateway is split into as many standard parameters as it needs, `<name>/1`, `<name>/2` and on. The starter on the box
 * reads them in order until the next one does not exist, so the count can change with the gateway.
 */
export const GATEWAY_PARAMETER_PART_BYTES = 4096;

/** The names of the parameters that hold a gateway of `parts` parts, in order. */
export const getGatewayParameterPartNames = (sourceParameterName: string, parts: number) =>
  Array.from({ length: parts }, (_, index) => `${sourceParameterName}/${index + 1}`);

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
  return Array.from({ length: Math.ceil(encoded.length / GATEWAY_PARAMETER_PART_BYTES) }, (_, index) =>
    encoded.slice(index * GATEWAY_PARAMETER_PART_BYTES, (index + 1) * GATEWAY_PARAMETER_PART_BYTES)
  );
};

/**
 * Installs the gateway of the parameters `<parameter>/1`, `<parameter>/2` and on, read until SSM says the next one does
 * not exist, then runs it on the box's private IP with the key parameter's name. Without credentials, or when SSM does
 * not answer or a part is missing, it runs the gateway installed before, and fails when there is none, so systemd
 * starts it again. A box whose starter predates a change of the count runs its old gateway until the CLI's update
 * (`getGatewayInstallScript`) writes this starter. `STACKTAPE_IMDS_URL`, `STACKTAPE_GATEWAY_PATH` and
 * `STACKTAPE_PYTHON` exist for tests.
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
errors=$(mktemp)
encoded=""
index=1
while value=$(aws ssm get-parameter --region "$region" --name "$parameter/$index" --query Parameter.Value \\
  --output text --cli-connect-timeout 5 --cli-read-timeout 10 2>"$errors"); do
  encoded="$encoded$value"
  index=$((index + 1))
done
complete=no
[ "$index" -gt 1 ] && grep -q ParameterNotFound "$errors" && complete=yes
rm -f "$errors"
if [ "$complete" = yes ] && printf %s "$encoded" | tr -d '\\n' | base64 -d | gunzip > "$fetched" && [ -s "$fetched" ]; then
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
