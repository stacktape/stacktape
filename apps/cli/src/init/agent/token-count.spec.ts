import { describe, expect, it } from 'bun:test';
import { createTokenCounter } from './token-count';

const claudeMessage = (id: string, usage: Record<string, number>) =>
  JSON.stringify({ type: 'assistant', message: { id, content: [], usage } });

describe('createTokenCounter', () => {
  it('counts a Claude message once, however many lines it comes in', () => {
    const count = createTokenCounter('claude-code');
    const first = { input_tokens: 10, cache_creation_input_tokens: 9143, cache_read_input_tokens: 0, output_tokens: 7 };

    expect(count(claudeMessage('msg_1', first))).toBe(9160);
    expect(count(claudeMessage('msg_1', first))).toBeUndefined();
    // Its output grows while it is written, and only the growth is added.
    expect(count(claudeMessage('msg_1', { ...first, output_tokens: 27 }))).toBe(9180);
  });

  it('leaves out what is read again from the cache, and ends on the total of the result', () => {
    const count = createTokenCounter('claude-code');
    count(claudeMessage('msg_1', { input_tokens: 10, cache_creation_input_tokens: 9143, output_tokens: 7 }));

    expect(
      count(
        claudeMessage('msg_2', {
          input_tokens: 8,
          cache_creation_input_tokens: 409,
          cache_read_input_tokens: 9143,
          output_tokens: 3
        })
      )
    ).toBe(9580);
    expect(
      count(
        JSON.stringify({
          type: 'result',
          usage: {
            input_tokens: 18,
            cache_creation_input_tokens: 9552,
            cache_read_input_tokens: 9143,
            output_tokens: 408
          }
        })
      )
    ).toBe(9978);
  });

  it('counts Codex when a turn ends, without the cached part of its input', () => {
    const count = createTokenCounter('codex');
    const turn = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 30_000, cached_input_tokens: 24_000, output_tokens: 800 }
    });

    expect(count(JSON.stringify({ type: 'item.completed', item: {} }))).toBeUndefined();
    expect(count(turn)).toBe(6_800);
    expect(count(turn)).toBe(13_600);
  });

  it('says nothing when the output has no usage, so a zero is never shown', () => {
    const count = createTokenCounter('claude-code');

    expect(count('not json')).toBeUndefined();
    expect(count(JSON.stringify({ type: 'assistant', message: { id: 'msg_1', content: [] } }))).toBeUndefined();
    expect(count(JSON.stringify({ type: 'result', is_error: true }))).toBeUndefined();
  });
});
