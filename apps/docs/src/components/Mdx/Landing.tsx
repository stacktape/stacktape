import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import {
  LuArrowRight,
  LuBoxes,
  LuCheck,
  LuCode,
  LuContainer,
  LuGitBranch,
  LuGithub,
  LuLayers,
  LuRefreshCw,
  LuShield,
  LuSparkles,
  LuWallet,
  LuZap
} from 'react-icons/lu';
import type { IconType } from 'react-icons';
import { ctaPlacement } from '@stacktape/analytics/marketing';
import { ButtonLink } from '@stacktape/ui-react/button';
import { colors } from '@/styles/variables';
import { Button } from '@/components/Button/Button';
import StacktapeCover from '@/assets/cover-transparent.png';

// ────────────────────────────────────────────────────────────────────────────
// Icon registry (string-keyed so MDX can reference icons by name)
// ────────────────────────────────────────────────────────────────────────────

const iconRegistry: Record<string, IconType> = {
  bolt: LuZap,
  zap: LuZap,
  shield: LuShield,
  git: LuGitBranch,
  layers: LuLayers,
  boxes: LuBoxes,
  code: LuCode,
  refresh: LuRefreshCw,
  wallet: LuWallet,
  sparkles: LuSparkles,
  container: LuContainer,
  arrow: LuArrowRight
};

const Icon = ({ name, size = 22, color }: { name?: string; size?: number; color?: string }) => {
  const Component = (name && iconRegistry[name]) || LuSparkles;
  return <Component size={size} color={color || colors.brand} />;
};

// ────────────────────────────────────────────────────────────────────────────
// CTA buttons
// ────────────────────────────────────────────────────────────────────────────

export function CTAButton({
  href,
  children,
  variant = 'primary',
  icon
}: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'ghost';
  icon?: string;
}) {
  // Map to the shared button variants used across the site (header, console, etc.).
  const buttonVariant = variant === 'secondary' ? 'secondary' : variant === 'ghost' ? 'plain' : 'primary';
  return (
    <Button
      variant={buttonVariant}
      href={href}
      iconPosition="end"
      icon={icon ? <Icon name={icon} size={17} color="currentColor" /> : undefined}
    >
      {children}
    </Button>
  );
}

