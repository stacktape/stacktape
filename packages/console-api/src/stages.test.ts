import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyStage, inferStageNameKind, isProductionStageName, stageTypeForAutomaticActions } from './stages.js';

describe('isProductionStageName', () => {
  test('recognizes the canonical production names case-insensitively', () => {
    for (const name of ['prod', 'production', 'prd', 'live', 'PROD', 'Production', 'PRD', 'Live']) {
      assert.equal(isProductionStageName(name), true, name);
    }
  });

  test('recognizes segmented variants', () => {
    for (const name of ['prod-eu', 'eu-prod', 'client-a-prod', 'prod_us_east_1', 'prod-blue', 'live-eu']) {
      assert.equal(isProductionStageName(name), true, name);
    }
  });

  test('a production word followed directly by a number is production', () => {
    for (const name of ['prod2', 'production2', 'live1', 'prd01', 'prod2-eu', 'eu-live3']) {
      assert.equal(isProductionStageName(name), true, name);
    }
    for (const name of ['prod2-test', 'staging2-live', 'dev1-prod', 'pr42', '2prod', 'prod-2']) {
      assert.equal(isProductionStageName(name), name === 'prod-2', name);
    }
  });

  test('rehearsal environments with production tokens are vetoed', () => {
    for (const name of ['pre-prod', 'preprod', 'non-prod', 'nonprod', 'prod-test', 'staging-live', 'dev-prod-copy']) {
      assert.equal(isProductionStageName(name), false, name);
    }
  });

  test('pull-request, feature, end-to-end and CI stages are never production', () => {
    for (const name of ['pr-prod', 'prod-pr-12', 'feature-live', 'feat-prod', 'e2e-prod', 'ci-live', 'prod-ci']) {
      assert.equal(isProductionStageName(name), false, name);
    }
  });

  test('ordinary non-production names do not match', () => {
    for (const name of ['dev', 'staging', 'main', 'master', 'feature-x', 'livedemo', 'reproduction', 'pr-123', '']) {
      assert.equal(isProductionStageName(name), false, name);
    }
  });
});

describe('inferStageNameKind', () => {
  test('tells production, non-production and names that say neither apart', () => {
    const cases: Array<[string, ReturnType<typeof inferStageNameKind>]> = [
      ['prod', 'production'],
      ['prod-eu', 'production'],
      ['live2', 'production'],
      ['dev', 'non-production'],
      ['staging', 'non-production'],
      ['pre-prod', 'unknown'],
      ['prod-ci', 'unknown'],
      ['staging-live', 'unknown'],
      ['pr-123', 'non-production'],
      ['pr42', 'non-production'],
      ['feature-login', 'non-production'],
      ['feat-x', 'non-production'],
      ['e2e', 'non-production'],
      ['ci', 'non-production'],
      ['preview-7', 'non-production'],
      ['main', 'unknown'],
      ['acme', 'unknown'],
      ['master', 'unknown'],
      ['livedemo', 'unknown'],
      ['', 'unknown']
    ];
    for (const [name, kind] of cases) assert.equal(inferStageNameKind(name), kind, name);
  });
});

describe('classifyStage', () => {
  test('the config wins over the Console, and the Console over the name', () => {
    assert.deepEqual(
      classifyStage({ stageName: 'dev', explicitStageType: 'non-production', consoleStageType: 'production' }),
      { isProduction: false, source: 'explicit' }
    );
    assert.deepEqual(classifyStage({ stageName: 'main', consoleStageType: 'production' }), {
      isProduction: true,
      source: 'console'
    });
    assert.deepEqual(classifyStage({ stageName: 'prod', consoleStageType: 'non-production' }), {
      isProduction: false,
      source: 'console'
    });
    assert.deepEqual(classifyStage({ stageName: 'prod', consoleStageType: null }), {
      isProduction: true,
      source: 'inferred'
    });
  });

  test('explicit stage type always wins over the name', () => {
    assert.deepEqual(classifyStage({ stageName: 'weird-name', explicitStageType: 'production' }), {
      isProduction: true,
      source: 'explicit'
    });
    assert.deepEqual(classifyStage({ stageName: 'prod', explicitStageType: 'non-production' }), {
      isProduction: false,
      source: 'explicit'
    });
  });

  test('falls back to inference when no explicit type is declared', () => {
    assert.deepEqual(classifyStage({ stageName: 'prod-eu' }), { isProduction: true, source: 'inferred' });
    assert.deepEqual(classifyStage({ stageName: 'staging', explicitStageType: null }), {
      isProduction: false,
      source: 'inferred'
    });
  });
});

describe('stageTypeForAutomaticActions', () => {
  test('a name that says nothing counts as production, unlike classifyStage', () => {
    for (const stageName of ['main', 'acme', 'pre-prod', 'prod-ci']) {
      assert.deepEqual(stageTypeForAutomaticActions({ stageName }), { type: 'production', source: 'unknown-name' });
      assert.equal(classifyStage({ stageName }).isProduction, false, stageName);
    }
  });

  test('a name with non-production words only is non-production', () => {
    for (const stageName of ['dev', 'staging', 'pr-42', 'preview-feature-x']) {
      assert.deepEqual(stageTypeForAutomaticActions({ stageName }), { type: 'non-production', source: 'name' });
    }
    assert.deepEqual(stageTypeForAutomaticActions({ stageName: 'prod-eu' }), { type: 'production', source: 'name' });
  });

  test('the config wins over the Console, and the Console over the name', () => {
    assert.deepEqual(
      stageTypeForAutomaticActions({
        stageName: 'main',
        explicitStageType: 'non-production',
        consoleStageType: 'production'
      }),
      { type: 'non-production', source: 'explicit' }
    );
    assert.deepEqual(stageTypeForAutomaticActions({ stageName: 'dev', consoleStageType: 'production' }), {
      type: 'production',
      source: 'console'
    });
    assert.deepEqual(stageTypeForAutomaticActions({ stageName: 'main', consoleStageType: 'non-production' }), {
      type: 'non-production',
      source: 'console'
    });
  });
});
