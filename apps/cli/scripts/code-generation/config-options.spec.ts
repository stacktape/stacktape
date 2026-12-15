import { describe, expect, test } from 'bun:test';
import { analyzeConfigOptions, getConfigOptions } from './config-options';

/** The error after a change of one file of the model or its classes, or undefined when the change is fine. */
const problemAfter = (fileName: string, search: string, replacement: string): string | undefined => {
  let replaced = false;
  try {
    analyzeConfigOptions((path, text) => {
      if (!path.endsWith(`/${fileName}`) || !text.includes(search)) return text;
      replaced = true;
      return text.replace(search, replacement);
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    // A test that changes nothing would pass for the wrong reason.
    expect(replaced).toBe(true);
  }
  return undefined;
};

describe('every configuration option has a class', () => {
  test('finds options at every depth of the model', () => {
    const { classMap, objectMap } = getConfigOptions();

    expect(objectMap['StacktapeConfig.scripts']).toEqual({
      '*': ['LocalScript', 'BastionScript', 'LocalScriptWithBastionTunneling']
    });
    expect(classMap.HttpApiIntegration).toEqual({ type: 'http-api-gateway', properties: ['HttpApiIntegrationProps'] });
    expect(objectMap.HttpApiIntegrationProps).toEqual({
      httpApiGatewayName: ['@reference'],
      authorizer: ['CognitoAuthorizer', 'LambdaAuthorizer', 'IamAuthorizer']
    });
    // One type, two classes: the position decides.
    expect(objectMap.LambdaFunctionProps?.packaging).toContain('JsBundleLambdaPackaging');
    expect(objectMap.WorkerServiceProps?.packaging).toContain('JsBundleImagePackaging');
  });

  test('says which option has no class, where it is accepted and what to add', () => {
    const problem = problemAfter(
      'events.ts',
      'export type WebSocketAuthorizer = ',
      `/** #### Check a token. */
export interface WebSocketTokenAuthorizer { type: 'token'; properties: WebSocketLambdaAuthorizerProps; }
export type WebSocketAuthorizer = WebSocketTokenAuthorizer | `
    );

    expect(problem).toContain("accepts `type: 'token'` (WebSocketTokenAuthorizer in packages/config/src/events.ts)");
    expect(problem).toContain('.events.properties.authorizer`');
    expect(problem).toContain(
      "export class WebSocketTokenAuthorizer extends optionClass<Events.WebSocketTokenAuthorizer>()('token') {}"
    );
  });

  test('asks for an interface when an option is described inline', () => {
    const problem = problemAfter(
      'events.ts',
      'export type WebSocketAuthorizer = ',
      "export type WebSocketAuthorizer = { type: 'anonymous' } | "
    );
    expect(problem).toContain("accepts `type: 'anonymous'`, described by an inline type");
  });

  test('leaves out objects with their own fields next to `type`', () => {
    expect(
      problemAfter(
        'events.ts',
        'export type WebSocketAuthorizer = ',
        "export type WebSocketAuthorizer = { type: 'anonymous'; note: boolean } | "
      )
    ).toBeUndefined();
  });

  test('reports a resource without a class', () => {
    const problem = problemAfter('sqs-queues.ts', "type: 'sqs-queue';", "type: 'sqs-queue-next';");
    expect(problem).toContain("The resource `type: 'sqs-queue-next'` has no class.");
    expect(problem).toContain('SqsQueue stands for an option nothing in StacktapeConfig accepts.');
  });

  test('reports a class whose option was removed', () => {
    const problem = problemAfter(
      'events.ts',
      'export type WebSocketAuthorizer = WebSocketIamAuthorizer | ',
      'export type WebSocketAuthorizer = '
    );
    expect(problem).toContain('WebSocketIamAuthorizer stands for an option nothing in StacktapeConfig accepts.');
  });

  test('reports a property that reads like a reference and is not declared as one', () => {
    const problem = problemAfter(
      'events.ts',
      'export interface WebSocketLambdaAuthorizerProps {',
      'export interface WebSocketLambdaAuthorizerProps {\n  /** #### Name of the `function` resource to call first. */\n  firstFunction?: string;'
    );
    expect(problem).toContain(
      'WebSocketLambdaAuthorizerProps.firstFunction) reads like the name of a resource or script'
    );
    expect(problem).toContain('add `firstFunction` to REFERENCE_TARGETS');
  });
});
