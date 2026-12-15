import { z } from 'zod';

/**
 * The savings check of `stacktape cost`. The CLI reads the stage with the user's own AWS credentials and sends what the
 * rules read; the rules run in the Console API, which stores nothing of it. The format of the input and the answer is
 * `@stacktape/cost/rules-contract`; the Console fails to compile when it and these schemas drift apart.
 *
 * The input is strict: a field it does not list is refused, so nothing more can leave the user's machine unnoticed.
 * The answer tolerates fields a newer Console adds.
 */

// ---------------------------------------------------------------------------------------------------------------
// The input

/** More than one CloudFormation stack can hold, so no real stage reaches it. */
const MAX_RESOURCES = 2_000;

const name = z.string().min(1).max(255);
const identifier = z.string().min(1).max(1_000);
const sentence = z.string().max(1_000);
const when = z.iso.datetime();
const amount = z.number().min(0);
const architecture = z.enum(['x86_64', 'arm64']);
const list = <Item extends z.ZodType>(item: Item) => z.array(item).max(MAX_RESOURCES);
/** A record with at most `max` entries. */
const table = <Value extends z.ZodType>(value: Value, max: number) =>
  z
    .record(z.string().max(1_000), value)
    .refine((entries) => Object.keys(entries).length <= max, `At most ${max} entries.`);

const serviceSchema = z.strictObject({
  resourceName: name,
  resourceType: name,
  serviceArn: identifier,
  capacity: z.enum(['fargate', 'fargate-spot', 'ec2']),
  cpuVcpu: amount.nullable(),
  memoryMiB: amount.nullable(),
  containerCpuUnits: amount.nullable(),
  architecture,
  desiredCount: amount,
  autoscaling: z.boolean(),
  minCount: amount.nullable(),
  deploymentController: z.enum(['ecs', 'code-deploy', 'other']),
  daemon: z.boolean(),
  createdAt: when,
  sizeSince: when.nullable(),
  ec2: z.strictObject({ instances: list(z.strictObject({ instanceType: name, count: amount })) }).optional()
});

const databaseSchema = z.strictObject({
  resourceName: name,
  engineType: name,
  kind: z.enum(['rds', 'aurora', 'aurora-serverless-v2']),
  deletionProtection: z.boolean(),
  auroraStorage: z.enum(['standard', 'io-optimized']).nullable(),
  cannotStop: sentence.nullable(),
  serverlessV2: z.strictObject({ minAcu: amount, maxAcu: amount }).optional(),
  instances: list(
    z.strictObject({
      identifier: name,
      instanceClass: name,
      role: z.enum(['standalone', 'writer', 'reader', 'replica']),
      multiAz: z.boolean(),
      classSince: when.nullable(),
      storage: z.strictObject({ gib: amount, type: name }).nullable(),
      smallerClasses: z
        .array(
          z.strictObject({
            instanceClass: name,
            orderable: z.boolean(),
            ebsBaseline: z.strictObject({ throughputMBps: amount, iops: amount }).nullable()
          })
        )
        .max(20)
        .optional()
    })
  )
});

