import type { IconType } from 'react-icons';
import { BiAlarmExclamation, BiCheckShield, BiCreditCard, BiDollar, BiGroup, BiHistory, BiKey } from 'react-icons/bi';
import { BiServer, BiWallet } from 'react-icons/bi';
import { FaAws } from 'react-icons/fa';
import { LuGitBranch, LuLock, LuScrollText, LuSettings2, LuWorkflow } from 'react-icons/lu';
import { RiMailSendLine } from 'react-icons/ri';
import { TbActivity, TbAdjustments, TbBug, TbChartLine, TbHeartRateMonitor, TbLogs, TbPigMoney } from 'react-icons/tb';
import {
  TbPuzzle,
  TbRoute,
  TbSettings,
  TbShieldCheck,
  TbTestPipe,
  TbUrgent,
  TbWorld,
  TbWorldWww
} from 'react-icons/tb';
import { VscProject } from 'react-icons/vsc';

export type NavItem = { label: string; icon: IconType };
export type NavSection = { label: string; items: NavItem[] };

/**
 * The Console's navigation: its labels, order and icons (`ui/src/components/Navigation/Navigation.tsx` in the Console
 * repository). Change it when the Console changes it; pictures only name the page they are on.
 */
export const NAV_TOP: NavItem[] = [
  { label: 'Projects', icon: VscProject },
  { label: 'Incidents', icon: TbUrgent },
  { label: 'Activity', icon: TbActivity }
];

export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Observability',
    items: [
      { label: 'Logs', icon: TbLogs },
      { label: 'Metrics', icon: TbChartLine },
      { label: 'Traces', icon: TbRoute },
      { label: 'Workflows', icon: LuWorkflow },
      { label: 'Error tracking', icon: TbBug },
      { label: 'Uptime', icon: TbHeartRateMonitor },
      { label: 'Synthetics', icon: TbTestPipe }
    ]
  },
  {
    label: 'Costs',
    items: [
      { label: 'AWS spend', icon: BiDollar },
      { label: 'Savings', icon: TbPigMoney },
      { label: 'Budgets', icon: BiWallet },
      { label: 'Billing', icon: BiCreditCard }
    ]
  },
  {
    label: 'Alerting',
    items: [
      { label: 'Alarms', icon: BiAlarmExclamation },
      { label: 'Channels', icon: RiMailSendLine },
      { label: 'Sent alerts', icon: BiHistory }
    ]
  },
  {
    label: 'Security',
    items: [
      { label: 'Overview', icon: TbShieldCheck },
      { label: 'Exposure', icon: TbWorld },
      { label: 'Guardrails', icon: BiCheckShield },
      { label: 'Settings', icon: TbAdjustments }
    ]
  },
  {
    label: 'Configuration',
    items: [
      { label: 'AWS accounts', icon: FaAws },
      { label: 'Git connections', icon: LuGitBranch },
      { label: 'Runners', icon: BiServer },
      { label: 'Domains', icon: TbWorldWww },
      { label: 'Secrets', icon: LuLock },
      { label: 'Parameters', icon: LuSettings2 },
      { label: 'Third-party providers', icon: TbPuzzle },
      { label: 'AI settings', icon: TbSettings }
    ]
  },
  {
    label: 'Organization',
    items: [
      { label: 'Members', icon: BiGroup },
      { label: 'API keys', icon: BiKey },
      { label: 'Audit log', icon: LuScrollText }
    ]
  }
];

/**
 * The navigation's page of a window: the deepest of its breadcrumbs the navigation knows. Breadcrumbs that start with a
 * project are a page of that project, so `acme-shop / production / Settings` is Projects and not Security's Settings.
 */
export const findPage = (crumbs: string[]): { section?: string; label: string } => {
  const starts = [...NAV_TOP, ...NAV_SECTIONS, ...NAV_SECTIONS.flatMap(({ items }) => items)];
  if (!starts.some(({ label }) => label === crumbs[0])) return { label: 'Projects' };
  for (const name of crumbs.toReversed()) {
    if (NAV_TOP.some(({ label }) => label === name)) return { label: name };
    const section = NAV_SECTIONS.find(({ items }) => items.some(({ label }) => label === name));
    if (section) return { section: section.label, label: name };
  }
  return { label: 'Projects' };
};

/** The tabs of a stage's page and of each kind of resource's page, in the Console's order. */
export const PAGE_TABS = {
  stage: ['Overview', 'Activity', 'Costs', 'Configuration', 'Diagram', 'Settings'],
  function: ['Overview', 'Invoke', 'Logs', 'Metrics', 'Environment', 'Settings', 'Outputs', 'AWS'],
  container: ['Overview', 'Tasks', 'Logs', 'Metrics', 'Environment', 'Shell', 'Settings', 'Outputs', 'AWS'],
  bucket: ['Overview', 'Objects', 'Metrics', 'Settings', 'Outputs', 'AWS'],
  table: ['Overview', 'Items', 'Metrics', 'Settings', 'Outputs', 'AWS'],
  userPool: ['Overview', 'Users', 'Metrics', 'Settings', 'Outputs', 'AWS'],
  database: ['Overview', 'Backups', 'Queries', 'Logs', 'Metrics', 'Settings', 'Outputs', 'AWS']
};
