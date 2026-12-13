import { z } from 'zod';
import { isProductionStageName, type StageType } from './stages.js';

const nonEmptyString = z.string().trim().min(1).max(200);
const nonEmptyStringList = z.array(nonEmptyString).min(1).max(100);

/**
 * Commands for which the CLI loads organization guardrails before doing the guarded work.
 * Read-only validation/preview commands stay available so a developer can diagnose a blocked deployment.
 */
export const GUARDRAIL_COMMANDS = [
  'deploy',
  'delete',
  'dev',
  'deployment-script:run',
  'script:run',
  'rollback',
  'cf:rollback'
] as const;

/**
 * The stages a guardrail stops deploys of. Absent means every stage, which is also what a CLI that does not know the
 * scope enforces.
 */
export const GUARDRAIL_SCOPES = ['EVERY_STAGE', 'PRODUCTION_STAGES'] as const;
export type GuardrailScope = (typeof GUARDRAIL_SCOPES)[number];
const scoped = { scope: z.enum(GUARDRAIL_SCOPES).optional() };

const booleanGuardrailPropertiesSchema = z.object({ enabled: z.boolean().optional() }).strict();

/**
 * Tolerant wire/storage schema. Optional properties preserve guardrails written by older Console versions; the
 * stricter input schema below prevents creating a guardrail that has no effect.
 */
