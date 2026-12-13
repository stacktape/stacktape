import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { cli, deletionProtectedResources, secretCommand, setCliCommand, stackCommand } from './deploy-commands';

beforeEach(() => setCliCommand('stacktape'));

describe('commands typed the way init was started', () => {
  afterEach(() => setCliCommand('stacktape'));

  it('prints every command with the program that started init', () => {
    setCliCommand('npx stacktape');
    expect(cli('init')).toBe('npx stacktape init');
    expect(secretCommand('API_KEY', 'eu-west-1')).toBe('npx stacktape secret set API_KEY --region eu-west-1');
    expect(
      stackCommand('delete', { configPath: 'stacktape.yml', projectName: 'api', stage: 'dev', region: 'eu-west-1' })
    ).toBe('npx stacktape delete --config stacktape.yml --project api --stage dev --region eu-west-1');
  });
});

describe('stackCommand', () => {
  it('makes every stack target explicit for deploy and delete', () => {
    const target = {
      configPath: 'stacktape.yml',
      projectName: 'orders-api',
      stage: 'dev',
      region: 'eu-west-1'
    };

    expect(stackCommand('deploy', target)).toBe(
      'stacktape deploy --config stacktape.yml --project orders-api --stage dev --region eu-west-1'
    );
    expect(stackCommand('delete', target)).toBe(
      'stacktape delete --config stacktape.yml --project orders-api --stage dev --region eu-west-1'
    );
  });

  it('quotes a generated config path that contains spaces', () => {
    expect(
      stackCommand('delete', {
        configPath: 'generated config/stacktape.yml',
        projectName: 'orders-api',
        stage: 'dev',
        region: 'eu-west-1'
      })
    ).toContain('--config "generated config/stacktape.yml"');
  });

  it('names the AWS account the wizard was started with, so a delete cannot reach another account', () => {
    expect(
      stackCommand('stack recover', {
        configPath: 'stacktape.yml',
        projectName: 'orders-api',
        stage: 'dev',
        region: 'eu-west-1',
        awsAccount: 'development'
      })
    ).toBe(
      'stacktape stack recover --config stacktape.yml --project orders-api --stage dev --region eu-west-1 --aws-account development'
    );
  });
});

describe('secretCommand', () => {
  it('builds a command that prompts for the value', () => {
    expect(secretCommand('rmq_url', 'eu-west-1')).toBe('stacktape secret set rmq_url --region eu-west-1');
    // The account the wizard was started with, kept in one argument even when its name has spaces.
    expect(secretCommand('rmq_url', 'eu-west-1', 'Development Account')).toBe(
      'stacktape secret set rmq_url --region eu-west-1 --aws-account "Development Account"'
    );
  });
});

describe('deletionProtectedResources', () => {
  const resources = {
    db: { type: 'relational-database', properties: { deletionProtection: true } },
    cache: { type: 'redis-cluster', properties: {} },
    oldDb: { type: 'relational-database', properties: { deletionProtection: false } },
    mainDb: { type: 'relational-database', properties: { deletionProtection: 'production' } },
    api: { type: 'web-service', properties: {} }
  };

  it('names only the resources that delete would refuse on that stage', () => {
    expect(deletionProtectedResources(resources, 'dev')).toEqual(['db']);
    expect(deletionProtectedResources(resources, 'pr-12')).toEqual(['db']);
    expect(deletionProtectedResources(resources, 'production')).toEqual(['db', 'mainDb']);
    // A name that says neither counts as production, as in the CLI.
    expect(deletionProtectedResources(resources, 'main')).toEqual(['db', 'mainDb']);
  });
});
