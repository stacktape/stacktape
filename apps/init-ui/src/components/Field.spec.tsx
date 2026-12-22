import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { Field, type FieldProps } from './Field';

const SOURCE = join(import.meta.dir, '..');

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name) ? [path] : [];
  });

/** What `Field` hands to `TextField`. Not rendered: `bun test` would load ui-react's copy of React beside this one. */
const propsOf = (props: FieldProps) => (Field(props) as ReactElement<Record<string, unknown>>).props;

/** The source without its comments, which may name what the code must not do. */
const withoutComments = (text: string) => text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');

describe('Field', () => {
  it('conceals a value in a text field, never a password field, and asks browsers and password managers for nothing', () => {
    const props = propsOf({ 'aria-label': 'Secret access key', isConcealed: true, onChange: () => {}, value: 'x' });
    expect(props).toMatchObject({
      type: 'text',
      className: 'w-concealed',
      autoComplete: 'off',
      autoCorrect: 'off',
      autoCapitalize: 'off',
      spellCheck: false,
      'data-1p-ignore': true,
      'data-lpignore': 'true',
      'data-bwignore': true,
      'data-form-type': 'other'
    });
  });

  it('keeps what the caller sets that is not about browser offers: the phone keyboard and the label', () => {
    const props = propsOf({ inputMode: 'email', label: 'Email', onChange: () => {}, value: '' });
    expect(props).toMatchObject({ inputMode: 'email', label: 'Email', type: 'text', autoComplete: 'off' });
    expect(props.className).toBeUndefined();
  });

  it('is the only way the wizard renders a text field, and nothing renders a password field', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SOURCE)) {
      const text = withoutComments(readFileSync(file, 'utf8'));
      const name = file.slice(SOURCE.length + 1);
      if (name !== 'components/Field.tsx' && text.includes("from '@stacktape/ui-react/text-field'")) {
        offenders.push(`${name}: imports TextField instead of Field`);
      }
      if (/type[=:]\s*\{?\s*["']password["']|\?\s*'text'\s*:\s*'password'/.test(text)) {
        offenders.push(`${name}: renders a password field`);
      }
      for (const [, , attributes] of text.matchAll(/<(input|textarea)\b([^>]*)>/g)) {
        if (!/type="(radio|checkbox)"|NO_BROWSER_OFFERS/.test(attributes ?? '')) {
          offenders.push(`${name}: an <input> or <textarea> without NO_BROWSER_OFFERS`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
