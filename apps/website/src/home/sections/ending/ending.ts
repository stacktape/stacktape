/**
 * Every word of the end of the home page: what customers have said, the questions a buyer still has, and the closing
 * call to action. All of it comes from the home page this one replaced (its `Proof.astro`, `Questions.astro` and
 * `Closing.astro`) and from the label hero; nothing is added.
 */

/**
 * The live page's three quotes, word for word. Receipts leads: its quote is the most specific and Receipts is still a
 * customer. Trigger.dev has since left, so the title says "have said". `loud` is the sentence of the lead quote a
 * skimming visitor should read; it must be the end of that quote.
 */
export const PROOF = {
  title: 'What teams have said',
  lead: {
    quote:
      'Stacktape (the product) and Stacktape (the team) have helped us move extremely fast. They abstract away so much of the complexity of AWS, and let us focus on our application logic, instead of infrastructure configuration. The team is second to none, hopping in to be true partners with us on our development journey. We would not be where we are today without Stacktape.',
    loud: 'We would not be where we are today without Stacktape.',
    name: 'Henry Garrett',
    role: 'Founding Engineer, Receipts'
  },
  others: [
    {
      quote:
        "Stacktape has been a game-changer for Lastmyle, providing a secure and intuitive way to manage our AWS deployments. It's allowed our small team to efficiently handle environments using GitOps, all while keeping a tight rein on costs.",
      name: 'Rhys Williams',
      role: 'CTO & Founder, Lastmyle'
    },
    {
      quote:
        "As a startup founder & CTO, every hour is crucial. With Stacktape, we fast-tracked our AWS deployment process. Our development and production environments were operational in just two days. Stacktape's speed and efficiency have been game-changing for us",
      name: 'Eric Allam',
      role: 'CTO & Founder, Trigger.dev'
    }
  ]
} as const;

type Question = { q: string; a: string; link?: { label: string; href: string } };

/**
 * The questions that the nine sections above do not answer, in the order a buyer asks them before trying. Most answers
 * are the live ones cut to two or three sentences; what a section already shows (the invoice, the measured
 * deploy times, the shared Slack channel) is left to that section. In `a`, what stands between backticks is code.
 *
 * Left out because a section answers them: "What happens if we stop using Stacktape?" (ownership) and "Does it work
 * with Claude Code, Codex and Cursor?" (coding agents).
 *
 * Sources (docs paths are under apps/docs/content):
 * - Cost: apps/website/src/pages/pricing.astro, docs/stacktape-console/billing-and-subscription.mdx.
 * - AWS knowledge: docs/getting-started/deploy-your-first-stage.mdx, docs/cli/init.mdx.
 * - Resources: packages/config/src/shared.ts, docs/configuration/resources.mdx,
 *   docs/configuration/overrides-and-escape-hatches.mdx.
 * - PaaS comparison: docs/ci-cd-and-gitops/gitops-with-console.mdx, docs/stacktape-console/billing-and-subscription.mdx.
 * - IaC comparison: docs/cli/init.mdx, docs/stacktape-console/console-overview.mdx.
 * - SOC 2: docs/stacktape-console/security-and-compliance.mdx.
 * - Data: docs/index.mdx, docs/observability/error-tracking.mdx, docs/stacktape-console/security-scanning.mdx,
 *   docs/managing-costs/dashboards.mdx.
 */
export const QUESTIONS: { title: string; list: Question[] } = {
  title: 'Questions',
  list: [
    {
      q: 'What does it cost?',
      a: 'The CLI is free. The Console is free up to $200 a month of managed AWS spend. Above that, the Flexible plan is 19–29%, and the rate drops as spend grows.',
      link: { label: 'See pricing', href: '/pricing' }
    },
    {
      q: 'Do we need to know AWS?',
      a: 'No. You only need an AWS account. `npx stacktape init` proposes the setup and explains each choice.'
    },
    {
      q: 'What can we deploy?',
      a: 'Containers, Lambda functions, Next.js, Astro, Nuxt, Remix, SvelteKit, Postgres, MySQL, Redis, DynamoDB, queues, cron jobs, storage and CDN. Around 50 resource types are built in, plus any AWS service through CloudFormation or CDK.'
    },
    {
      q: 'How does it compare to Heroku, Render or Vercel?',
      a: 'Your app runs in your own AWS account at AWS prices, and AWS credits apply. You get push-to-deploy, PR previews and any AWS service.'
    },
    {
      q: 'How does it compare to Terraform, CDK or SST?',
      a: 'They give you building blocks to maintain. Stacktape proposes your stack from code. The Console adds Git deploys, monitoring, security, incident alerts and cost tracking.'
    },
    {
      q: 'When is Stacktape the wrong choice?',
      a: "When you need more than AWS: Stacktape does not deploy to other clouds or your own servers. When a platform team wants to run Kubernetes or its own Terraform. And when one small app on a PaaS is all you need and you don't want an AWS account."
    },
    {
      q: 'Is Stacktape SOC 2 compliant?',
      a: 'No. Stacktape has no SOC 2 or ISO 27001 report. Your app, databases and secrets stay in your own AWS account, and on the Enterprise plan the Console can run single-tenant in your AWS account too, by agreement. Our answers to a typical security questionnaire are in the docs.',
      link: {
        label: 'Security and compliance',
        href: 'https://docs.stacktape.com/stacktape-console/security-and-compliance'
      }
    },
    {
      q: 'What data leaves our AWS account?',
      a: 'Your app data, logs, build artifacts and secrets stay in your AWS account. The Console stores what it needs to show you: errors with short log excerpts, check results, security findings, deploy history and cost data.'
    }
  ]
};

/**
 * The hero's call to action again: the setup wizard's command and the way to sign up on the web. The line and the
 * note are the hero's own words.
 */
export const CLOSING = {
  headline: { plain: 'See what Stacktape builds', taped: 'for your app' },
  line: 'The setup wizard reads your repo and proposes your AWS setup with its monthly cost. Nothing deploys yet.',
  commandLabel: 'Run in your project',
  note: 'No sign-up or AWS keys required.',
  web: { before: 'Or start on the web', label: 'Sign up', href: 'https://console.stacktape.com' }
} as const;
