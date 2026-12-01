import { describe, expect, test } from 'bun:test';
import { awsPriceListSource, priceListQuery } from './price-source';

/** A Price List API item as AWS returns it (eu-west-1, 1 Dec 2026). */
const item = (usagetype: string, price: string, extra: Record<string, string> = {}, unit = 'Hrs') =>
  JSON.stringify({
    product: { attributes: { usagetype, ...extra } },
    publicationDate: '2026-11-30T18:27:28Z',
    terms: { OnDemand: { a: { priceDimensions: { b: { unit, beginRange: '0', pricePerUnit: { USD: price } } } } } }
  });

const pricing = (byService: Record<string, string[]>, calls: string[] = []) => ({
  send: async (command: { input: { ServiceCode: string } }) => {
    calls.push(command.input.ServiceCode);
    if (command.input.ServiceCode === 'Denied') throw Object.assign(new Error('no'), { name: 'AccessDeniedException' });
    return { PriceList: byService[command.input.ServiceCode] ?? [] };
  }
});

describe('awsPriceListSource', () => {
  test('picks the Linux x86 Fargate rate, not Windows or ARM', async () => {
    const source = awsPriceListSource(
      pricing({
        AmazonECS: [
          item('EU-Fargate-Windows-vCPU-Hours:perCPU', '0.046552'),
          item('EU-Fargate-ARM-vCPU-Hours:perCPU', '0.03238'),
          item('EU-Fargate-vCPU-Hours:perCPU', '0.04048')
        ]
      }) as any
    );
    expect(await source.getPrices(['ECS-cpu-AMD64-Linux'], 'eu-west-1')).toEqual({
      'ECS-cpu-AMD64-Linux': { 'eu-west-1': { unit: 'Hrs', pricePerUnit: '0.04048', currency: 'USD' } }
    });
    expect(source.pricesAsOf()).toBe('2026-11-30T18:27:28Z');
  });

  test('picks the plain NAT gateway, not the regional one, and keeps instance sizes', async () => {
    const source = awsPriceListSource(
      pricing({
        AmazonEC2: [
          item('EU-RegionalNatGateway-Hours', '0.048', { operation: 'RegionalNatGateway' }),
          item('EU-NatGateway-Hours', '0.048', { operation: 'NatGateway' })
        ],
        AmazonRDS: [
          item('EU-UnusedBox:db.t4g.micro', '0.017', { vcpu: '2', memory: '1 GiB' }),
          item('EU-InstanceUsage:db.t4g.micro', '0.017', { vcpu: '2', memory: '1 GiB' })
        ]
      }) as any
    );
    const prices = await source.getPrices(['VPC-nat-gateway', 'RDS-instance-db.t4g.micro-postgres'], 'eu-west-1');
    expect(prices['VPC-nat-gateway']?.['eu-west-1']?.pricePerUnit).toBe('0.048');
    expect(prices['RDS-instance-db.t4g.micro-postgres']?.['eu-west-1']?.ADDITIONAL_METADATA).toEqual({
      vCpu: '2',
      memory: '1 GiB'
    });
  });

  test('an unknown product is skipped without a call, and a refused call is reported', async () => {
    const calls: string[] = [];
    const source = awsPriceListSource(pricing({}, calls) as any);
    expect(await source.getPrices(['Something-else'], 'eu-west-1')).toEqual({});
    expect(calls).toEqual([]);
    expect(priceListQuery('RDS-instance-db.t4g.micro-oracle-ee')).toBeNull();

    const denied = awsPriceListSource({
      send: async () => {
        throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
      }
    } as any);
    expect(await denied.getPrices(['EC2-public-ip'], 'eu-west-1')).toEqual({});
    expect(denied.problem()).toContain('AccessDeniedException');
  });
});
