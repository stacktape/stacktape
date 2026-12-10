import { bundledPriceSnapshot } from '@stacktape/pricing/bundled';
import type { PriceSnapshot } from '@stacktape/pricing/snapshot';

/**
 * Prices for cost estimates: AWS's list prices bundled with this CLI, read from AWS's public price files before each
 * release. Nothing is downloaded and nothing about the user is sent. The prices are as old as the CLI; every estimate
 * names their date (`snapshot.createdAt`).
 */
export type LoadedPriceSnapshot = { snapshot: PriceSnapshot };

/** The prices for this command, decoded once however many estimates it makes. */
export const loadPriceSnapshot = async (): Promise<LoadedPriceSnapshot> => ({ snapshot: bundledPriceSnapshot() });
