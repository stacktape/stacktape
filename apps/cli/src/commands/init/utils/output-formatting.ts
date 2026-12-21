import color from 'picocolors';
import stripAnsi from 'strip-ansi';
import type { PriceSummary } from '@stacktape/pricing/summary';
import { monthlyCostLabel, resourceCostLabels } from 'src/init/pricing';

/** The same labels as the init review screen: fixed AWS cost, `pay-per-use`, another company, or unavailable. */
export const getResourceCostLabel = (summary: PriceSummary | undefined, resourceName: string): string => {
  const label = summary ? resourceCostLabels(summary)[resourceName] : undefined;
  if (!label) return color.dim('-');
  return label.startsWith('$') ? color.yellow(`~${label}`) : color.dim(label);
};

export const getStackCostLabel = (summary: PriceSummary): string => `~${monthlyCostLabel(summary)}`;

/** The parts of a resource definition that name its kind more precisely. */
type DescribedResource = { type?: string; properties?: { engine?: { type?: string }; hostingContentType?: string } };

export const formatResourceType = (type: string, resource?: DescribedResource): string => {
  if (type === 'relational-database') {
    const engineType = resource?.properties?.engine?.type;
    if (engineType?.includes('postgres')) return 'Postgres database';
    if (engineType?.includes('mysql')) return 'MySQL database';
    return 'Relational database';
  }

  if (type === 'hosting-bucket') {
    const contentType = resource?.properties?.hostingContentType;
    if (contentType === 'single-page-app') return 'Single-page app';
    if (contentType === 'gatsby-static-website') return 'Gatsby site';
    if (contentType === 'static-website') return 'Static site';
    return 'Static site';
  }

  const typeLabels: Record<string, string> = {
    'web-service': 'Web service',
    'worker-service': 'Worker service',
    function: 'Lambda function',
    'nextjs-web': 'Next.js site',
    'astro-web': 'Astro site',
    'nuxt-web': 'Nuxt site',
    'sveltekit-web': 'SvelteKit site',
    'solidstart-web': 'SolidStart site',
    'tanstack-web': 'TanStack site',
    'remix-web': 'Remix site',
    redis: 'Redis',
    'dynamo-db-table': 'DynamoDB table',
    'mongo-db-atlas-cluster': 'MongoDB Atlas cluster',
    'open-search-domain': 'OpenSearch',
    bucket: 'S3 bucket',
    'sqs-queue': 'SQS queue',
    'sns-topic': 'SNS topic',
    bastion: 'Bastion host',
    'web-app-firewall': 'Web application firewall',
    'http-api-gateway': 'HTTP API Gateway'
  };

  return typeLabels[type] || type;
};

export const appendResourceRows = ({
  lines,
  heading,
  rows,
  hasCosts,
  makeBold
}: {
  lines: string[];
  heading: string;
  rows: { name: string; type: string; cost: string }[];
  hasCosts: boolean;
  makeBold: (value: string) => string;
}) => {
  if (!rows.length) return;
  lines.push(makeBold(heading));
  const nameWidth = Math.max(...rows.map((row) => stripAnsi(row.name).length));
  const typeWidth = Math.max(...rows.map((row) => stripAnsi(row.type).length));
  for (const row of rows) {
    const namePad = ' '.repeat(Math.max(0, nameWidth - stripAnsi(row.name).length));
    const typePad = ' '.repeat(Math.max(0, typeWidth - stripAnsi(row.type).length));
    const line = hasCosts
      ? `  ${makeBold(row.name)}${namePad}  ${row.type}${typePad}  ${row.cost}`
      : `  ${makeBold(row.name)}${namePad}  ${row.type}`;
    lines.push(line);
  }
};
