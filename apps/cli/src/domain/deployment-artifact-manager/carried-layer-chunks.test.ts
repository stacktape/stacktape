import { describe, expect, test } from 'bun:test';
import AdmZip from 'adm-zip';
import {
  addReplacedChunks,
  findLayersWithoutRoom,
  planCarriedLayers,
  type SharedLayerUser
} from './carried-layer-chunks';

const MB = 1024 * 1024;
const user = (deployed: Record<number, string>, next: Record<number, string>, functionBytes = MB): SharedLayerUser => {
  const layers = (record: Record<number, string>) =>
    new Map(Object.entries(record).map(([layerNumber, identity]) => [Number(layerNumber), identity]));
  return { functionLogicalName: 'Api', deployed: layers(deployed), next: layers(next), functionBytes };
};
const plan = (...users: SharedLayerUser[]) => Object.fromEntries(planCarriedLayers(users));
const zip = (files: Record<string, string>) => {
  const archive = new AdmZip();
  for (const [name, value] of Object.entries(files)) archive.addFile(name, Buffer.from(value));
  return archive;
};

describe('which replaced layers a release keeps available', () => {
  test('each different content its functions run now, once', () => {
    expect(plan(user({ 1: 'a' }, { 1: 'c' }), user({ 1: 'a' }, { 1: 'c' }), user({ 1: 'b' }, { 1: 'c' }))).toEqual({
      1: [
        { layerNumber: 1, identity: 'a' },
        { layerNumber: 1, identity: 'b' }
      ]
    });
  });

  test('nothing when the content stays, the function had no layer, or only native dependencies changed', () => {
    expect(
      plan(user({ 1: 'a' }, { 1: 'a' }), user({}, { 1: 'a' }), user({ 0: 'n', 1: 'a' }, { 0: 'm', 1: 'a' }))
    ).toEqual({});
  });

  test('a layer the function stops using goes to one it still uses', () => {
    expect(plan(user({ 1: 'a', 2: 'b' }, { 0: 'n', 1: 'a' }))).toEqual({ 1: [{ layerNumber: 2, identity: 'b' }] });
    expect(plan(user({ 1: 'a' }, { 0: 'n' }))).toEqual({});
  });
});

test('the merged layer adds only chunks no layer of the release has', () => {
  const merged = addReplacedChunks({
    layer: zip({
      'nodejs/package.json': 'new',
      'nodejs/chunks/chunk-same.js': 'new',
      'nodejs/chunks/chunk-new.js': 'new'
    }),
    replaced: [
      zip({
        'nodejs/package.json': 'old',
        'nodejs/chunks/chunk-same.js': 'old',
        'nodejs/chunks/chunk-moved.js': 'old',
        'nodejs/chunks/chunk-old.js': 'old'
      }),
      zip({ 'nodejs/chunks/chunk-older.js': 'older' })
    ],
    // Changed and moved here: its old content would hide the new one from functions that use both layers.
    otherLayers: [zip({ 'nodejs/chunks/chunk-moved.js': 'new' })]
  });
  const files = merged.getEntries().map((entry) => [entry.entryName, entry.getData().toString()]);
  expect(Object.fromEntries(files)).toEqual({
    'nodejs/package.json': 'new',
    'nodejs/chunks/chunk-same.js': 'new',
    'nodejs/chunks/chunk-new.js': 'new',
    'nodejs/chunks/chunk-old.js': 'old',
    'nodejs/chunks/chunk-older.js': 'older'
  });
});

test('a layer stays exact when one of its functions would exceed the unzipped size limit', () => {
  const find = (functionBytes: number) => [
    ...findLayersWithoutRoom({
      users: [user({ 1: 'a' }, { 1: 'b', 2: 'c' }, functionBytes), user({ 3: 'a' }, { 3: 'b' })],
      layerBytes: new Map([
        [1, 60 * MB],
        [2, 40 * MB],
        [3, 60 * MB]
      ]),
      carryingLayers: [1, 3]
    })
  ];
  expect(find(150 * MB)).toEqual([]);
  expect(find(151 * MB)).toEqual([1]);
});
