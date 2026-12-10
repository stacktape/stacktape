import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { serializeTemplateForPath } from './serialize';

const template = {
  AWSTemplateFormatVersion: '2010-09-09',
  Resources: { Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'no' } } }
};

describe('stacktape synth --out', () => {
  for (const path of ['template.json', './out/Template.JSON']) {
    test(`writes JSON to ${path}`, () => {
      const written = serializeTemplateForPath(path, template);
      expect(JSON.parse(written)).toEqual(template);
    });
  }

  for (const path of ['compiled-template.yaml', 'template.yml', 'template', 'json']) {
    test(`writes YAML to ${path}`, () => {
      const written = serializeTemplateForPath(path, template);
      expect(written.trimStart().startsWith('{')).toBe(false);
      expect(parse(written)).toEqual(template);
    });
  }
});