export const stageSavingsInputSchema = z.strictObject({
  awsAccountId: z.string().regex(/^\d{12}$/),
  region: z.string().min(1).max(40),
  stackName: name,
  stackId: identifier,
  projectName: name,
  stage: name,
  deploymentVersion: name.nullable(),
  stackCreatedAt: when,
  lastInfrastructureChangeAt: when,
  stageType: z.strictObject({
    type: z.enum(['production', 'non-production']),
    source: z.enum(['explicit', 'console', 'name', 'unknown-name', 'unreadable', 'marked'])
  }),
  preview: z.boolean(),
  sleepConfigured: z.boolean(),
  existingSleep: z.strictObject({ awakeShare: z.number().min(0).max(1).nullable(), whenIdle: z.boolean() }).optional(),
  backgroundWork: list(name),
  entryPointGaps: list(sentence),
  connections: z
    .strictObject({ connectTo: table(list(z.string().max(1_000)), MAX_RESOURCES), keepAwake: list(name) })
    .nullable(),
  containerServices: list(serviceSchema),
  databases: list(databaseSchema),
  natGateways: list(z.strictObject({ natGatewayId: name, createdAt: when, managedByStacktape: z.boolean() })),
  natInstances: list(z.strictObject({ instanceType: name })),
  bastions: list(z.strictObject({ resourceName: name, instanceTypes: list(name) })),
  loadBalancers: list(
    z.strictObject({
      resourceName: name.optional(),
      resourceType: name.optional(),
      arn: identifier,
      metricDimension: name,
      kind: z.enum(['application', 'network']),
      createdAt: when
    })
  ),
  httpApis: list(z.strictObject({ resourceName: name, apiId: name, createdAt: when.nullable() })),
  functions: list(z.strictObject({ resourceName: name, resourceType: name, functionName: name, architecture })),
  logGroups: list(
    z.strictObject({
      logGroupName: identifier,
      resourceName: name.optional(),
      retentionConfigPath: z
        .array(z.union([name, z.number().int().min(0)]))
        .max(20)
        .optional(),
      retentionDays: amount.nullable(),
      storedBytes: amount,
      logClass: z.enum(['standard', 'infrequent-access'])
    })
  ),
  takenAt: when,
  windowDays: z.number().int().min(1).max(90),
  /** Hourly values by `<subject>|<metric>`; null where CloudWatch had none. */
  metrics: table(
    z.strictObject({
      periodSeconds: z.number().int().min(60),
      start: when,
      values: z.array(z.number().nullable()).max(90 * 24)
    }),
    10 * MAX_RESOURCES
  ),
  /** AWS list prices of the region by product name. */
  prices: table(
    z.strictObject({
      unitPriceUsd: amount,
      unit: z.string().max(100),
      vcpu: amount.optional(),
      memoryGib: amount.optional()
    }),
    MAX_RESOURCES
  ),
  priced: z.strictObject({
    lines: z
      .array(
        z.strictObject({
          id: identifier,
          label: sentence,
          quantityPerMonth: amount,
          unitPriceUsd: amount,
          billsWithZeroTraffic: z.boolean(),
          sleepShare: z.number().min(0).max(1).optional()
        })
      )
      .max(10 * MAX_RESOURCES),
    missingLineIds: z.array(identifier).max(10 * MAX_RESOURCES)
  })
});
export type StageSavingsParams = z.infer<typeof stageSavingsInputSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Findings: the format of `@stacktape/cost/findings`

type ConfigValue = string | number | boolean | null | ConfigValue[] | { [property: string]: ConfigValue };
const configValueSchema: z.ZodType<ConfigValue> = z.lazy(() =>
  z.union([
    z.string().max(2000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(configValueSchema).max(100),
    z.record(z.string().max(200), configValueSchema)
  ])
);

/** `absent` takes the option's default; `present` with `null` is a value someone wrote. */
const configValueStateSchema = z.union([
  z.object({ state: z.literal('absent') }),
  z.object({ state: z.literal('present'), value: configValueSchema })
]);

/** From the config root; a number indexes an array. */
const configPathSchema = z
  .array(z.union([z.string().max(200), z.number().int().min(0)]))
  .min(1)
  .max(20);

export const configEditSchema = z.object({
  resourceName: z.string().max(200).optional(),
  path: configPathSchema,
  /** The precondition: the edit applies only while the current value matches one of these. */
  expect: z.array(configValueStateSchema).min(1).max(10),
  set: configValueStateSchema,
  stageScoped: z.boolean()
});

/**
 * Evidence holds allowlisted scalars only: numbers, booleans and short strings. Describe responses can contain
 * environment values and secrets, so a rule never copies one into a fact; this limit keeps a mistake from storing a long
 * value.
 */
export const evidenceSchema = z.object({
  windowDays: z.number().min(0).max(400),
  coverage: z.number().min(0).max(1),
  facts: z
    .record(z.string().max(80), z.union([z.number(), z.boolean(), z.string().max(120)]))
    .refine((facts) => Object.keys(facts).length <= 40, 'A suggestion can include up to 40 facts.'),
  summary: z.string().max(500)
});

const lineIdSchema = z.string().min(1).max(200);
export const costLineSchema = z.object({
  id: lineIdSchema,
  resourceName: z.string().max(200).optional(),
  label: z.string().max(300),
  productName: z.string().max(200),
  unit: z.string().max(40),
  quantityPerMonth: z.number().finite().min(0),
  unitPriceUsd: z.number().finite().min(0),
  billsWithZeroTraffic: z.boolean()
});

export const costEffectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scale-quantity'), lineId: lineIdSchema, factor: z.number().finite().min(0) }),
  z.object({
    kind: z.literal('set-unit-price'),
    lineId: lineIdSchema,
    unitPriceUsd: z.number().finite().min(0),
    productName: z.string().max(200)
  }),
  z.object({ kind: z.literal('remove-line'), lineId: lineIdSchema }),
  z.object({ kind: z.literal('add-line'), line: costLineSchema })
]);

