/**
 * Keeps functions serving while CloudFormation replaces a shared chunk layer.
 *
 * CloudFormation updates a function in two steps: first its layers, then, about six seconds later, its code. In
 * between, execution environments start with the old code and the new layer. Chunk names change with their content, so
 * the old code would import files the new layer does not have. The layer a release deploys through CloudFormation
 * therefore also holds the chunks of the layer it replaces. They only add files: the release's own chunks win.
 */
import AdmZip from 'adm-zip';
import { LAMBDA_MAX_COMBINED_UNZIPPED_SIZE_BYTES } from '@stacktape/packaging/artifact/lambda-limits';
import type { SharedLayerContent } from './shared-layers';

const CHUNKS = 'nodejs/chunks/';
/** Layers 1 to 5 hold chunks. Layer 0 holds native dependencies, whose paths do not depend on their content. */
const isChunkLayer = (layerNumber: number) => layerNumber >= 1 && layerNumber <= 5;

/** A deployed function, with the content hash of each shared layer it runs now and will run after the release. */
export type SharedLayerUser = {
  functionLogicalName: string;
  deployed: Map<number, string>;
  next: Map<number, string>;
  /** The unzipped size of everything but the shared layers; of the package, the larger of the deployed and the next. */
  functionBytes: number;
};

/**
 * Which deployed layer content each layer of the release must also hold. Content a function runs from a layer it no
 * longer uses goes to the first chunk layer it still uses. A function left without chunk layers is not covered.
 */
export const planCarriedLayers = (users: SharedLayerUser[]): Map<number, SharedLayerContent[]> => {
  const plan = new Map<number, SharedLayerContent[]>();
  for (const { deployed, next } of users) {
    const firstChunkLayer = [...next.keys()].filter(isChunkLayer).sort((left, right) => left - right)[0];
    for (const [layerNumber, identity] of deployed) {
      if (!isChunkLayer(layerNumber) || next.get(layerNumber) === identity) continue;
      const target = next.has(layerNumber) ? layerNumber : firstChunkLayer;
      if (target === undefined) continue;
      const carried = plan.get(target) ?? [];
      if (!carried.some((content) => content.layerNumber === layerNumber && content.identity === identity)) {
        carried.push({ layerNumber, identity });
      }
      plan.set(target, carried);
    }
  }
  return plan;
};

export const unzippedBytes = (zip: AdmZip): number =>
  zip.getEntries().reduce((total, entry) => total + entry.header.size, 0);

/**
 * `layer` with every chunk of the `replaced` layers that no layer of the release has. A chunk can change and keep its
 * name, and move to another layer. Its old content must not hide the new one there, because Lambda lets the later of a
 * function's layers win.
 */
export const addReplacedChunks = ({
  layer,
  replaced,
  otherLayers
}: {
  layer: AdmZip;
  replaced: AdmZip[];
  otherLayers: AdmZip[];
}): AdmZip => {
  const merged = new AdmZip();
  const names = new Set<string>();
  const add = (entries: AdmZip.IZipEntry[]) => {
    for (const entry of entries) {
      if (entry.isDirectory || names.has(entry.entryName)) continue;
      names.add(entry.entryName);
      merged.addFile(entry.entryName, entry.getData());
    }
  };
  add(layer.getEntries());
  for (const zip of otherLayers) for (const { entryName } of zip.getEntries()) names.add(entryName);
  for (const zip of replaced) add(zip.getEntries().filter(({ entryName }) => entryName.startsWith(CHUNKS)));
  return merged;
};

/**
 * The layers that cannot hold the replaced chunks, because a function using them would exceed Lambda's unzipped size
 * limit and CloudFormation would fail the update.
 */
export const findLayersWithoutRoom = ({
  users,
  layerBytes,
  carryingLayers
}: {
  users: SharedLayerUser[];
  /** The unzipped size of each layer of the release, with the replaced chunks it would hold. */
  layerBytes: Map<number, number>;
  carryingLayers: Iterable<number>;
}): Set<number> => {
  const carrying = new Set(carryingLayers);
  const withoutRoom = new Set<number>();
  for (const { next, functionBytes } of users) {
    const total = [...next.keys()].reduce((sum, number) => sum + (layerBytes.get(number) ?? 0), functionBytes);
    if (total <= LAMBDA_MAX_COMBINED_UNZIPPED_SIZE_BYTES) continue;
    for (const layerNumber of next.keys()) if (carrying.has(layerNumber)) withoutRoom.add(layerNumber);
  }
  return withoutRoom;
};
