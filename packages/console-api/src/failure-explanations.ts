/**
 * Plain-language explanations of the deploy failures developers meet most: raw AWS, CloudFormation, container and Git
 * text, matched where it appears in a failure message. Every surface that shows a failure (the CLI's hints, the init
 * wizard, the Console's deployment pages) asks this module, so each explanation is written once. The original text is
 * always kept next to the explanation; a message no rule recognizes is shown unchanged.
 *
 * Rules match text that has already been through `scrubSensitiveText`, which masks IP addresses other than loopback, so
 * a rule never depends on a masked value.
 */

export type FailureExplanation = {
  /** Stable rule id, for tests and analytics. */
  id: string;
  /** What went wrong, in the developer's terms. */
  cause: string;
  /** What to do next. Inline code is written in backticks. */
  action: string;
  /** Where to read more or fix it: a documentation page, an AWS console page, or a Console path starting with `/`. */
  link?: { label: string; url: string };
};

export type FailureRule = {
  id: string;
  match: RegExp;
  /** Shown only when no other rule matched, for a wrapper that says little on its own. */
  fallback?: boolean;
  explain: (match: RegExpExecArray, text: string) => Omit<FailureExplanation, 'id'>;
};

const DOCS = 'https://docs.stacktape.com';
const SERVICE_QUOTAS = { label: 'AWS Service Quotas', url: 'https://console.aws.amazon.com/servicequotas/home' };

const SERVICE_BY_PORT: Record<string, string> = {
  '5432': 'PostgreSQL',
  '3306': 'MySQL',
  '6379': 'Redis',
  '27017': 'MongoDB',
  '9200': 'OpenSearch',
  '5672': 'RabbitMQ',
  '11211': 'Memcached'
};

/** The failure item a match belongs to: an earlier item can name a different resource. */
const failureItemBefore = (text: string, index: number) => {
  const before = text.slice(0, index);
  const itemStart = Math.max(0, ...[...before.matchAll(/(?:^|\n)\s*\d+\.\s|Resource \S+/g)].map((item) => item.index));
  return before.slice(itemStart);
};

/**
 * The resource a CloudFormation failure line names, as the developer wrote it: the CLI prints `1. ApiLambda (in api)`
 * or `Resource ApiLambda (part of api): reason`. Without the Stacktape name there is only a logical ID, which does not
 * match the config, so nothing is returned.
 */
const configResourceBefore = (text: string, index: number) =>
  /\((?:in|part of) ([A-Za-z0-9_.-]+)\)/.exec(failureItemBefore(text, index))?.[1];

/** The logical ID of the same failure item. It does not match the config, so it is never presented as the config name. */
const logicalIdBefore = (text: string, index: number) =>
  /^\s*(?:\d+\.\s+|Resource )([A-Za-z][A-Za-z0-9]*)/.exec(failureItemBefore(text, index))?.[1];

const connectAction = (port: string) =>
  SERVICE_BY_PORT[port]
    ? "Add a resource for it in your config and list it in this service's `connectTo`. Then read its address from the environment variable Stacktape sets, such as `STP_MY_DATABASE_CONNECTION_STRING` for `myDatabase`. If you already run it elsewhere, pass its address using a secret or environment variable."
    : 'Add the service as a resource in your config and list it in `connectTo`. Then read its address from the environment variables Stacktape sets instead of `localhost`.';

const CONNECTING_RESOURCES = {
  label: 'Connecting resources',
  url: `${DOCS}/configuration/connecting-resources#environment-variable-naming`
};