export const guardrailDefinitionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stage-restriction'),
    properties: z.object({ allowedStages: nonEmptyStringList.optional() }).strict()
  }),
  z.object({
    type: z.literal('region-restriction'),
    ...scoped,
    properties: z.object({ allowedRegions: nonEmptyStringList.optional() }).strict()
  }),
  z.object({
    type: z.literal('command-restriction'),
    ...scoped,
    properties: z.object({ blockedCommands: nonEmptyStringList.optional() }).strict()
  }),
  z.object({
    type: z.literal('resource-type-restriction'),
    ...scoped,
    properties: z.object({ blockedResourceTypes: nonEmptyStringList.optional() }).strict()
  }),
  z.object({ type: z.literal('require-vpc-databases'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({ type: z.literal('require-deletion-protection'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({ type: z.literal('require-dead-letter-queue'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({
    type: z.literal('function-memory-limit'),
    ...scoped,
    properties: z.object({ maxMemoryMB: z.number().int().min(128).max(10_240).optional() }).strict()
  }),
  z.object({
    type: z.literal('function-timeout-limit'),
    ...scoped,
    properties: z.object({ maxTimeoutSeconds: z.number().int().min(1).max(900).optional() }).strict()
  }),
  z.object({
    type: z.literal('container-resource-limit'),
    ...scoped,
    properties: z
      .object({
        maxCpu: z.number().positive().max(192).optional(),
        maxMemoryMB: z.number().int().positive().max(786_432).optional()
      })
      .strict()
  }),
  z.object({
    type: z.literal('database-engine-restriction'),
    ...scoped,
    properties: z.object({ allowedEngines: nonEmptyStringList.optional() }).strict()
  }),
  z.object({
    type: z.literal('database-instance-restriction'),
    ...scoped,
    properties: z
      .object({
        allowedInstanceSizes: nonEmptyStringList.optional(),
        /** Older policies used a blocklist. Keep reading and enforcing it, but new Console forms use an allowlist. */
        blockedInstanceSizes: nonEmptyStringList.optional()
      })
      .strict()
  }),
  z.object({ type: z.literal('require-waf'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({ type: z.literal('require-custom-domain'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({
    type: z.literal('resource-count-limit'),
    ...scoped,
    properties: z.object({ maxResources: z.number().int().positive().max(10_000).optional() }).strict()
  }),
  z.object({
    type: z.literal('require-stack-termination-protection'),
    ...scoped,
    properties: booleanGuardrailPropertiesSchema
  }),
  z.object({ type: z.literal('require-data-backups'), ...scoped, properties: booleanGuardrailPropertiesSchema }),
  z.object({
    type: z.literal('require-multiple-container-instances'),
    ...scoped,
    properties: booleanGuardrailPropertiesSchema
  })
]);

export type GuardrailDefinition = z.infer<typeof guardrailDefinitionSchema>;
export type GuardrailType = GuardrailDefinition['type'];

/** Stage restriction names its stages itself, so it has no scope. */
export const guardrailScope = (guardrail: GuardrailDefinition): GuardrailScope =>
  ('scope' in guardrail && guardrail.scope) || 'EVERY_STAGE';

/**
 * Whether a guardrail that stops only production stages stops this one. The Console and the CLI both decide with this.
 *
 * A config that says `production` decides it, whether that is the config at hand or the one the stage last deployed:
 * a rollback or a delete without a config, or a deploy of a config that stopped saying so, is still held to it. Then
 * the type chosen in the Console decides, then the stage's name. A config that says `non-production` does not lift a
 * guardrail: guardrails bind the people who write that config.
 */
export const isProductionForGuardrails = ({
  stageName,
  configStageType,
  deployedStageType,
  consoleStageType
}: {
  stageName: string;
  configStageType?: StageType | null;
  /** What the config of the stage's last successful deploy said, as the Console recorded it. */
  deployedStageType?: StageType | null;
  consoleStageType?: StageType | null;
}): boolean =>
  configStageType === 'production' ||
  deployedStageType === 'production' ||
  (consoleStageType ? consoleStageType === 'production' : isProductionStageName(stageName));

/**
 * The name of each guardrail as people see it: on the Console's Guardrails page, on security findings, and in the CLI
 * error of a deploy the guardrail blocks, so all three say the same thing.
 */
export const GUARDRAIL_TITLES: Record<GuardrailType, string> = {
  'stage-restriction': 'Stage restriction',
  'region-restriction': 'Region restriction',
  'command-restriction': 'Command restriction',
  'resource-type-restriction': 'Blocked resource types',
  'require-vpc-databases': 'Keep SQL and OpenSearch private',
  'require-deletion-protection': 'Protect databases from deletion',
  'require-dead-letter-queue': 'Require dead-letter queue',
  'function-memory-limit': 'Function memory limit',
  'function-timeout-limit': 'Function timeout limit',
  'container-resource-limit': 'Container resource limit',
  'database-engine-restriction': 'Allowed database engines',
  'database-instance-restriction': 'Allowed database instance sizes',
  'require-waf': 'Require WAF on application load balancers',
  'require-custom-domain': 'Require custom domains',
  'resource-count-limit': 'Stacktape resource count limit',
  'require-stack-termination-protection': 'Protect stacks from deletion',
  'require-data-backups': 'Require recoverable data stores',
  'require-multiple-container-instances': 'Require two container instances'
};

const propertiesHaveConfiguredValue = (definition: GuardrailDefinition) => {
  const properties = definition.properties as Record<string, unknown>;
  return Object.values(properties).some((value) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false
  );
};

/** Canonical schema for newly created/replaced guardrails. */
export const guardrailDefinitionInputSchema = guardrailDefinitionSchema.superRefine((definition, context) => {
  if (!propertiesHaveConfiguredValue(definition)) {
    context.addIssue({
      code: 'custom',
      path: ['properties'],
      message: 'Configure at least one value before enabling this guardrail.'
    });
  }

  if (definition.type === 'command-restriction') {
    const invalidCommands =
      definition.properties.blockedCommands?.filter(
        (command) => !GUARDRAIL_COMMANDS.includes(command as (typeof GUARDRAIL_COMMANDS)[number])
      ) || [];
    if (invalidCommands.length) {
      context.addIssue({
        code: 'custom',
        path: ['properties', 'blockedCommands'],
        message: `Unsupported guarded commands: ${invalidCommands.join(', ')}.`
      });
    }
  }
});
