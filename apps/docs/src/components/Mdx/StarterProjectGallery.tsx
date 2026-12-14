import { useMemo, useState } from 'react';
import { BiCheck, BiCopy, BiLogoGithub } from 'react-icons/bi';
import { LuPackage, LuSearch, LuX } from 'react-icons/lu';
import clsx from 'clsx';
import { colors } from '@/styles/variables';
import { publicStarterProjects, type StarterProject } from '@/utils/starter-projects';
import { Img as Image } from '@/components/Img';
import { GridList } from '@stacktape/ui-react/grid-list';
import { IconButton } from '@stacktape/ui-react/icon-button';
import { trackCopiedCode } from '@/utils/analytics';

type Project = StarterProject;

const hasAny = (values: string[], candidates: string[]) => values.some((v) => candidates.includes(v));

const categories: { key: string; label: string; match: (p: Project) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  {
    key: 'web',
    label: 'Web & Frontend',
    match: (p) => p.isWebsite || p.isSpaWebsite || p.isStaticWebsite || p.isServerSideRenderedWebsite
  },
  {
    key: 'api',
    label: 'APIs',
    match: (p) => p.isRestApi || hasAny(p.tags, ['GraphQL', 'Websocket API'])
  },
  {
    key: 'ai',
    label: 'AI & Agents',
    match: (p) =>
      hasAny(p.tags, ['AI', 'AgentCore', 'Machine learning', 'Tensorflow']) ||
      ['gpu-inference-api', 's3files-model-inference-api'].includes(p.starterProjectId)
  },
  {
    key: 'databases',
    label: 'Databases',
    match: (p) =>
      hasAny(p.usedResourceTypes, [
        'relational-database',
        'dynamo-db-table',
        'mongo-db-atlas-cluster',
        'redis',
        'open-search-domain'
      ])
  },
  {
    key: 'event-driven',
    label: 'Event-driven',
    match: (p) =>
      hasAny(p.tags, ['Event-Driven', 'Kinesis', 'SNS', 'Step Functions']) ||
      hasAny(p.usedResourceTypes, ['sqs-queue', 'sns-topic', 'event-bus', 'state-machine', 'kinesis-stream'])
  },
  {
    key: 'containers',
    label: 'Containers & self-hosted',
    match: (p) =>
      p.projectType === 'docker' ||
      hasAny(p.usedResourceTypes, ['multi-container-workload', 'web-service', 'private-service', 'worker-service'])
  }
];

const matchesQuery = (p: Project, query: string) => {
  if (!query) return true;
  const haystack = [p.name, p.description, p.starterProjectId, p.projectType, ...p.tags, ...p.usedResourceTypes]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
};

// The chosen category is a piece of grey label tape (global.css), drawn behind the label so the focus ring stays whole.
const chipClassName = (active: boolean) => clsx('stp-filter-chip', active && 'is-active');

