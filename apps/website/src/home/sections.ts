import { findGroup } from './benchmarks';

type SectionPack = {
  id: 'designs' | 'packages' | 'deploys' | 'monitors' | 'secures' | 'incidents' | 'costs' | 'expert-help';
  name: string;
  title: string;
  /** Backticks mark inline code in the section copy. */
  text: string;
  phoneText: string;
  gets: readonly string[];
};

const { group: packageRun } = findGroup('packaging', 'empty-cache', 'lambda-25');
const stacktapePackage = packageRun.values.find(({ tool }) => tool === 'stacktape');
if (!stacktapePackage || stacktapePackage.median.toFixed(1) !== '3.8') {
  throw new Error('The Packages copy expects 3.8 s for 25 Lambda functions with an empty build cache');
}

const { group: deployRun } = findGroup('lambda-deploy', 'handler', 'lambda-25');
const stacktapeDeploy = deployRun.values.find(({ tool }) => tool === 'stacktape');
if (!stacktapeDeploy || stacktapeDeploy.median.toFixed(1) !== '14.5') {
  throw new Error('The Deploys copy expects 14.5 s for 25 changed Lambda handlers');
}

/** The default Node.js service image, in whole megabytes, for Stacktape and the larger SST and AWS CDK images. */
const nodeImage = (() => {
  const { group } = findGroup('image-size', 'default-image', 'container-node');
  const megabytes = (tool: string) => {
    const value = group.values.find((candidate) => candidate.tool === tool);
    if (!value) throw new Error(`No image size for ${tool}`);
    return Math.round(value.median);
  };
  const others = [megabytes('sst'), megabytes('cdk')];
  const stacktape = megabytes('stacktape');
  if (stacktape !== 63 || others[0] !== 87 || others[1] !== 87) {
    throw new Error('The Packages copy expects 63 MB for Stacktape and 87 MB for SST and AWS CDK');
  }
  return { stacktape, others: others[0] };
})();

// The 55-line config and 33 AWS resources are from the checked-in example:
// apps/cli/tests/data-safety/baselines/serverless-api/v4/stacktape.yml
// apps/cli/tests/data-safety/baselines/serverless-api/v4.template.json (1,930 lines).
export const SECTION_PACKS: SectionPack[] = [
  {
    id: 'designs',
    name: 'Designs',
    title: 'Designs the stack your app needs',
    text: '`npx stacktape init` reads your code and proposes the services, databases and queues it needs. You see the estimated monthly cost of each and can change anything.',
    phoneText: '`npx stacktape init` proposes your stack and shows its estimated monthly cost.',
    gets: [
      'Saves one TypeScript or YAML file. Our 55-line API example creates 33 AWS resources.',
      'The production setup runs two copies of the app and a standby database.',
      'Reads Docker Compose, Procfiles and Render, Heroku or Fly.io manifests.'
    ]
  },
  {
    id: 'packages',
    name: 'Packages',
    title: 'Packages it',
    text: `Stacktape builds your app from source with no Dockerfile. Builds run in parallel and skip what hasn't changed. 25 Lambda functions package in ${stacktapePackage.median.toFixed(1)} s.`,
    phoneText: `Stacktape builds from source with no Dockerfile. 25 functions package in ${stacktapePackage.median.toFixed(1)} s.`,
    gets: [
      'Works with Node.js, Python, Go, Java, Ruby, PHP, .NET and Rust.',
      `The default Node.js image is ${nodeImage.stacktape} MB compressed. AWS CDK and SST produce ${nodeImage.others} MB.`,
      'Your own Dockerfile or an image you already have also works.'
    ]
  },
  {
    id: 'deploys',
    name: 'Deploys',
    title: 'Deploys it',
    text: `Connect GitHub, GitLab or Bitbucket and a push to your branch deploys it, with no pipeline file to write. From the terminal, 25 changed Lambda functions are live in ${stacktapeDeploy.median.toFixed(1)} s.`,
    phoneText: 'A push to your branch deploys it, with no pipeline file to write.',
    gets: [
      'Each pull request gets a preview that sleeps when idle and wakes on a visit.',
      'Your migration command runs before traffic shifts. If it fails, the old version stays live.',
      'Roll back to the last version with one command, in the Console or in Slack.'
    ]
  },
  {
    id: 'monitors',
    name: 'Monitors',
    title: 'Monitors it',
    text: 'The Console shows logs, metrics, errors, traces and uptime checks in one place. Errors are grouped from your logs, with no SDK to install.',
    phoneText: 'Logs, metrics, errors, traces and uptime checks in one Console.',
    gets: [
      'Traces show which call failed or took the longest.',
      'Uptime checks probe your URL from three AWS regions every minute.',
      'Alerts go to Slack, Microsoft Teams, Discord, email or a webhook.'
    ]
  },
  {
    id: 'secures',
    name: 'Secures',
    title: 'Secures it',
    text: 'The Console scans every deploy for public databases, missing backups and vulnerable packages. Guardrails block a deploy that breaks a rule you set.',
    phoneText: 'The Console scans every deploy. Guardrails block one that breaks your rules.',
    gets: [
      'Packages are rechecked for vulnerabilities every night.',
      'Connect a service to a database or queue and Stacktape sets up the permissions.',
      'Team access has roles, two-factor sign-in, an audit log and SSO on Flexible.'
    ]
  },
  {
    id: 'incidents',
    name: 'Incidents',
    title: 'Handles incidents',
    text: 'Stacktape groups related errors, alarms and failed uptime checks into one incident and records which release was live.',
    phoneText: 'Stacktape groups related failures into one incident tied to the live release.',
    gets: [
      'With your own AI key, an incident summary usually arrives within two minutes.',
      'Acknowledge, mute, resolve or roll back to the previous release from Slack.',
      'Ask Claude Code or Codex to open a fix PR on GitHub. You review and merge it.'
    ]
  },
  {
    id: 'costs',
    name: 'Costs',
    title: 'Tracks costs',
    text: 'The Console breaks down AWS spend by project, environment and resource, updated daily. Budgets alert in Slack or email when actual or forecast spend passes your limit.',
    phoneText: 'See AWS cost per resource and get budget alerts in Slack or email.',
    gets: [
      'Before a deploy, the CLI prints the estimated monthly cost and how the change moves it.',
      '`stacktape cost` reads 14 days of usage and lists savings with the config change.',
      'Staging and previews can sleep on a schedule or when idle, then wake on a visit.'
    ]
  },
  {
    id: 'expert-help',
    name: 'Help',
    title: 'Talk to us when you get stuck',
    text: 'On the Flexible plan, your team gets a shared Slack channel with the two founders who built Stacktape.',
    phoneText: 'Flexible includes a shared Slack channel with the two founders.',
    gets: ['Ask about networking, permissions, database choices or your AWS bill.']
  }
];

export const WIZARD_PRIVACY =
  'Claude Code or Codex reads your source, or Files only scans manifests on your machine. The cost estimate is calculated on your machine.';
