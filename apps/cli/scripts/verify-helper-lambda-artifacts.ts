import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { loadHelperLambdaDetailsFromDir } from '../src/utils/helper-lambdas';
import { CLI_BUILD_DIST_FOLDER_PATH, HELPER_LAMBDAS_FOLDER_NAME } from 'src/config/project-paths';

const requiredHelperLambdas = [
  'batchJobTriggerLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'stacktapeServiceLambda',
  'uptimeProber',
  'stp_stageCheck',
  'stp_example',
  'stp_stagePower',
  'stp_stageWaker',
  'stp_spendStop'
] as const;

/**
 * The service Lambda loads the code and the AWS clients of an event when that event arrives. One static import of a
 * client brings back a cold start of over a second for every custom resource, so starting it must load none.
 */
const assertStartsWithoutAwsClients = (bundle: string) => {
  const start = `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (request) {
      if (request.startsWith('@aws-sdk/client-')) throw new Error('Loaded ' + request + ' at start');
      return load.apply(this, arguments);
    };
    const bundle = new Module(process.cwd() + '/index.js');
    bundle.paths = Module._nodeModulePaths(process.cwd());
    bundle._compile(require('node:fs').readFileSync(0, 'utf8'), bundle.id);
    if (typeof bundle.exports.default !== 'function') throw new Error('No handler');`;
  const { status, stderr } = spawnSync('node', ['-e', start], { input: bundle, encoding: 'utf8' });
  assert.equal(status, 0, `stacktapeServiceLambda must start without AWS clients:\n${stderr}`);
};

export const verifyHelperLambdaArtifacts = async ({
  helperLambdasDir = join(CLI_BUILD_DIST_FOLDER_PATH, HELPER_LAMBDAS_FOLDER_NAME)
}: {
  helperLambdasDir?: string;
} = {}) => {
  const supervisor = await readFile(join(helperLambdasDir, 'stacktape-supervisor'));
  assert.equal(supervisor.subarray(0, 4).toString('hex'), '7f454c46', 'supervisor must be the Linux runtime binary');
  const sbom: unknown = JSON.parse(await readFile(join(helperLambdasDir, 'stacktape-supervisor.spdx.json'), 'utf8'));
  const hash = createHash('sha256').update(supervisor).digest('hex');
  assert.ok(
    JSON.stringify(sbom).includes(`"checksumValue":"${hash}"`),
    'supervisor SBOM must describe the shipped binary'
  );
  const details = await loadHelperLambdaDetailsFromDir({ helperLambdasDir });
  assert.deepEqual(Object.keys(details).sort(), [...requiredHelperLambdas].sort());
  const archiveNames = (await readdir(helperLambdasDir)).filter((fileName) => fileName.endsWith('.zip'));
  assert.equal(
    archiveNames.length,
    requiredHelperLambdas.length,
    'helper-Lambda output must not retain stale archives'
  );

  for (const name of requiredHelperLambdas) {
    const artifact = details[name];
    assert.match(artifact.digest, /^[a-f0-9]{40}$/, `${name} must use a content-addressed SHA-1 digest`);
    assert.equal(artifact.handler, 'index.default');
    assert.ok((await stat(artifact.artifactPath)).size > 0, `${name} artifact must not be empty`);

    const archive = new AdmZip(artifact.artifactPath);
    const zipEntries = new Set(archive.getEntries().map(({ entryName }) => entryName));
    assert.ok(zipEntries.has('index.js'), `${name} artifact must contain its runtime entrypoint`);
    assert.ok(zipEntries.has('index.js.map'), `${name} artifact must contain its source map`);
    if (name === 'stacktapeServiceLambda') assertStartsWithoutAwsClients(archive.readAsText('index.js'));
  }

  return requiredHelperLambdas.length;
};

const main = async () => {
  const count = await verifyHelperLambdaArtifacts();
  console.info(`Verified ${count} packaged helper Lambda artifacts.`);
};

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
