import { expect, it } from 'bun:test';
import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';
import { REGIONS } from './RegionPicker';

it('offers every region Stacktape deploys to', () => {
  expect(REGIONS.map((region) => region.id).toSorted()).toEqual([...SUPPORTED_AWS_REGIONS].toSorted());
});
