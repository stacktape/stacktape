import { describe, expect, test } from 'bun:test';
import { canonicalJson, samePayload } from './payload.js';

describe('samePayload', () => {
  test.each([
    ['whitespace does not matter', '{"a":1,"b":[1,2]}', '{ "a" : 1,\n "b": [ 1, 2 ] }'],
    ['key order does not matter', '{"a":1,"b":{"c":true,"d":null}}', '{"b":{"d":null,"c":true},"a":1}'],
    ['escapes compare by the decoded text', '{"name":"A\\u00e9"}', '{"name":"Aé"}'],
    ['a repeated key keeps its last value', '{"a":1,"a":2}', '{"a":2}'],
    ['big integers keep every digit', '{"id":9007199254740993}', '{"id":9007199254740993}'],
    ['top-level scalars', 'null', ' null '],
    ['invalid JSON compares by its exact text', 'not json', 'not json']
  ])('same: %s', (_, stored, sent) => {
    expect(samePayload(stored, sent)).toBe(true);
  });

  test.each([
    ['numbers beyond 2^53 that JSON.parse rounds to one value', '{"id":9007199254740992}', '{"id":9007199254740993}'],
    ['1 and 1.0', '{"n":1}', '{"n":1.0}'],
    ['1e3 and 1000', '{"n":1e3}', '{"n":1000}'],
    ['array order matters', '[1,2]', '[2,1]'],
    ['a missing key', '{"a":1}', '{"a":1,"b":null}'],
    ['invalid JSON with other whitespace', 'not json', 'not  json'],
    ['valid and invalid JSON', '{"a":1}', '{"a":1']
  ])('different: %s', (_, stored, sent) => {
    expect(samePayload(stored, sent)).toBe(false);
  });

  test('a run whose input AWS did not return is never the same', () => {
    expect(samePayload(undefined, 'null')).toBe(false);
    expect(samePayload(undefined, '{}')).toBe(false);
  });
});

describe('canonicalJson', () => {
  test('sorts keys, drops whitespace and keeps number text', () => {
    expect(canonicalJson('{ "b": [1.50, -0, 2E+3], "a": "x" }')).toBe('{"a":"x","b":[1.50,-0,2E+3]}');
  });

  test.each(['', '{', '{"a":}', '[1,]', '01', '+1', '.5', '{"a":1}x', "{'a':1}", '"\\x"', 'tru'])(
    'refuses invalid JSON %p',
    (text) => {
      expect(canonicalJson(text)).toBeUndefined();
    }
  );

  test('nesting too deep to read compares by text instead of throwing', () => {
    const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`;
    expect(() => canonicalJson(deep)).not.toThrow();
    expect(samePayload(deep, deep)).toBe(true);
  });
});