export const FAILURE_RULES: FailureRule[] = [
  {
    id: 'lambda-package-too-large',
    match: /Unzipped size must be smaller than \d+ bytes|combined with layers exceeds the maximum allowed size/i,
    explain: (match, text) => {
      const name = configResourceBefore(text, match.index);
      const logicalId = logicalIdBefore(text, match.index);
      return {
        cause: `${name ? `Function \`${name}\`` : logicalId ? `A function (\`${logicalId}\` in the log)` : 'A function'} is over AWS Lambda's 250 MB unzipped limit for code and layers.`,
        action:
          "Use `excludeFiles` and `excludeDependencies` to leave out what the function doesn't need at runtime. If it's still too large, run it as a web service or another container resource, since container images can be much larger.",
        link: {
          label: 'Lambda package size',
          url: `${DOCS}/packaging/function/js-bundle#what-is-the-maximum-lambda-deployment-package-size`
        }
      };
    }
  },
  {
    id: 'connection-refused-localhost',
    match:
      /ECONNREFUSED ((?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|::1|0\.0\.0\.0):(\d+)|"(localhost)" \(127\.0\.0\.1\), port (\d+) failed: Connection refused/,
    explain: (match) => {
      const host = match[1] ?? match[3]!;
      const port = match[2] ?? match[4]!;
      const service = SERVICE_BY_PORT[port];
      return {
        cause: `The app tried to connect to ${service ?? 'a service'} at ${host}:${port}. On AWS, localhost is the app's own container, so nothing is listening there.`,
        action: connectAction(port),
        link: CONNECTING_RESOURCES
      };
    }
  },
  {
    id: 'host-not-found',
    match: /getaddrinfo ENOTFOUND ([A-Za-z0-9_.-]+)/,
    explain: (match) => ({
      cause: `The app tried to look up the host \`${match[1]}\`, which doesn't exist on AWS. This is usually a local host name, such as a Docker Compose service.`,
      action:
        "List the target resource in this service's `connectTo`. Then read its address from the environment variable Stacktape sets instead of hardcoding a host name.",
      link: CONNECTING_RESOURCES
    })
  },
  {
    id: 'connection-refused',
    match: /ECONNREFUSED (?!localhost|127\.|::ffff:127\.|::1:|0\.0\.0\.0)(\S+):(\d+)\b/,
    explain: (match) => ({
      cause: `The app couldn't connect to ${SERVICE_BY_PORT[match[2]!] ?? 'a service'} on port ${match[2]}. Nothing accepted the connection.`,
      action:
        "Check that the app is using the right address and that the target service is running. If it's a Stacktape resource, list it in `connectTo` to open network access.",
      link: CONNECTING_RESOURCES
    })
  },
  {
    id: 'container-out-of-memory',
    match: /OutOfMemoryError: Container killed due to memory usage/,
    explain: () => ({
      cause: 'The container used more memory than its limit, so AWS stopped it.',
      action: 'Increase `resources.memory` for this service, or check what uses that memory at startup.',
      link: { label: 'Compute resources', url: `${DOCS}/resources/compute/web-service#compute-resources` }
    })
  },
  {
    id: 'health-check-failed',
    match: /failed ELB health checks/i,
    explain: () => ({
      cause:
        "The app started, but didn't answer the load balancer's health check. AWS kept replacing the container until the deploy gave up.",
      action:
        'Have the app listen on the `PORT` environment variable (3000 by default), or set `port` to the port it uses. Return status 200 on `/` (or `healthcheckPath`).',
      link: { label: 'Port configuration', url: `${DOCS}/resources/compute/web-service#port` }
    })
  },
  {
    id: 'container-health-check-failed',
    match: /failed container health checks/i,
    explain: () => ({
      cause:
        "The container's health check command kept failing. AWS kept replacing the container until the deploy gave up.",
      action:
        'Check your `internalHealthCheck` command and make sure it exits with 0 once the app is ready. If the app needs more time to start, increase `startPeriodSeconds`.',
      link: { label: 'Health checks', url: `${DOCS}/resources/compute/web-service#health-checks` }
    })
  },
  {
    id: 'exec-format-error',
    match: /exec format error/i,
    explain: () => ({
      cause:
        "The container couldn't start the program because it can't run that file format. This usually means the image was built for the wrong CPU architecture (ARM vs. x86), or a startup script is missing a `#!` line.",
      action:
        "Rebuild the image for your service's architecture (`x86_64` by default, or `arm64` if set), or change `resources.architecture` to match the image. If the entry point is a script, add a first line like `#!/bin/sh`.",
      link: { label: 'Compute resources', url: `${DOCS}/resources/compute/web-service#compute-resources` }
    })
  },
  {
    id: 'module-not-found',
    match: /Cannot find (?:module|package) '([^']+)'|ModuleNotFoundError: No module named '([^']+)'/,
    explain: (match) => {
      const python = match[2];
      const name = match[1] ?? python!;
      if (!python && /^[./]/.test(name)) {
        return {
          cause: `The start command points to \`${name}\`, which isn't in the deployed package.`,
          action:
            'Check the entry file or start command in your config. Make sure the build step that creates this file runs before packaging.'
        };
      }
      return {
        cause: `The app couldn't load \`${name}\` at startup because it isn't in the deployed package.`,
        action: python
          ? `Add \`${name}\` to \`requirements.txt\` or \`pyproject.toml\`.`
          : `List \`${name}\` under \`dependencies\` instead of \`devDependencies\` in \`package.json\`, and check that \`excludeDependencies\` doesn't leave it out.`
      };
    }
  },
  {
    id: 'aws-credentials-expired',
    match:
      /security token included in the request is (?:expired|invalid)|ExpiredToken|The provided token has expired|InvalidClientTokenId|Token has expired and refresh failed/i,
    explain: () => ({
      cause: "The AWS credentials for this deploy expired or aren't valid.",
      action: 'Sign in to AWS again (for example, with `aws sso login`) or update your access keys, then deploy again.'
    })
  },
  {
    id: 'aws-access-denied',
    // Not the session of a stack's read-only debug role (`…/debug-agent-<time>`), which commands such as `aws call` read
    // through: it is denied by design, and nobody deploys with it.
    match:
      /(?:arn:aws[\w-]*:(?:iam|sts)::\d*:(?!\S+\/debug-agent-\d+ )\S+?) is not authorized to perform: ([\w-]+:[\w*]+)/,
    explain: (match, text) => {
      const action = match[1]!;
      const identity = /arn:aws[\w-]*:(?:iam|sts)::\d*:(\S+?) is not authorized/.exec(text)?.[1];
      const blockedByOrganization =
        /service control policy|explicit deny in a (?:service control|resource control) policy/i.test(text);
      return {
        cause: `The AWS identity for this deploy${identity ? ` (\`${identity}\`)` : ''} doesn't have permission to run \`${action}\`.`,
        action: blockedByOrganization
          ? 'An AWS organization policy blocks this action. Ask your AWS organization administrator to allow it.'
          : `Deploy with credentials that have administrator access to this AWS account, or ask your AWS administrator to allow \`${action}\`.`
      };
    }
  },
  {
    id: 'lambda-reserved-concurrency',
    match: /UnreservedConcurrentExecution below its minimum value/,
    explain: () => ({
      cause:
        "A function requests reserved concurrency, but this AWS account doesn't have enough available. New AWS accounts often start with a limit of 10.",
      action:
        'Remove `reservedConcurrency` from the function, or request a higher Lambda concurrent executions quota in AWS.',
      link: SERVICE_QUOTAS
    })
  },
  {
    id: 'aws-quota',
    match:
      /The maximum number of ([^.]+?) has been reached|You have requested more vCPU capacity than your current vCPU limit|LimitExceeded/,
    explain: (match) => ({
      cause: `This AWS account hit its limit (quota) for ${match[1] ?? 'this resource type'}.`,
      action:
        'Delete unused resources, or request a higher limit in AWS Service Quotas. Most requests are approved within a day.',
      link: SERVICE_QUOTAS
    })
  },
  {
    id: 'resource-already-exists',
    match:
      /with identifier '([^']+)' already exists|(\S+) already exists in stack|BucketAlreadyExists|requested bucket name is not available/,
    explain: (match) => {
      const name = match[1] ?? match[2];
      if (match[2]) {
        return {
          cause: `\`${name}\` already belongs to another CloudFormation stack in this account and region.`,
          action: 'Delete that stack or rename the resource in your config, then deploy again.'
        };
      }
      if (!name) {
        return {
          cause: 'This S3 bucket name is already taken. S3 bucket names are shared across all AWS accounts worldwide.',
          action: 'Pick a different bucket name, or remove the fixed name so Stacktape generates one.'
        };
      }
      return {
        cause: `A resource named \`${name}\` already exists in AWS. It's often left over from a deleted stack that kept its data.`,
        action:
          "If you don't need it, delete it in the AWS console and deploy again. Otherwise, rename the resource in your config."
      };
    }
  },
  {
    id: 'lambda-runtime-deprecated',
    match: /The runtime parameter of (\S+) is no longer supported/,
    explain: (match) => ({
      cause: `AWS no longer supports the \`${match[1]}\` runtime for new or updated functions.`,
      action: "Set the function's `runtime` to a supported version, such as `nodejs22.x` or `python3.13`.",
      link: { label: 'Lambda functions', url: `${DOCS}/resources/compute/lambda-function` }
    })
  },
  {
    id: 'docker-hub-rate-limit',
    match: /toomanyrequests: You have reached your pull rate limit/,
    explain: () => ({
      cause: 'Docker Hub blocked an image download because it limits downloads without a sign-in.',
      action:
        'Wait a few hours, or run `docker login` on the machine building the image. You can also pull the same base images from Amazon ECR Public (`public.ecr.aws/docker/library/<image>`) without this limit.'
    })
  },
  {
    id: 'git-commit-missing',
    match: /reference is not a tree|fatal: invalid reference|not our ref|unable to read tree/,
    explain: () => ({
      cause:
        'The commit this deploy was for is no longer in the repository, for example because the branch was force-pushed or deleted.',
      action: "Push again; the next push deploys the branch's current commit."
    })
  },
  {
    id: 'git-repository-access',
    match:
      /could not access the repository|Repository not found|could not read Username for|fatal: Authentication failed for|fatal: unable to access '[^']+': The requested URL returned error: 40[134]|Write access to repository not granted/,
    explain: () => ({
      cause: 'Stacktape could not read the repository from your Git provider, so the deploy did not start.',
      action:
        'In Git connections, check that the connection is active and can read this repository. On GitHub, the Stacktape GitHub App must be given access to it.',
      link: { label: 'Git connections', url: '/git-integrations' }
    })
  }
];

/**
 * The explanations for a failure message, most specific first, one per rule. Empty when no rule matches, in which case
 * the caller shows the original text alone. `rules` lets a caller add explanations for failures only it produces.
 */
export const explainFailure = (text: string, rules: readonly FailureRule[] = FAILURE_RULES): FailureExplanation[] => {
  if (!text) return [];
  const found: FailureExplanation[] = [];
  const fallbacks: FailureExplanation[] = [];
  for (const rule of rules) {
    const match = rule.match.exec(text);
    if (!match) continue;
    (rule.fallback ? fallbacks : found).push({ id: rule.id, ...rule.explain(match, text) });
  }
  return found.length ? found : fallbacks;
};

/** An explanation as one line of plain text, for a terminal or a log: cause, next step and link. */
export const failureExplanationText = (
  { cause, action, link }: FailureExplanation,
  consoleUrl = 'https://console.stacktape.com'
): string =>
  `${cause} ${action}${link ? ` ${link.label}: ${link.url.startsWith('/') ? `${consoleUrl}${link.url}` : link.url}` : ''}`;