// The command is the same on every card but for its ID, so each card shows it the same way: the command on one line
// (on a narrow card, broken before `--starter-id`), the ID, the part a reader compares, on its own line below it.
function CopyCommand({ starterId }: { starterId: string }) {
  const [copied, setCopied] = useState(false);
  const command = `npx stacktape init --starter-id ${starterId}`;
  return (
    <div className="stp-starter-command">
      <code>
        <span>
          <span>npx stacktape init</span> <span>--starter-id</span>
        </span>{' '}
        <span className="stp-starter-command__id">{starterId}</span>
      </code>
      <IconButton
        className="copy-button"
        label={copied ? 'Command copied' : 'Copy command'}
        icon={copied ? <BiCheck size={16} /> : <BiCopy size={16} />}
        onClick={async (event) => {
          await navigator.clipboard.writeText(command);
          trackCopiedCode(command, event.currentTarget);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      />
    </div>
  );
}

function StarterCard({ project }: { project: Project }) {
  const [iconOk, setIconOk] = useState(true);
  return (
    <div className="stp-box flex flex-col h-full py-[16px] px-[18px]">
      <div className="flex items-center gap-[11px] mb-[8px]">
        {iconOk ? (
          <Image
            src={`/starter-project-icons/${project.icon}`}
            width={26}
            height={26}
            // `!important` is required: the global `.mdx-content img` rule forces `width: 100%`,
            // which otherwise blows the icon up to the full card width.
            className="!p-0 shrink-0 !w-[26px] !h-[26px] object-contain"
            alt={`${project.name} icon`}
            onError={() => setIconOk(false)}
          />
        ) : (
          <span className="w-[26px] h-[26px] shrink-0 flex items-center justify-center text-brand [background:var(--docs-well)]">
            <LuPackage size={15} />
          </span>
        )}
        <h3 className="flex-1 text-[1rem] font-semibold tracking-[-0.015em] leading-[1.25] m-0">{project.name}</h3>
        <a
          href={project.githubLink}
          target="_blank"
          rel="noreferrer"
          aria-label={`${project.name} on GitHub`}
          className="flex shrink-0 items-center gap-[5px] text-[0.8rem] text-fc-light no-underline hover:text-[var(--brand-text)]"
        >
          <BiLogoGithub size={16} />
          GitHub
        </a>
      </div>

      <p className="text-fc-lighter text-[0.88rem] leading-[1.5] mt-0 mr-0 mb-[12px] ml-0 [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden">
        {project.description.replace(/\s+/g, ' ').trim()}
      </p>

      <div className="flex flex-wrap gap-[6px] mb-[16px]">
        {project.tags.slice(0, 5).map((tag) => (
          <span
            key={tag}
            className="text-[0.72rem] font-medium text-fc-light py-[2px] px-[8px] [background:var(--docs-well)]"
          >
            {tag}
          </span>
        ))}
      </div>

      <CopyCommand starterId={project.starterProjectId} />
    </div>
  );
}

export function StarterProjectGallery() {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');

  const visibleCategories = useMemo(
    () => categories.filter((c) => c.key === 'all' || publicStarterProjects.some((p) => c.match(p))),
    []
  );

  const filtered = useMemo(() => {
    const category = categories.find((c) => c.key === activeCategory) ?? categories[0];
    return publicStarterProjects.filter((p) => category.match(p) && matchesQuery(p, query));
  }, [query, activeCategory]);

  return (
    <div className="stp-wide mt-[24px]">
      <div className="flex flex-col gap-[14px] mb-[22px]">
        <label className="stp-input-box flex items-center gap-[10px] px-[14px] h-[44px]">
          <LuSearch size={18} color={colors.quiet} className="shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search starter projects"
            placeholder="Search by name, stack or service (e.g. postgres, next.js, redis)"
            className="flex-1 bg-transparent border-none outline-none text-fc-primary text-[0.92rem] placeholder:text-fc-light"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              className="flex items-center shrink-0 p-0 bg-transparent border-none cursor-pointer text-fc-light"
            >
              <LuX size={18} />
            </button>
          )}
        </label>

        <div className="flex flex-wrap gap-[8px]">
          {visibleCategories.map((category) => (
            <button
              key={category.key}
              type="button"
              aria-pressed={category.key === activeCategory}
              onClick={() => setActiveCategory(category.key)}
              className={chipClassName(category.key === activeCategory)}
            >
              {category.label}
            </button>
          ))}
        </div>
      </div>

      <p className="text-fc-light text-[0.85rem] mt-0 mr-0 mb-[14px] ml-0">
        Showing {filtered.length} of {publicStarterProjects.length} starter projects
      </p>

      {filtered.length > 0 ? (
        <GridList
          minItemWidth="320px"
          className="gap-[14px] max-[870px]:![grid-template-columns:1fr_1fr] max-[650px]:block max-[650px]:w-full max-[650px]:[&>div]:mb-[14px]"
        >
          {filtered.map((project) => (
            <StarterCard key={project.starterProjectId} project={project} />
          ))}
        </GridList>
      ) : (
        <div className="stp-box py-[40px] px-[20px] text-center text-fc-lighter">
          <p className="mt-0 mr-0 mb-[12px] ml-0">No starter projects match your filters.</p>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setActiveCategory('all');
            }}
            className={chipClassName(false)}
          >
            Clear filters
          </button>
        </div>
      )}
    </div>
  );
}
