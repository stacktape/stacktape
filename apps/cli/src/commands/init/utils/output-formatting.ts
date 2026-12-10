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

export const formatResourceType = (type: string, resource?: any): string => {
  if (type === 'relational-database') {
    const engineType = resource?.properties?.engine?.type;
    if (engineType?.includes('postgres')) return 'Relational database (Postgres)';
    if (engineType?.includes('mysql')) return 'Relational database (MySQL)';
    return 'Relational database';
  }

  if (type === 'hosting-bucket') {
    const contentType = resource?.properties?.hostingContentType;
    if (contentType === 'single-page-app') return 'Hosting bucket (SPA)';
    if (contentType === 'gatsby-static-website') return 'Hosting bucket (Gatsby)';
    if (contentType === 'static-website') return 'Hosting bucket (Static)';
    return 'Hosting bucket';
  }

  const typeLabels: Record<string, string> = {
    'web-service': 'Web service',
    'worker-service': 'Worker service',
    function: 'Function',
    'nextjs-web': 'Next.js web',
    'astro-web': 'Astro web',
    'nuxt-web': 'Nuxt web',
    'sveltekit-web': 'SvelteKit web',
    'solidstart-web': 'SolidStart web',
    'tanstack-web': 'TanStack web',
    'remix-web': 'Remix web',
    redis: 'Redis',
    'dynamo-db-table': 'DynamoDB table',
    'mongo-db-atlas-cluster': 'MongoDB Atlas cluster',
    'open-search-domain': 'OpenSearch domain',
    bucket: 'S3 bucket',
    'sqs-queue': 'SQS queue',
    'sns-topic': 'SNS topic',
    bastion: 'Bastion',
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
