/**
 * Every word of the end of the home page: what customers have said, the questions a buyer still has, and the closing
 * call to action. All of it comes from the home page this one replaced (its `Proof.astro`, `Questions.astro` and
 * `Closing.astro`) and from the label hero; nothing is added.
 */
import { getConsoleUrl } from '@stacktape/analytics/marketing';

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
 * The live page's questions that the nine sections above do not answer, in the order a buyer asks them before trying.
 * Answers are the live ones cut to two or three sentences; what a section already shows (the invoice, the measured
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
 * - Data: docs/index.mdx, docs/observability/error-tracking.mdx, docs/stacktape-console/security-scanning.mdx,
 *   docs/managing-costs/dashboards.mdx.
 */
export const QUESTIONS: { title: string; list: Question[] } = {
  title: 'Questions',
  list: [
    {
      q: 'What does it cost?',
      a: 'The CLI is free. The Console is free up to $200/month of managed AWS spend. Then Flexible costs 29% of all managed AWS spend, dropping to 19%. Seats are unlimited. AWS bills you directly.',
      link: { label: 'See pricing', href: '/pricing' }
    },
    {
      q: 'Do we need to know AWS?',
      a: "No. `npx stacktape init` reads your repo, proposes an AWS setup with reasons and a monthly cost estimate, and lets you change any part. You don't need an AWS account until you deploy."
    },
    {
      q: 'What can we deploy?',
      a: 'Stacktape supports 52 resource types, including containers, Lambda functions, Next.js, Astro, Nuxt, Remix, SvelteKit, Postgres, MySQL, Redis, DynamoDB, queues, cron jobs, buckets and CDN. Add any other AWS service through CloudFormation or AWS CDK.'
    },
    {
      q: 'How does it compare to Heroku, Render or Vercel?',
      a: 'Your app runs in your AWS account at AWS prices, so credits apply and any AWS service works. The Console adds Git deploys and previews. Our fee comes on top of your AWS bill.'
    },
    {
      q: 'How does it compare to Terraform, CDK or SST?',
      a: 'They give you building blocks to maintain. Stacktape proposes your stack from code in one file and deploys it. The Console adds Git deploys, logs, metrics, error tracking, alerts, security scans and cost tracking.'
    },
    {
      q: 'When is Stacktape the wrong choice?',
      a: "Stacktape only deploys to AWS, not other clouds or your own servers. It's not for platform teams that want Kubernetes or Terraform. Stay on a PaaS if you don't want an AWS account."
    },
    {
      q: 'What data leaves our AWS account?',
      a: 'Your app data, full logs, build artifacts and secrets stay in your AWS account. The Console stores errors with masked log excerpts, uptime check results, security findings, deploy history and costs.'
    }
  ]
};

/**
 * The hero's call to action again: the setup wizard's command and the way to sign up on the web. The note is the
 * hero's own.
 */
export const CLOSING = {
  headline: { plain: 'See your AWS setup', taped: 'before you deploy' },
  line: 'The setup wizard reads your repo and proposes a diagram with an estimated monthly cost. Nothing deploys yet.',
  commandLabel: 'Open the setup wizard locally',
  note: 'No sign-up or AWS keys required.',
  web: {
    before: 'Or use the Console',
    label: 'Sign up',
    href: getConsoleUrl({ path: '/sign-up', source: 'website', placement: 'home_closing' })
  },
  /** A phone cannot run the command, so there the closing offers only "Sign up". */
  phone: {
    line: 'Sign up to get a coding agent prompt, or use the setup wizard on your machine. Nothing deploys until you approve.',
    note: 'The Free plan needs no credit card.'
  }
} as const;
