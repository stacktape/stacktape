import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { sensitiveData } from './sensitive-data';

type Command = { constructor: { name: string }; input: Record<string, any> };

const awsError = (name: string) => Object.assign(new Error(name), { name });
const param = (name: string) => ({ ssmParameterName: `/stp/eu-west-1/app-dev/${name}`, value: `value-${name}` });

/**
 * SSM holds parameters by name. Each delete answers after a delay, so a resolver that returns without waiting for its
 * deletes leaves parameters behind, as a frozen Lambda would.
 */
describe('sensitiveData', () => {
  const stored = new Set<string>();
  let deleteError: Error | undefined;
  let stub: { mockRestore: () => void };

  beforeEach(() => {
    stored.clear();
    deleteError = undefined;
    stub = spyOn(SSMClient.prototype, 'send').mockImplementation((async (command: Command) => {
      switch (command.constructor.name) {
        case 'PutParameterCommand':
          stored.add(command.input.Name);
          return {};
        case 'AddTagsToResourceCommand':
          return {};
        case 'DeleteParametersCommand': {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (deleteError) throw deleteError;
          const names: string[] = command.input.Names;
          const deleted = names.filter((name) => stored.delete(name));
          return { DeletedParameters: deleted, InvalidParameters: names.filter((name) => !deleted.includes(name)) };
        }
        default:
          throw new Error(`Unexpected ${command.constructor.name}`);
      }
    }) as any);
  });

  afterEach(() => stub.mockRestore());

  test('a stack delete returns only after every parameter is deleted', async () => {
    const props = Array.from({ length: 12 }, (_, index) => param(`p${index}`));
    props.forEach(({ ssmParameterName }) => stored.add(ssmParameterName));

    await sensitiveData(props, undefined, 'Delete', 'stpservicecustomresource', {} as any, {} as any);

    expect([...stored]).toEqual([]);
  });

  test('a parameter that is already gone does not fail the stack delete', async () => {
    stored.add(param('kept').ssmParameterName);

    await sensitiveData([param('kept'), param('gone')], undefined, 'Delete', 'id', {} as any, {} as any);

    expect([...stored]).toEqual([]);
  });

  test('a delete SSM refuses fails the operation instead of reporting success', async () => {
    deleteError = awsError('AccessDeniedException');

    await expect(sensitiveData([param('a')], undefined, 'Delete', 'id', {} as any, {} as any)).rejects.toThrow(
      'AccessDeniedException'
    );
  });

  test('an update deletes the parameters it no longer has, and waits for them', async () => {
    const previous = [param('a'), param('removed')];
    previous.forEach(({ ssmParameterName }) => stored.add(ssmParameterName));

    await sensitiveData([param('a'), param('b')], previous, 'Update', 'id', {} as any, {} as any);

    expect([...stored].sort()).toEqual([param('a').ssmParameterName, param('b').ssmParameterName]);
  });
});