/** The most a finding without a priced saving can save (`SavingUpTo`); never an estimate and never in a total. */
export const savingUpToSchema = z.discriminatedUnion('basis', [
  z.object({ basis: z.literal('list-price'), monthlyUsd: z.number().finite().min(0) }),
  z.object({ basis: z.literal('aws-stated-maximum'), percent: z.number().finite().min(0).max(100) })
]);

const findingBaseSchema = z.object({
  ruleId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  ruleVersion: z.number().int().min(1),
  key: z.string().min(1).max(600),
  awsAccountId: z.string().regex(/^\d{12}$/),
  region: z.string().min(1).max(40),
  stackName: z.string().min(1).max(200),
  stackId: z.string().min(1).max(400),
  projectName: z.string().min(1).max(200),
  stage: z.string().min(1).max(200),
  deploymentVersion: z.string().max(200).nullable(),
  resourceName: z.string().max(200).optional(),
  resourceType: z.string().max(100).optional(),
  physicalResourceId: z.string().max(600).optional(),
  title: z.string().min(1).max(300),
  evidence: evidenceSchema,
  risk: z.enum(['none', 'non-production', 'needs-approval']),
  warnings: z.array(z.string().max(300)).max(10),
  alternativeGroup: z.string().max(200).optional(),
  savingUpTo: savingUpToSchema.optional()
});

/** An investigation offers no edit and no figure; anything else it carries is dropped. */
const investigateFindingSchema = findingBaseSchema.extend({
  kind: z.literal('investigate'),
  monthlySavingUsd: z.null()
});

export const findingSchema = z.discriminatedUnion('kind', [
  findingBaseSchema.extend({
    kind: z.literal('change'),
    monthlySavingUsd: z.number().finite().nullable(),
    edits: z.array(configEditSchema).max(10),
    // Kept, so a stage's findings can be priced together (`@stacktape/cost/scenario`).
    effects: z.array(costEffectSchema).max(50)
  }),
  investigateFindingSchema
]);

// ---------------------------------------------------------------------------------------------------------------
// The answer

export const stageSavingsAnswerSchema = z.object({
  proposed: z
    .array(
      z.object({
        finding: findingSchema,
        alongside: z
          .array(z.object({ path: configPathSchema, value: configValueSchema }))
          .max(10)
          .optional(),
        otherwise: investigateFindingSchema.optional()
      })
    )
    .max(10 * MAX_RESOURCES),
  tooLittleHistory: z
    .array(
      z.object({
        ruleId: z.string().min(1).max(80),
        label: z.string().min(1).max(200),
        minimumDays: z.number().min(0),
        observedDays: z.number().min(0),
        resourceName: z.string().max(255).optional()
      })
    )
    .max(10 * MAX_RESOURCES)
});
export type StageSavingsResponse = z.infer<typeof stageSavingsAnswerSchema>;
