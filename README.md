<p align="center">
  <img src=".github/assets/cover.png" alt="Stacktape — deploy containers, serverless, and 30+ AWS resources to your own AWS account, managed from the console and CLI" width="900" />
</p>

## Stacktape - PaaS 2.0 that deploys to your own AWS account

<div align="center">

[![npm version](https://img.shields.io/npm/v/stacktape.svg)](https://www.npmjs.com/package/stacktape)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Documentation](https://img.shields.io/badge/docs-stacktape.com-blue)](https://docs.stacktape.com)
[![Slack](https://img.shields.io/badge/slack-join-4a154b.svg)](https://join.slack.com/t/stacktape-community/shared_invite/zt-16st4nmgl-B8adf0YnZWSMEbuz9Ih6vg)

[Website](https://stacktape.com) • [Documentation](https://docs.stacktape.com) •
[Slack](https://join.slack.com/t/stacktape-community/shared_invite/zt-16st4nmgl-B8adf0YnZWSMEbuz9Ih6vg) •
[Examples](https://docs.stacktape.com/starter-projects/)

</div>

---

## 🎉 Now Open Source!

Stacktape is now open source after being a closed-source product for several years. We're excited to share our
DevOps-free cloud development framework with the community!

## From scratch to production-grade AWS infra in a day. No DevOps knowledge required

- **Containers & Serverless**: Deploy both containers and Lambda functions
- **30+ AWS Resources**: SQL/NoSQL databases, load balancers, API gateways, Redis, MongoDB Atlas, and more
- **Risk-free**: extend, override or eject anytime
- **Infrastructure as Code**: TypeScript, YAML, or JSON. 97% shorter than writing it yourself.
- **Built-in CI/CD**: Supports both Push-to-deploy and Preview deployments.
- **Development Mode**: Run services locally while connected to cloud resources
- **Smart Builds**: Zero-config, optimized parallel builds with advanced caching
- **Security Built-in**: Secret management, a separate IAM role for each workload, and optional private networking
- **Cost Optimization**: Detailed cost breakdown across all stacks and accounts
- **Easy Debugging**: Connect to running containers, access logs and metrics instantly
- **Production-grade**: Sensible defaults for production, with settings for private networking, backups and deletion
  protection

## Quick Start

### Installation

Install Stacktape globally via npm:

```bash
npm install -g stacktape
```

Or use it directly with npx:

```bash
npx stacktape --version
```

In a Python project, run it with uv instead. You don't need Node.js:

```bash
uvx stacktape --version
```

### Create Your First Project

1. **Initialize a new project:**

```bash
stacktape init
```

2. **Configure your infrastructure** using TypeScript:

```typescript
import {
  defineConfig,
  DynamoDbTable,
  HttpApiGateway,
  HttpApiIntegration,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(({ stage }) => {
  const database = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'id', type: 'string' }
    }
  });

  const api = new HttpApiGateway({
    cors: { enabled: true },
    customDomains: [{ domainName: stage === 'production' ? 'acme.com' : `${stage}-acme.com` }]
  });

  const myFunction = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/index.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: api,
        method: 'GET',
        path: '/'
      })
    ],
    connectTo: [database],
    environment: {
      TABLE_NAME: database.name
    }
  });

  return {
    resources: { api, myFunction, database }
  };
});
```

3. **Deploy to AWS:**

```bash
stacktape deploy --stage dev --region us-east-1
```

That's it! Your app is now running on AWS. 🎉

## Configuration Options

Stacktape supports three configuration formats:

### TypeScript (Recommended)

```typescript
// stacktape.ts
import { defineConfig } from 'stacktape';

export default defineConfig(({ stage }) => ({
  resources: {
    // Your resources here
  }
}));
```

### YAML

```yaml
# stacktape.yml
resources:
  myFunction:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/index.ts
```

### JSON

```json
{
  "resources": {
    "myFunction": {
      "type": "function",
      "properties": {
        "packaging": {
          "type": "js-bundle",
          "properties": {
            "entryfilePath": "./src/index.ts"
          }
        }
      }
    }
  }
}
```

## Supported Resources

Stacktape supports 30+ AWS resource types out of the box:

**Compute:**

- Lambda Functions
- Web Services (ECS Fargate)
- Multi-Container Workloads
- Batch Jobs
- Worker Services
- Edge Lambda Functions

**Databases:**

- PostgreSQL, MySQL (RDS)
- DynamoDB Tables
- MongoDB Atlas Clusters
- Redis Clusters (ElastiCache & Upstash)

**Networking:**

- HTTP API Gateway
- Load Balancers
- Network Load Balancers

**Storage & CDN:**

- S3 Buckets
- Hosting Buckets (with CloudFront)

**Other:**

- User Auth Pools (Cognito)
- Event Bus (EventBridge)
- SQS Queues
- SNS Topics
- State Machines (Step Functions)
- Bastion Hosts (Jump Hosts)
- Web Application Firewall
- And more...

## Development Workflow

### Local Development

Run your services in development mode to iterate faster:

```bash
stacktape dev
```

This allows you to test changes without redeploying every time.

### Access Logs & Metrics

Read logs from the CLI, or in the [Stacktape Console](https://console.stacktape.com)

```bash
stacktape logs:tail --resource myFunction
```

### Run Scripts & Migrations

Define reusable scripts in your config:

```typescript
import { defineConfig, LocalScript } from 'stacktape';

export default defineConfig(() => ({
  scripts: {
    migrate: new LocalScript({
      executeCommand: 'npm run migrate',
      connectTo: [database],
      environment: { DATABASE_URL: database.connectionString }
    })
  }
}));
```

Run them with:

```bash
stacktape script:run --scriptName migrate
```

## Stacktape console

Stacktape offers a console that allows you to deploy and manage your stacks.

https://www.stacktape.com/videos/2-manage.mp4

## Advanced Features

### Private Networking

Increase security by keeping your database private (VPC-only):

```typescript
const mainDatabase = new RelationalDatabase({
  engine: new RdsEnginePostgres({
    primaryInstance: {
      instanceSize: stage === 'production' ? 'db.t4g.medium' : 'db.t4g.micro',
      multiAz: stage === 'production'
    },
    version: '18.1'
  }),
  credentials: {
    masterUserName: 'master-user',
    masterUserPassword: $Secret('my-secret-password')
  },
  accessibility: {
    accessibilityMode: 'vpc',
    forceDisablePublicIp: true
  }
});
```

Then, add a bastion resource, so you can perform management tasks.

```typescript
const bastion = new Bastion({});

const migrationScript = new LocalScriptWithBastionTunneling({
  executeCommand: 'prisma migrate',
  connectTo: [mainDatabase]
});
```

### Override & Extend

Need more control? Override any AWS resource:

```typescript
const myFunction = new LambdaFunction({
  // ... standard config
  overrides: {
    lambda: {
      description: 'Overridden description'
    }
  },
  transforms: {
    lambda: (props) => {
      return {
        ...props,
        MemorySize: (props.MemorySize ?? 128) * 2
      };
    }
  }
});
```

Or extend with raw CloudFormation or AWS CDK constructs.

```typescript
export default defineConfig(() => {
  const myFunction = new LambdaFunction({
    // lambda config
  });

  return {
    resources: { myFunction },
    cloudformationResources: {
      mySnsTopic: {
        Type: 'AWS::SNS::Topic',
        Properties: {
          TopicName: 'my-test-topic',
          DisplayName: 'My Test Topic'
        }
      }
    }
  };
});
```

## The CLI without an account, and the Console

Stacktape deploys to your own AWS account using AWS credentials alone, with no Stacktape account or sign-up required. An
optional Stacktape account adds the Stacktape Console for logs, metrics, costs, deploy history, and Git-push deploys,
and is free up to $200/month of managed AWS spend.

Deploying, updating, rolling back and deleting stacks, dev mode, logs and secrets use the standard AWS credential chain
and go directly to AWS. The CLI sends anonymous usage telemetry, which you can turn off. See
[Use the CLI without an account](https://docs.stacktape.com/without-an-account/overview).

The Console adds what a team shares: deploy history, costs, alerts, error tracking, Git deployments and access control.
It is free up to $200 a month of managed AWS spend. `stacktape connect` adds your existing stacks to it without a
redeploy. See the [available plans](https://stacktape.com/pricing).

## VS Code Extension

If you want to use YAML-based configuration, we recommend installing
[Stacktape editor extension](https://marketplace.visualstudio.com/items?itemName=stacktape.stacktape):

- Validation and error checking
- Intelligent autocompletion
- Inline documentation

## Contributing

We welcome contributions! Read the [contributing guide](CONTRIBUTING.md) before opening a pull request.

The public repository contains the CLI, documentation, init wizard, website, VS Code extension and reusable packages.
`apps/console` is an optional private Git submodule. Public contributions can install, test, build and produce release
artifacts without it.

Use Node 24.15 or newer within the Node 24 release line, pnpm 11.17.0 and Bun 1.5.0:

```sh
pnpm install --frozen-lockfile
pnpm check:public
```

[Public CI](.github/workflows/ci.yml) runs the public gate. Contributors with private Console access also run
`pnpm check:integrated`. Use the [maintainer documentation](docs/README.md) for architecture, development, testing,
generated-file ownership and releases.

## License

The Stacktape CLI and the other code in this repository are released under the [MIT License](LICENSE). The Stacktape
Console (the private `apps/console` submodule and the hosted service) is proprietary and not covered by this license.

## Testimonials

> "Stacktape (the product) and Stacktape (the team) have helped us move extremely fast. They abstract away so much of
> the complexity of AWS, and let us focus on our application logic, instead of infrastructure configuration."
>
> — **Henry Garrett**, Founding Engineer, Recipts.xyz

> "Stacktape has been a game-changer for Lastmyle, providing a secure and intuitive way to manage our AWS deployments.
> It's allowed our small team to efficiently handle environments using GitOps, all while keeping a tight rein on
> costs.."
>
> — **Rhys Williams**, CTO & Frounder, Lastmyle

---

<div align="center">

**Ready to simplify your AWS deployments?**

[Get Started](https://docs.stacktape.com/getting-started/quickstart) •
[Join Slack](https://join.slack.com/t/stacktape-community/shared_invite/zt-16st4nmgl-B8adf0YnZWSMEbuz9Ih6vg) •
[Examples](https://docs.stacktape.com/starter-projects/)

Made with ❤️ by the Stacktape team in EU

</div>