export function ButtonRow({ children, align = 'left' }: { children: ReactNode; align?: 'left' | 'center' }) {
  return (
    <div className={clsx('flex flex-wrap gap-3 mt-[26px]', align === 'center' ? 'justify-center' : 'justify-start')}>
      {children}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Hero
// ────────────────────────────────────────────────────────────────────────────

export function LandingHero({
  eyebrow,
  title,
  accent,
  subtitle,
  align = 'left',
  children
}: {
  eyebrow?: string;
  title: string;
  accent?: string;
  subtitle?: ReactNode;
  align?: 'left' | 'center';
  children?: ReactNode;
}) {
  return (
    <div
      {...ctaPlacement('docs_home_hero')}
      className={clsx(
        'font-sans relative m-[6px_0_14px_0] p-[10px_0_8px_0] overflow-hidden',
        align === 'center' ? 'text-center' : 'text-left'
      )}
    >
      <div className={clsx('relative z-[1]', align === 'center' && 'max-w-[780px] mx-auto')}>
        {eyebrow && <span className="tape tape--label tape--gray mb-5">{eyebrow}</span>}
        <h2 className="text-[40px] leading-[1.1] font-bold tracking-[-0.035em] m-0 text-[var(--brand-text)] max-[870px]:text-[32px] max-[650px]:text-[27px]">
          {title}
          {accent && (
            <>
              {' '}
              <span>{accent}</span>
            </>
          )}
        </h2>
        {subtitle && (
          <p
            className={clsx(
              'mt-[18px] text-[1.08rem] leading-[1.6] text-fc-lighter max-w-[680px] max-[650px]:text-base',
              align === 'center' && 'mx-auto'
            )}
          >
            {subtitle}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}

export function LandingCover() {
  const coverSrc =
    typeof StacktapeCover === 'string' ? StacktapeCover : (StacktapeCover as unknown as { src: string }).src;

  return (
    <figure className="font-sans relative my-6">
      <img
        src={coverSrc}
        alt="Stacktape Console project dashboard alongside a terminal showing an infrastructure deployment in progress"
        width={3034}
        height={2408}
        loading="eager"
        decoding="async"
        className="block h-auto w-full"
      />
      <figcaption className="text-center text-[0.8rem] leading-relaxed text-fc-ternary">
        Define, deploy and operate production-grade AWS infrastructure from one workflow.
      </figcaption>
    </figure>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Feature grid
// ────────────────────────────────────────────────────────────────────────────

type Feature = { icon?: string; title: string; text: string };

export function FeatureGrid({ items, columns = 3 }: { items: Feature[]; columns?: number }) {
  return (
    <div
      className="font-sans grid [grid-template-columns:repeat(var(--cols),1fr)] gap-[14px] my-[26px] max-[1000px]:[grid-template-columns:repeat(2,1fr)] max-[650px]:[grid-template-columns:1fr]"
      style={{ '--cols': columns } as CSSProperties}
    >
      {items.map((item) => (
        <div key={item.title} className="stp-box p-[20px_20px_22px_20px]">
          <div className="mb-[14px] flex">
            <Icon name={item.icon} size={20} />
          </div>
          <h3 className="text-base font-semibold tracking-[-0.015em] m-0 mb-[7px]">{item.title}</h3>
          <p className="text-[0.875rem] leading-[1.55] text-fc-lighter m-0">{item.text}</p>
        </div>
      ))}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Steps (numbered vertical timeline; children may include CodeBlocks)
// ────────────────────────────────────────────────────────────────────────────

// Numbering + the "last step has no connector / bottom padding" are driven by CSS (a counter and
// :last-of-type, defined on `.stp-step*` in global.css) rather than by the parent injecting
// `_index`/`_last` props. Astro renders MDX children as opaque wrapped nodes, so a <Steps> parent
// can't clone its <Step> children to pass those props — every Step would otherwise render as "1".
export function Step({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="stp-step flex gap-4">
      <div className="flex flex-col items-center">
        <div className="stp-step-number w-[30px] h-[30px] shrink-0 flex items-center justify-center font-mono text-[13px] font-medium text-[var(--brand-text)] bg-[var(--brand-control)] shadow-[var(--brand-edge)]" />
        <div className="stp-step-connector w-px flex-1 min-h-[24px] bg-[var(--docs-line)] mt-1" />
      </div>
      <div className="stp-step-body flex-1 pb-[14px] min-w-0">
        <h3 className="text-[1.05rem] font-semibold tracking-[-0.015em] mt-1 mb-2 mx-0">{title}</h3>
        <div className="text-[0.9rem] text-fc-lighter leading-[1.6]">{children}</div>
      </div>
    </div>
  );
}

export function Steps({ children }: { children: ReactNode }) {
  return <div className="stp-steps font-sans my-[26px]">{children}</div>;
}

// ────────────────────────────────────────────────────────────────────────────
// Closing CTA band
// ────────────────────────────────────────────────────────────────────────────

export function CTASection({
  title,
  subtitle,
  children
}: {
  title: string;
  subtitle?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div {...ctaPlacement('docs_home_closing')} className="stp-box mt-10 mb-[10px] mx-0 px-[30px] py-9 text-center">
      <div>
        <h2 className="text-[1.7rem] font-bold tracking-[-0.03em] m-0 max-[650px]:text-[1.4rem]">{title}</h2>
        {subtitle && <p className="mt-3 text-base text-fc-lighter max-w-[600px] mx-auto leading-[1.6]">{subtitle}</p>}
        <div className="flex flex-wrap gap-3 justify-center mt-6">{children}</div>
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Open-source banner
// ────────────────────────────────────────────────────────────────────────────

export function OpenSourceBanner({ children }: { children?: ReactNode }) {
  return (
    <div
      {...ctaPlacement('docs_home_open_source')}
      className="stp-box font-sans my-6 px-[22px] py-5 flex items-center gap-[18px] max-[650px]:flex-col max-[650px]:items-start"
    >
      <div className="flex-1">
        <div className="font-heading text-[1.05rem] font-semibold tracking-[-0.015em] text-[var(--brand-text)] mb-1">
          Stacktape is now open source
        </div>
        <div className="m-0 text-[0.9rem] leading-[1.55] text-fc-lighter [&_p]:m-0">
          {children ||
            'After years as a closed-source product, our DevOps-free cloud development framework is now MIT-licensed and open to the community.'}
        </div>
      </div>
      <ButtonLink
        href="https://github.com/stacktape/stacktape"
        target="_blank"
        rel="noopener noreferrer"
        variant="secondary"
        icon={<LuGithub size={17} />}
        className="brand-button shrink-0 no-underline"
      >
        Star on GitHub
      </ButtonLink>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Testimonials
// ────────────────────────────────────────────────────────────────────────────

type Quote = { quote: string; author: string; role: string };

const DEFAULT_QUOTES: Quote[] = [
  {
    quote:
      'Stacktape (the product) and Stacktape (the team) have helped us move extremely fast. They abstract away so much of the complexity of AWS, and let us focus on our application logic, instead of infrastructure configuration.',
    author: 'Henry Garrett',
    role: 'Founding Engineer, Recipts.xyz'
  },
  {
    quote:
      "Stacktape has been a game-changer for Lastmyle, providing a secure and intuitive way to manage our AWS deployments. It's allowed our small team to efficiently handle environments using GitOps, all while keeping a tight rein on costs.",
    author: 'Rhys Williams',
    role: 'CTO & Founder, Lastmyle'
  }
];

export function Testimonials({ items = DEFAULT_QUOTES }: { items?: Quote[] }) {
  return (
    <div
      className="font-sans grid [grid-template-columns:repeat(var(--cols),1fr)] gap-[14px] my-[26px] max-[870px]:[grid-template-columns:1fr]"
      style={{ '--cols': Math.min(items.length, 2) } as CSSProperties}
    >
      {items.map((item) => (
        <div key={item.author} className="stp-box p-[22px_22px_20px_22px] flex flex-col">
          <p className="flex-1 m-0 text-[0.95rem] leading-[1.6] text-fc-primary">&ldquo;{item.quote}&rdquo;</p>
          <div className="mt-4 flex items-center gap-[11px]">
            <div className="brand-round w-9 h-9 rounded-full shrink-0 flex items-center justify-center text-[13px] font-semibold text-[var(--brand-text)] bg-[var(--brand-control)]">
              {item.author
                .split(' ')
                .map((w) => w[0])
                .join('')
                .slice(0, 2)}
            </div>
            <div>
              <div className="text-[0.86rem] font-semibold text-fc-primary">{item.author}</div>
              <div className="text-[0.78rem] text-fc-light">{item.role}</div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Pricing columns
// ────────────────────────────────────────────────────────────────────────────

type Plan = {
  name: string;
  price: string;
  tagline: string;
  highlight?: boolean;
  features: string[];
  cta: { label: string; href: string };
};

const DEFAULT_PLANS: Plan[] = [
  {
    name: 'Stacktape CLI',
    price: 'Free',
    tagline: 'Open source, no account needed',
    highlight: true,
    features: [
      'Deploy, update, roll back and delete stacks',
      'Every resource type in the library',
      'Dev mode, logs, secrets and scripts',
      'Runs on your own AWS credentials',
      'MIT-licensed'
    ],
    cta: { label: 'Get started', href: '/getting-started/open-source-cli' }
  },
  {
    name: 'Stacktape Console',
    price: 'Free to start',
    tagline: 'Free up to $200 a month of AWS spend, then 19–29% of it',
    features: [
      'Deploy history and costs for every stage',
      'Alerts, incidents, error tracking and uptime checks',
      'Git deployments and PR previews',
      'Team access, guardrails and audit log',
      'Connect existing stacks without a redeploy'
    ],
    cta: { label: 'See the Console', href: '/stacktape-console/console-overview' }
  }
];

export function PricingColumns({ plans = DEFAULT_PLANS }: { plans?: Plan[] }) {
  return (
    <div
      {...ctaPlacement('docs_home_pricing')}
      className="font-sans grid [grid-template-columns:repeat(var(--cols),1fr)] gap-4 my-[26px] max-[870px]:[grid-template-columns:1fr]"
      style={{ '--cols': plans.length } as CSSProperties}
    >
      {plans.map((plan) => (
        <div
          key={plan.name}
          className={clsx('stp-box p-6 relative flex flex-col', plan.highlight && 'border-[var(--brand-teal)]!')}
        >
          <div className="flex items-baseline justify-between">
            <span className="font-heading text-[1.15rem] font-bold tracking-[-0.02em] text-[var(--brand-text)]">
              {plan.name}
            </span>
            <span
              className={clsx(
                'text-[1.05rem] font-semibold',
                plan.highlight ? 'text-[var(--brand-teal)]' : 'text-fc-lighter'
              )}
            >
              {plan.price}
            </span>
          </div>
          <div className="text-[0.82rem] text-fc-light mt-1 mb-[18px]">{plan.tagline}</div>
          <div className="flex flex-col gap-[11px] flex-1">
            {plan.features.map((feature) => (
              <div key={feature} className="flex gap-[10px] items-start">
                <LuCheck size={16} color={colors.brand} className="shrink-0 mt-[2px]" />
                <span className="text-[0.85rem] leading-[1.45] text-fc-lighter">{feature}</span>
              </div>
            ))}
          </div>
          <ButtonLink
            href={plan.cta.href}
            variant={plan.highlight ? 'primary' : 'secondary'}
            className="brand-button mt-5 w-full justify-center no-underline"
          >
            {plan.cta.label}
          </ButtonLink>
        </div>
      ))}
    </div>
  );
}
