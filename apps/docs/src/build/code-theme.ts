import type { ThemeRegistration } from 'shiki';
import { codeColors } from './code-colors';

const { text, property, punctuation, keyword, call, string, value, comment } = codeColors;

const rule = (foreground: string, scope: string[], fontStyle = '') => ({ scope, settings: { foreground, fontStyle } });

export const codeTheme: ThemeRegistration = {
  name: 'stacktape',
  type: 'dark',
  fg: text,
  bg: '#0c1010',
  settings: [
    { settings: { foreground: text, background: '#0c1010' } },
    rule(punctuation, [
      'punctuation',
      'meta.brace',
      'keyword.operator',
      'storage.type.function.arrow',
      'punctuation.definition.string.template'
    ]),
    rule(keyword, [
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
    rule(text, ['variable', 'variable.other', 'variable.parameter', 'meta.definition.variable', 'string.unquoted']),
    rule(property, [
      'meta.object-literal.key',
      'variable.other.property',
      'variable.object.property',
      'support.type.property-name',
      'entity.other.attribute-name',
      'entity.name.tag.yaml',
      'keyword.other.definition.ini'
    ]),
    rule(call, [
      'entity.name.function',
      'support.function',
      'entity.name.type',
      'entity.name.class',
      'entity.other.inherited-class',
      'support.class',
      'support.type',
      'entity.name.command'
    ]),
    rule(string, [
      'string',
      'string.unquoted.plain.out.yaml',
      'string.unquoted.plain.in.yaml',
      'punctuation.definition.string'
    ]),
    rule(value, [
      'constant.numeric',
      'constant.language',
      'constant.character.escape',
      'constant.other',
      'keyword.other.unit'
    ]),
    rule(comment, ['comment', 'punctuation.definition.comment'], 'italic')
  ]
};
