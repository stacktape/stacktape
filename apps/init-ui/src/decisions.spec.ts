import { describe, expect, it } from 'bun:test';
import { STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';
import { uncertaintySchema } from '@stacktape/config-inference/facts/uncertainty';
import { consequenceRank, DECISION_COPY, keptDependencyLabel } from './decisions';

/**
 * Pulls the closed set of kinds straight out of the schema, so this file cannot drift from it.
 * Adding a decision kind without adding its copy fails here rather than reaching a user as a blank
 * row — which is the coupling the whole typed-decision design depends on.
 */
const KINDS = [
  ...uncertaintySchema.options.map((option) => option.shape.kind.value as string),
  // Not a question the scan raises: the session offers it where it saves money.
  STAGE_SLEEP_DECISION
];

describe('every decision a user can see has house copy', () => {
  it('covers the whole vocabulary', () => {
    expect(KINDS.filter((kind) => !Object.hasOwn(DECISION_COPY, kind))).toEqual([]);
  });

  it('has no copy for a kind that does not exist', () => {
    // The other direction: dead copy is a sign the vocabulary moved and this file did not.
    expect(Object.keys(DECISION_COPY).filter((kind) => !KINDS.includes(kind))).toEqual([]);
  });
});

describe('the copy itself', () => {
  for (const kind of KINDS) {
    it(`${kind} states what was done and what it means`, () => {
      const copy = DECISION_COPY[kind]!;
      const summary = copy.summary({}, 'accept');
      const detail = copy.detail({}, 'accept');

      // A summary is a statement about their project, not a label.
      expect(summary.length).toBeGreaterThan(8);
      // And it always justifies itself: a decision with no consequence explained is one the user
      // cannot evaluate, which is the whole reason for showing it rather than hiding it.
      // The start command is the exception: its value is on the row and says it all.
      if (kind !== 'command-unknown') expect(detail.length).toBeGreaterThan(30);
      expect(detail).not.toBe(summary);
    });

    it(`${kind} labels its alternatives without jargon`, () => {
      const copy = DECISION_COPY[kind]!;
      const label = copy.option('accept', {});

      expect(label.length).toBeGreaterThan(0);
    });
  }

  it('never uses the words a Heroku developer would have to look up', () => {
    // Not exhaustive, and not a substitute for reading it. It catches the drift that happens when
    // someone who knows AWS writes the next line of copy without noticing who it is for.
    const forbidden = [
      'availability zone',
      'ephemeral',
      'provisioned',
      'IOPS',
      'instance class',
      'VPC',
      'subnet',
      'IAM'
    ];

    for (const [kind, copy] of Object.entries(DECISION_COPY)) {
      const rendered = [
        copy.summary({}, 'accept'),
        copy.detail({}, 'accept'),
        copy.option('accept', {}),
        copy.consequence?.('accept', {}) ?? ''
      ]
        .join(' ')
        .toLowerCase();

      for (const word of forbidden) {
        expect(`${kind}: ${rendered}`).not.toContain(word.toLowerCase());
      }
    }
  });

  it('does not present an infrastructure declaration as proof of live data', () => {
    const copy = DECISION_COPY['external-database-disposition']!;
    const parameters = { provider: 'aws', basis: 'deployment-manifest', dependencyKind: 'postgres' };

    expect(copy.summary(parameters, 'point-at-existing')).toContain('declared');
    expect(copy.detail(parameters, 'point-at-existing')).toContain("can't show if it already exists");
    expect(copy.detail(parameters, 'point-at-existing')).not.toContain('has your data');
  });

  it('calls a newly created event resource separate and empty', () => {
    const copy = DECISION_COPY['external-database-disposition']!;
    const parameters = {
      dependencyKind: 'queue',
      provider: 'aws',
      basis: 'deployment-manifest'
    };

    expect(copy.summary(parameters, 'create-new')).toBe('Creating a new queue on AWS');
    expect(copy.consequence?.('create-new', parameters)).toBe(
      'Stacktape creates a separate, empty queue on AWS. No data is copied.'
    );
  });
});

const kept = (parameters: Record<string, unknown>, chosen = 'point-at-existing') =>
  keptDependencyLabel({ kind: 'external-database-disposition', chosen, parameters });

describe('what the app keeps where it is', () => {
  it('names a kept dependency by its provider, for the list of what the deploy does not create', () => {
    expect(kept({ dependencyKind: 'postgres', provider: 'neon' })).toBe('Neon database');
    expect(kept({ dependencyKind: 'redis', provider: 'upstash' })).toBe('Upstash cache');
    expect(kept({ dependencyKind: 'postgres', provider: 'self-hosted' })).toBe('Existing database');
    expect(kept({ dependencyKind: 'postgres' })).toBe('Existing database');
  });

  it('is nothing when a new one is created, or for another decision', () => {
    expect(kept({ dependencyKind: 'postgres', provider: 'neon' }, 'create-new')).toBeUndefined();
    expect(keptDependencyLabel({ kind: 'database-engine', chosen: 'postgres', parameters: {} })).toBeUndefined();
  });
});

describe('the order decisions are read in', () => {
  it('ranks every kind, with what changes the list of resources before how one is built', () => {
    for (const kind of KINDS) expect(consequenceRank(kind)).toBeLessThan(consequenceRank('a kind nobody wrote'));
    expect(consequenceRank('service-deployment-intent')).toBeLessThan(consequenceRank('dockerfile-ownership'));
  });
});

describe('"Sleep when unused"', () => {
  it('says what it stops in this app', () => {
    const copy = DECISION_COPY[STAGE_SLEEP_DECISION]!;
    expect(copy.label({})).toBe('Sleep when unused');
    expect([copy.option('off', {}), copy.option('on', {})]).toEqual(['Off', 'On']);
    expect(copy.detail({ databases: 1 }, 'off')).toBe(
      'On non-production stages, your containers and database go to sleep after 30 minutes without requests. The next request wakes them in about 5–6 minutes. AWS still charges for things like database storage, load balancers, and resources that stay running.'
    );
    expect(copy.detail({ databases: 0, minutes: 45 }, 'on')).toBe(
      'On non-production stages, your containers go to sleep after 45 minutes without requests. The next request wakes them in about 2 minutes. AWS still charges for things like database storage, load balancers, and resources that stay running.'
    );
    expect(copy.detail({ databases: 2 }, 'off')).toContain('your containers and databases go to sleep');
  });

  it('says what a visitor sees when the site is not among what sleeps', () => {
    expect(DECISION_COPY[STAGE_SLEEP_DECISION]!.detail({ databases: 1, hasSeparateSite: true }, 'on')).toBe(
      "On non-production stages, your containers and database go to sleep after 30 minutes without API requests. The site keeps loading. The next API request starts waking them, and API calls fail for about 5–6 minutes until they're ready. AWS still charges for things like database storage, load balancers, and resources that stay running."
    );
  });
});
