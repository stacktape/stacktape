import type { RealProjectCorpusCase } from './init-real-project-corpus-cases';

/** Pinned production applications and substantial starters representative of Stacktape's target customers. */
const ALL_REAL_PROJECT_APPLICATION_CASES = [
  {
    id: 'hono-aws-lambda-starter',
    repository: 'https://github.com/honojs/starter.git',
    commit: 'd6d809a16ba28942deab56bd6feb9a4e51c88c2b',
    subdirectory: 'templates/aws-lambda',
    source: 'official-starter',
    exercises: ['hono', 'aws-lambda', 'js-bundle', 'lambda-wrapped-app', 'official-starter'],
    expect: {
      resourceTypes: { function: 1 },
      serviceCount: 1,
      httpServiceCount: 0,
      requiredConfig: ['type: function', 'type: js-bundle', 'entryfilePath: src/index.ts'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'hono-deno-starter',
    repository: 'https://github.com/honojs/starter.git',
    commit: 'd6d809a16ba28942deab56bd6feb9a4e51c88c2b',
    subdirectory: 'templates/deno',
    source: 'real-application',
    exercises: ['hono', 'deno', 'js-bundle', 'deno-runtime', 'official-starter'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: js-bundle', 'runtime: deno'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'flask-celery-example',
    repository: 'https://github.com/pallets/flask.git',
    commit: 'd73fa1cdcbd8b1465c151db8924ba58b1dd14e35',
    subdirectory: 'examples/celery',
    source: 'real-application',
    exercises: ['python', 'flask', 'celery', 'redis', 'buildpack', 'subdirectory'],
    expect: {
      resourceTypes: { redis: 1, 'web-service': 1 },
      dependencyKinds: { redis: 1, amqp: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack', 'type: redis'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'gofiber-hello-world',
    repository: 'https://github.com/gofiber/recipes.git',
    commit: '62c94cc38a06275126db8d8172262b73372f3a08',
    subdirectory: 'hello-world',
    source: 'real-application',
    exercises: ['go', 'fiber', 'buildpack', 'subdirectory'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'wagtail-bakerydemo',
    repository: 'https://github.com/wagtail/bakerydemo.git',
    commit: 'c8f8255593c0efcfab5fef2fb19d60895227748a',
    source: 'real-application',
    exercises: ['django', 'wagtail', 'python', 'docker', 'postgres', 'redis'],
    expect: {
      resourceTypes: { 'relational-database': 1, redis: 1, bastion: 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1, redis: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile', "$ResourceParam('mainDatabase', 'connectionString')"],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-lobsters',
    repository: 'https://github.com/lobsters/lobsters.git',
    commit: '52f7961c4a98ed4c466d6dfce3ff9131ea460f3c',
    source: 'real-application',
    exercises: ['rails', 'ruby', 'docker', 'sqlite'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'next-mdx-blog',
    repository: 'https://github.com/leerob/next-mdx-blog.git',
    commit: 'fd03371e3c90481a8447904e1b548e4c0327b7db',
    source: 'real-application',
    exercises: ['nextjs', 'opennext', 'mdx', 'postgres', 'self-contained-build'],
    expect: {
      resourceTypes: { 'relational-database': 1, 'nextjs-web': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: nextjs-web'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'deno-saaskit',
    repository: 'https://github.com/denoland/saaskit.git',
    commit: 'bc8043e85a1e8ba8d097ce21af3b7b49e7dfc5ad',
    source: 'real-application',
    exercises: ['deno', 'fresh', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'symfony-demo',
    repository: 'https://github.com/symfony/demo.git',
    commit: '8d2e2ef75c3e18df173d8bf2379a14abb58c4c31',
    source: 'real-application',
    exercises: ['php', 'symfony', 'buildpack', 'sqlite'],
    expect: {
      // The SQLite file is kept on an attached disk, in Doctrine's URL form.
      resourceTypes: { 'efs-filesystem': 1, 'web-service': 1 },
      dependencyKinds: { sqlite: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack', 'value: sqlite:////data/data.db', 'mountPath: /data'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'flask-tutorial',
    repository: 'https://github.com/pallets/flask.git',
    commit: 'd73fa1cdcbd8b1465c151db8924ba58b1dd14e35',
    subdirectory: 'examples/tutorial',
    source: 'real-application',
    exercises: ['python', 'flask', 'buildpack', 'subdirectory'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'spring-rest-guide',
    repository: 'https://github.com/spring-guides/gs-rest-service.git',
    commit: '3f4cef01152596c19bc4d37939409358812b1421',
    subdirectory: 'complete',
    source: 'real-application',
    exercises: ['java', 'spring-boot', 'buildpack', 'subdirectory'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'rails-campfire',
    repository: 'https://github.com/basecamp/once-campfire.git',
    commit: '90b330024dec3e757c79b6a7e6568f93da8e3148',
    source: 'real-application',
    exercises: ['rails', 'ruby', 'docker', 'procfile', 'redis', 'resque', 'datastore-process'],
    expect: {
      resourceTypes: { redis: 1, 'web-service': 1, 'worker-service': 1 },
      dependencyKinds: { redis: 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile', 'type: worker-service', 'resque-pool'],
      forbiddenConfig: ['redis-server'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'hono-bun-starter',
    repository: 'https://github.com/honojs/starter.git',
    commit: 'd6d809a16ba28942deab56bd6feb9a4e51c88c2b',
    subdirectory: 'templates/bun',
    source: 'real-application',
    exercises: ['hono', 'bun', 'js-bundle', 'bun-runtime', 'official-starter'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: js-bundle', 'runtime: bun'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'astro-astrowind',
    repository: 'https://github.com/onwidget/astrowind.git',
    commit: '14e1a691f80548dcc36370847b1a02c0d0b12821',
    source: 'real-application',
    exercises: ['astro', 'static-site', 'hosting-bucket'],
    expect: {
      resourceTypes: { 'hosting-bucket': 1 },
      serviceCount: 1,
      httpServiceCount: 0,
      existingDeployments: ['cloudflare-workers', 'netlify', 'vercel'],
      requiredConfig: ['type: hosting-bucket', 'uploadDirectoryPath: dist'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-memos',
    repository: 'https://github.com/usememos/memos.git',
    commit: 'a80576a6def3c241c7c73e07448c8d2d8cd582bd',
    source: 'real-application',
    exercises: ['go', 'echo', 'react', 'docker', 'postgres', 'object-storage', 'same-name-services'],
    expect: {
      resourceTypes: { 'relational-database': 1, bucket: 1, bastion: 1, 'hosting-bucket': 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1, 'object-storage': 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile', 'dockerfilePath: scripts/Dockerfile', 'type: hosting-bucket'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'fastapi-full-stack',
    repository: 'https://github.com/fastapi/full-stack-fastapi-template.git',
    commit: 'cb740b656d7a0a6c5e12c7bf8e50343ec94ee9c7',
    source: 'real-application',
    exercises: ['fastapi', 'python', 'react', 'docker-compose', 'postgres', 'bun-workspace'],
    expect: {
      resourceTypes: { 'relational-database': 1, bastion: 1, 'hosting-bucket': 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile', 'workingDirectory: frontend'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'nestjs-typescript-starter',
    repository: 'https://github.com/nestjs/typescript-starter.git',
    commit: 'a122dea65cd0610ee205d7765ed46f9d73629141',
    source: 'real-application',
    exercises: ['nestjs', 'typescript', 'js-bundle', 'optional-dependencies', 'official-starter'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: js-bundle', 'entryfilePath: src/main.ts'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'express-api-starter-ts',
    repository: 'https://github.com/w3cj/express-api-starter-ts.git',
    commit: 'c46ad4526400e0ae6640fdaa94d037aa7573600c',
    source: 'real-application',
    exercises: ['express', 'typescript', 'pnpm', 'js-bundle'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: js-bundle'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'nuxt-landing',
    repository: 'https://github.com/nuxt-ui-templates/landing.git',
    commit: 'd732ce91cbbe73763985732555c088401cb0e3a7',
    source: 'real-application',
    exercises: ['nuxt', 'ssr', 'official-template'],
    expect: {
      resourceTypes: { 'nuxt-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: nuxt-web'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'hono-nodejs-starter',
    repository: 'https://github.com/honojs/starter.git',
    commit: 'd6d809a16ba28942deab56bd6feb9a4e51c88c2b',
    subdirectory: 'templates/nodejs',
    source: 'real-application',
    exercises: ['hono', 'node', 'buildpack', 'official-starter'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'fastify-demo',
    repository: 'https://github.com/fastify/demo.git',
    commit: '5cd560125b3c2f0d42192bc7f493e8e3b9e75e52',
    source: 'real-application',
    exercises: ['fastify', 'typescript', 'mysql', 'js-bundle'],
    expect: {
      resourceTypes: { 'relational-database': 1, bastion: 1, 'web-service': 1 },
      dependencyKinds: { mysql: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: js-bundle', "$ResourceParam('mainDatabase'"],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'gin-realworld',
    repository: 'https://github.com/gothinkster/golang-gin-realworld-example-app.git',
    commit: '626c372d259472148d93303f74aa9b9a1cdcef24',
    source: 'real-application',
    exercises: ['go', 'gin', 'buildpack', 'realworld'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: buildpack'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'django-djangox',
    repository: 'https://github.com/wsvincent/djangox.git',
    commit: '14c0374eaab52dc49898229ffe9a3e8f0e0e51c2',
    source: 'real-application',
    exercises: ['django', 'python', 'postgres', 'docker'],
    expect: {
      resourceTypes: { 'relational-database': 1, bastion: 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      requiredConfig: ['type: dockerfile', '- mainDatabase'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-documenso',
    repository: 'https://github.com/documenso/documenso.git',
    commit: '779de01fe8fb8c242da867b6c1fa38c70e448c3a',
    source: 'real-application',
    exercises: ['saas', 'nextjs', 'monorepo', 'postgres', 'prisma', 'email', 'object-storage'],
    expect: {
      resourceTypes: { 'nextjs-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-chatwoot',
    repository: 'https://github.com/chatwoot/chatwoot.git',
    commit: '89a933f76310aea84cdf7eddc36f1f214f0459d9',
    source: 'real-application',
    exercises: ['saas', 'rails', 'sidekiq', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: {
        bastion: 1,
        redis: 1,
        'relational-database': 1,
        'web-service': 1,
        'worker-service': 1
      },
      dependencyKinds: { email: 1, postgres: 1, redis: 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      existingDeployments: ['heroku'],
      requiredConfig: ['type: web-service', 'type: worker-service'],
      forbiddenConfig: ['bin/vite dev', 'chatwoot-vite:development'],
      requiredGapPatterns: ['Email uses Amazon SES', 'Heroku config'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-outline',
    repository: 'https://github.com/outline/outline.git',
    commit: 'd43cb6dfce59e41abbe1b79c4fae86fe20949431',
    source: 'real-application',
    exercises: ['saas', 'node', 'worker', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: {
        bastion: 1,
        bucket: 1,
        redis: 1,
        'relational-database': 1,
        'web-service': 1,
        'worker-service': 1
      },
      dependencyKinds: { email: 1, 'object-storage': 1, postgres: 1, redis: 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      existingDeployments: ['heroku'],
      requiredConfig: ['type: bucket', 'type: worker-service'],
      requiredGapPatterns: ['Email uses Amazon SES', 'Heroku config'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-infisical',
    repository: 'https://github.com/Infisical/infisical.git',
    commit: '2ade76f8b6640990a1d6193b599295100573d347',
    source: 'real-application',
    exercises: ['saas', 'typescript', 'monorepo', 'postgres', 'redis', 'workers'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-twenty-crm',
    repository: 'https://github.com/twentyhq/twenty.git',
    commit: 'd43ab1649d03bad5bfc0db559ee3de4fe5cbee49',
    source: 'real-application',
    exercises: ['saas', 'nestjs', 'monorepo', 'postgres', 'redis', 'worker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-plane',
    repository: 'https://github.com/makeplane/plane.git',
    commit: 'e056bbf9eb6b511cdc0a5823b1bd6922e561a485',
    source: 'real-application',
    exercises: ['saas', 'django', 'nextjs', 'workers', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-paperless-ngx',
    repository: 'https://github.com/paperless-ngx/paperless-ngx.git',
    commit: 'f2806179a29612dba787af234d8c9fdf8d927c1a',
    source: 'real-application',
    exercises: ['django', 'celery', 'postgres', 'redis', 'persistent-storage', 'ocr'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-mastodon',
    repository: 'https://github.com/mastodon/mastodon.git',
    commit: 'a12438a5a6e1d17be7baf9c0ce27ea57fd1d2236',
    source: 'real-application',
    exercises: ['rails', 'sidekiq', 'streaming', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: {
        bastion: 1,
        bucket: 1,
        redis: 1,
        'relational-database': 1,
        'web-service': 2,
        'worker-service': 1
      },
      dependencyKinds: { 'object-storage': 1, postgres: 1, redis: 1 },
      serviceCount: 3,
      httpServiceCount: 2,
      existingDeployments: ['heroku'],
      requiredConfig: [
        'type: bucket',
        'type: worker-service',
        'name: ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT',
        "name: DB_PASS\n          value: $Secret('real-mastodon-mainDatabase.password')"
      ],
      forbiddenConfig: ['name: OIDC_CLIENT_SECRET', 'name: LDAP_PASSWORD'],
      requiredGapPatterns: ['Heroku config'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-novu',
    repository: 'https://github.com/novuhq/novu.git',
    commit: '3f6bb5488504386581be0004f88a2f34736084e1',
    source: 'real-application',
    exercises: ['saas', 'nestjs', 'monorepo', 'workers', 'mongodb', 'redis'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-listmonk',
    repository: 'https://github.com/knadh/listmonk.git',
    commit: '670c01717d48647093335cc23a6be6f4b79c3b6b',
    source: 'real-application',
    exercises: ['go', 'postgres', 'docker', 'email'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-cal-com',
    repository: 'https://github.com/calcom/cal.com.git',
    commit: '176037d0afbe572f870a3c702985e7cd83fe6c0c',
    source: 'real-application',
    exercises: ['saas', 'nextjs', 'monorepo', 'postgres', 'prisma', 'workers'],
    expect: {
      resourceTypes: { 'nextjs-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-dub',
    repository: 'https://github.com/dubinc/dub.git',
    commit: '8cc27af6100cafbfe0d6ff600e2c9a4fb63b9bdd',
    source: 'real-application',
    exercises: ['saas', 'nextjs', 'monorepo', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: { 'nextjs-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'create-t3-turbo-starter',
    repository: 'https://github.com/t3-oss/create-t3-turbo.git',
    commit: '8f945b7bb3bfb3ca8358d48b1ff0214079bc11ee',
    source: 'official-starter',
    exercises: ['saas-starter', 'nextjs', 'expo', 'monorepo', 'postgres', 'drizzle'],
    expect: {
      resourceTypes: { 'nextjs-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'turborepo-docker-example',
    repository: 'https://github.com/vercel/turborepo.git',
    commit: '09bf969d02f03bcff70afdc71d252c6da46729e7',
    subdirectory: 'examples/with-docker',
    source: 'official-example',
    exercises: ['turborepo', 'nextjs', 'monorepo', 'docker'],
    expect: {
      resourceTypes: { 'nextjs-web': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'cookiecutter-django-template',
    repository: 'https://github.com/cookiecutter/cookiecutter-django.git',
    commit: '5494104be34b25f2b687ff0a0e813368a51490f5',
    source: 'official-starter',
    exercises: ['django-template', 'celery', 'postgres', 'redis', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-forem',
    repository: 'https://github.com/forem/forem.git',
    commit: '20d26f3d3255e8af3807de6fd458af2f3138ddab',
    source: 'real-application',
    exercises: ['rails', 'sidekiq', 'postgres', 'redis', 'object-storage'],
    expect: {
      resourceTypes: {
        bastion: 1,
        redis: 1,
        'relational-database': 1,
        'web-service': 1,
        'worker-service': 1
      },
      dependencyKinds: { postgres: 1, redis: 1 },
      serviceCount: 2,
      httpServiceCount: 1,
      existingDeployments: ['netlify'],
      requiredConfig: ['type: worker-service'],
      requiredGapPatterns: ['Netlify config'],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'go-clean-template',
    repository: 'https://github.com/evrone/go-clean-template.git',
    commit: '376bcd4fa54ffba55540408f80b68db22bcc16cc',
    source: 'official-starter',
    exercises: ['go', 'postgres', 'rabbitmq', 'nats', 'docker', 'migrations'],
    expect: {
      resourceTypes: { bastion: 1, 'relational-database': 1, 'web-service': 1 },
      dependencyKinds: { amqp: 1, nats: 1, postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      existingDeployments: [],
      requiredGapPatterns: ["doesn't create a RabbitMQ broker", "doesn't create a NATS server"],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-authelia',
    repository: 'https://github.com/authelia/authelia.git',
    commit: '78e2c5e7f60cbd84403a4009119bfca9ec90efa1',
    source: 'real-application',
    exercises: ['go', 'authentication', 'postgres', 'redis', 'smtp', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-monica',
    repository: 'https://github.com/monicahq/monica.git',
    commit: 'e08e91734170b6bbd582cb578532c3948196124e',
    source: 'real-application',
    exercises: ['laravel', 'queues', 'mysql', 'redis', 'object-storage'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-koel-docker',
    repository: 'https://github.com/koel/docker.git',
    commit: '924a03870e25629303ff283f9f381ba19f81dc95',
    source: 'real-application',
    exercises: ['laravel', 'music', 'mysql', 'persistent-storage', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-plausible-community-edition',
    repository: 'https://github.com/plausible/community-edition.git',
    commit: 'ec6c4da776547516d8f48159ce1a704df4f475ad',
    source: 'real-application',
    exercises: ['elixir', 'analytics', 'postgres', 'clickhouse', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'zero-to-production-rust',
    repository: 'https://github.com/LukeMathWalker/zero-to-production.git',
    commit: '970987c5f793af6fc8e557731c9bbb23b620451e',
    source: 'official-example',
    exercises: ['rust', 'postgres', 'docker', 'migrations', 'email'],
    expect: {
      resourceTypes: { bastion: 1, 'relational-database': 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      existingDeployments: [],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-lemmy',
    repository: 'https://github.com/LemmyNet/lemmy.git',
    commit: '439734dd638a2c06a2f907beab7dcf4646e88f86',
    source: 'real-application',
    exercises: ['rust', 'federation', 'postgres', 'object-storage', 'docker'],
    expect: {
      resourceTypes: { bastion: 1, 'relational-database': 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      existingDeployments: [],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'spring-petclinic',
    repository: 'https://github.com/spring-projects/spring-petclinic.git',
    commit: '88e37c15cf6fc8490b01bc3e8e2c800cec1ac272',
    source: 'official-example',
    exercises: ['java', 'spring-boot', 'mysql', 'docker'],
    expect: {
      resourceTypes: { bastion: 1, 'relational-database': 1, 'web-service': 1 },
      dependencyKinds: { postgres: 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      existingDeployments: [],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'dotnet-eshop',
    repository: 'https://github.com/dotnet/eShop.git',
    commit: '9b4f9434f46fdc5c1a6e9e936af2868340cdbc48',
    source: 'official-example',
    exercises: ['dotnet', 'aspire', 'microservices', 'postgres', 'redis', 'rabbitmq'],
    expect: {
      resourceTypes: {
        bastion: 1,
        redis: 1,
        'relational-database': 1,
        'web-service': 8,
        'worker-service': 1
      },
      dependencyKinds: { amqp: 1, postgres: 1, redis: 1 },
      serviceCount: 9,
      httpServiceCount: 8,
      existingDeployments: [],
      requiredGapPatterns: ["doesn't create a RabbitMQ broker"],
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-fleet',
    repository: 'https://github.com/fleetdm/fleet.git',
    commit: 'fa9b6c9ca215cc140546e29004b2971e7491a64b',
    source: 'real-application',
    exercises: ['go', 'mysql', 'redis', 's3', 'docker', 'terraform'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-appwrite',
    repository: 'https://github.com/appwrite/appwrite.git',
    commit: 'e117380310878726bff60671d7de09e1cd0be135',
    source: 'real-application',
    exercises: ['php', 'microservices', 'workers', 'mariadb', 'redis', 'object-storage'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-nocodb',
    repository: 'https://github.com/nocodb/nocodb.git',
    commit: '2025339ed51fcd0db10ad3972eacf0625039fbd4',
    source: 'real-application',
    exercises: ['nestjs', 'monorepo', 'workers', 'postgres', 'redis', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-supabase',
    repository: 'https://github.com/supabase/supabase.git',
    commit: 'ff6c8d4b30326fe5476a697cf6df4209965449b8',
    source: 'real-application',
    exercises: ['platform', 'monorepo', 'postgres', 'docker-compose', 'edge-functions'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-hoppscotch',
    repository: 'https://github.com/hoppscotch/hoppscotch.git',
    commit: '1acb8a3a7581e4db32ba0d529170c4669a2e1053',
    source: 'real-application',
    exercises: ['nestjs', 'monorepo', 'postgres', 'redis', 'websocket', 'docker'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  },
  {
    id: 'real-tooljet',
    repository: 'https://github.com/ToolJet/ToolJet.git',
    commit: '1ebdee2e51db3d53d17a4b6d82cde682b92dbab2',
    source: 'real-application',
    exercises: ['nestjs', 'react', 'monorepo', 'postgres', 'redis', 'workers'],
    expect: {
      resourceTypes: { 'web-service': 1 },
      serviceCount: 1,
      httpServiceCount: 1,
      forbidCurrentlyHostedDependencies: true
    }
  }
] as const satisfies readonly RealProjectCorpusCase[];

const RELEASE_CASE_IDS = new Set([
  'real-chatwoot',
  'real-outline',
  'real-mastodon',
  'real-forem',
  'go-clean-template',
  'zero-to-production-rust',
  'real-lemmy',
  'spring-petclinic',
  'dotnet-eshop',
  'nuxt-landing',
  'hono-nodejs-starter',
  'fastify-demo',
  'gin-realworld',
  'django-djangox',
  'hono-bun-starter',
  'rails-campfire',
  'hono-aws-lambda-starter',
  'hono-deno-starter',
  'flask-celery-example',
  'gofiber-hello-world',
  'wagtail-bakerydemo',
  'real-lobsters',
  'next-mdx-blog',
  'deno-saaskit',
  'symfony-demo',
  'flask-tutorial',
  'spring-rest-guide',
  'astro-astrowind',
  'real-memos',
  'fastapi-full-stack',
  'nestjs-typescript-starter',
  'express-api-starter-ts'
]);

/** Customer-shaped applications whose exact inferred topology is reviewed and release-blocking. */
export const REAL_PROJECT_APPLICATION_CASES: readonly RealProjectCorpusCase[] =
  ALL_REAL_PROJECT_APPLICATION_CASES.filter((entry) => RELEASE_CASE_IDS.has(entry.id));

/** Large, template, prebuilt-image, or otherwise ambiguous repositories retained as a stress/evaluation tier. */
export const REAL_PROJECT_APPLICATION_STRESS_CASES: readonly RealProjectCorpusCase[] =
  ALL_REAL_PROJECT_APPLICATION_CASES.filter((entry) => !RELEASE_CASE_IDS.has(entry.id));
