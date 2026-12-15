import type { ThemeRegistration } from 'shiki';

/**
 * Code in the brand's colours, on the graphite well every example sits in: teal for the language's own words, a warm
 * sand for strings, the orange of the resource icons for numbers, and what a config is read for, its classes and
 * property names, in the brightest greys and a light blue. Code stands upright, as on stacktape.com: only comments are
 * italic. Every colour has a contrast above 4.5:1 on the well, the comments' and the brackets' too.
 */
const TEXT = '#dce5e4';
const PROPERTY = '#c3cfce';
const PUNCTUATION = '#84918f';
const KEYWORD = '#4ec4c0';
const CALL = '#a3c9f2';
const STRING = '#e2bf8f';
const VALUE = '#f29b6b';
const COMMENT = '#7f8c8a';

const rule = (foreground: string, scope: string[], fontStyle = '') => ({ scope, settings: { foreground, fontStyle } });

export const codeTheme: ThemeRegistration = {
  name: 'stacktape',
  type: 'dark',
  fg: TEXT,
  bg: '#0c1010',
  settings: [
    { settings: { foreground: TEXT, background: '#0c1010' } },
    rule(PUNCTUATION, [
      'punctuation',
      'meta.brace',
      'keyword.operator',
      'storage.type.function.arrow',
      'punctuation.definition.string.template'
    ]),
    rule(KEYWORD, [
      'keyword.control',
      'keyword.other',
      'keyword.operator.new',
      'keyword.operator.expression',
      'storage',
      'variable.language',
      'support.type.primitive',
      'entity.name.tag',
      'constant.language.import-export-all'
    ]),
    rule(TEXT, ['variable', 'variable.other', 'variable.parameter', 'meta.definition.variable', 'string.unquoted']),
    rule(PROPERTY, [
      'meta.object-literal.key',
      'variable.other.property',
      'variable.object.property',
      'support.type.property-name',
      'entity.other.attribute-name',
      'entity.name.tag.yaml',
      'keyword.other.definition.ini'
    ]),
    rule(CALL, [
      'entity.name.function',
      'support.function',
      'entity.name.type',
      'entity.name.class',
      'entity.other.inherited-class',
      'support.class',
      'support.type',
      'entity.name.command'
    ]),
    rule(STRING, [
      'string',
      'string.unquoted.plain.out.yaml',
      'string.unquoted.plain.in.yaml',
      'punctuation.definition.string'
    ]),
    rule(VALUE, [
      'constant.numeric',
      'constant.language',
      'constant.character.escape',
      'constant.other',
      'keyword.other.unit'
    ]),
    rule(COMMENT, ['comment', 'punctuation.definition.comment'], 'italic')
  ]
};
