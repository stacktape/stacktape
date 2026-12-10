import assert from 'node:assert/strict';
import test from 'node:test';
import {
  guardrailDefinitionInputSchema,
  guardrailDefinitionSchema,
  guardrailScope,
  isProductionForGuardrails
} from './guardrails.js';

test('accepts the new recovery and availability guardrails', () => {
  for (const type of [
    'require-stack-termination-protection',
    'require-data-backups',
    'require-multiple-container-instances'
  ]) {
    assert.equal(guardrailDefinitionInputSchema.safeParse({ type, properties: { enabled: true } }).success, true, type);
  }
});

test('keeps structurally valid legacy no-op definitions readable but does not allow creating them', () => {
  const definition = { type: 'stage-restriction', properties: {} };
  assert.equal(guardrailDefinitionSchema.safeParse(definition).success, true);
  assert.equal(guardrailDefinitionInputSchema.safeParse(definition).success, false);
});

test('a guardrail applies to every stage unless it names production stages', () => {
  const stored = { type: 'require-waf', properties: { enabled: true } };
  assert.equal(guardrailScope(guardrailDefinitionSchema.parse(stored)), 'EVERY_STAGE');
  assert.equal(
    guardrailScope(guardrailDefinitionInputSchema.parse({ ...stored, scope: 'PRODUCTION_STAGES' })),
    'PRODUCTION_STAGES'
  );
  assert.equal(guardrailDefinitionSchema.safeParse({ ...stored, scope: 'SOME_STAGES' }).success, false);
});

test('a guardrail for production stages takes the Console or the name over a config that says otherwise', () => {
  assert.equal(isProductionForGuardrails({ stageName: 'production' }), true);
  assert.equal(isProductionForGuardrails({ stageName: 'production', configStageType: 'non-production' }), true);
  assert.equal(isProductionForGuardrails({ stageName: 'live', consoleStageType: 'non-production' }), false);
  assert.equal(
    isProductionForGuardrails({ stageName: 'acme', configStageType: 'non-production', consoleStageType: 'production' }),
    true
  );
  assert.equal(isProductionForGuardrails({ stageName: 'acme', configStageType: 'production' }), true);
  assert.equal(isProductionForGuardrails({ stageName: 'acme' }), false);
});

test('a stage whose last deploy said production stays one, whatever the config at hand says', () => {
  const deployed = { stageName: 'acme', deployedStageType: 'production' } as const;
  assert.equal(isProductionForGuardrails(deployed), true);
  assert.equal(isProductionForGuardrails({ ...deployed, configStageType: 'non-production' }), true);
  // As for the config at hand, a declaration of production is stronger than the Console's choice.
  assert.equal(isProductionForGuardrails({ ...deployed, consoleStageType: 'non-production' }), true);
  // A last deploy that said non-production lifts nothing.
  assert.equal(isProductionForGuardrails({ stageName: 'live', deployedStageType: 'non-production' }), true);
  assert.equal(
    isProductionForGuardrails({
      stageName: 'acme',
      deployedStageType: 'non-production',
      consoleStageType: 'production'
    }),
    true
  );
});

test('rejects command names the CLI cannot enforce', () => {
  const result = guardrailDefinitionInputSchema.safeParse({
    type: 'command-restriction',
    properties: { blockedCommands: ['preview-changes'] }
  });
  assert.equal(result.success, false);
});

test('supports the database instance allowlist while retaining the legacy blocklist', () => {
  assert.equal(
    guardrailDefinitionInputSchema.safeParse({
      type: 'database-instance-restriction',
      properties: { allowedInstanceSizes: ['db.t4g.medium'] }
    }).success,
    true
  );
  assert.equal(
    guardrailDefinitionSchema.safeParse({
      type: 'database-instance-restriction',
      properties: { blockedInstanceSizes: ['db.r5.4xlarge'] }
    }).success,
    true
  );
});
