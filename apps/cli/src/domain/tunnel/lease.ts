import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
  type AttributeValue,
  type DynamoDBClient
} from '@aws-sdk/client-dynamodb';
import { isLeaseLive, LEASE_DURATION_MS, LEASE_KEY, type TunnelLease } from './protocol';

/**
 * Which session serves a tunnel endpoint. The ingress reads this item for every request and queues the request for the
 * session it names; with no live lease it answers with the offline page. A session renews its lease every
 * `LEASE_RENEW_MS`, so the lease of a session that crashed ends within `LEASE_DURATION_MS`.
 *
 * Every write is conditional, so two sessions never both hold the lease: taking a free or expired lease, renewing one's
 * own, and releasing one's own. Only a take-over overwrites another session's live lease; the replaced session learns it
 * from its next renewal, or earlier from a request queued for the new session (see the client).
 *
 * Times are AWS time (`now`), not the laptop's clock, which may drift: the ingress compares them with its own clock.
 */
export type LeaseIdentity = { session: string; label: string };

export type AcquireResult = { acquired: true; lease: TunnelLease } | { acquired: false; holder: TunnelLease };

const isConditionFailure = (error: unknown) =>
  error instanceof ConditionalCheckFailedException ||
  (error as { name?: string }).name === 'ConditionalCheckFailedException';

const toLease = (item: Record<string, AttributeValue> | undefined): TunnelLease | undefined =>
  item?.session?.S && item.exp?.N
    ? {
        session: item.session.S,
        label: item.label?.S ?? 'another session',
        since: Number(item.since?.N ?? 0),
        expiresAt: Number(item.exp.N)
      }
    : undefined;

export const createLeaseStore = ({
  dynamo,
  tableName,
  now
}: {
  dynamo: DynamoDBClient;
  tableName: string;
  /** AWS time in milliseconds. */
  now: () => number;
}) => {
  const key = { pk: { S: LEASE_KEY } };
  const read = async (): Promise<TunnelLease | undefined> =>
    toLease((await dynamo.send(new GetItemCommand({ TableName: tableName, Key: key, ConsistentRead: true }))).Item);

  const item = (identity: LeaseIdentity, since: number, expiresAt: number) => ({
    ...key,
    session: { S: identity.session },
    label: { S: identity.label },
    since: { N: `${since}` },
    exp: { N: `${expiresAt}` },
    // DynamoDB removes a lease a day after a crashed session left it; the ingress ignores it as soon as it expires.
    ttl: { N: `${Math.floor(expiresAt / 1000) + 86_400}` }
  });

  return {
    read,
    /** Takes the lease when it is free or expired, or with `takeOver` from a live session. */
    acquire: async ({ identity, takeOver }: { identity: LeaseIdentity; takeOver: boolean }): Promise<AcquireResult> => {
      // A first request, so that `trackAwsClock` knows AWS time before the conditional write compares with it.
      await read();
      for (let attempt = 0; attempt < 3; attempt++) {
        const at = now();
        const lease: TunnelLease = { ...identity, since: at, expiresAt: at + LEASE_DURATION_MS };
        try {
          await dynamo.send(
            new PutItemCommand({
              TableName: tableName,
              Item: item(identity, lease.since, lease.expiresAt),
              ...(takeOver
                ? {}
                : {
                    ConditionExpression: 'attribute_not_exists(pk) OR exp < :now OR #session = :session',
                    ExpressionAttributeNames: { '#session': 'session' },
                    ExpressionAttributeValues: { ':now': { N: `${at}` }, ':session': { S: identity.session } }
                  })
            })
          );
          return { acquired: true, lease };
        } catch (error) {
          if (!isConditionFailure(error)) throw error;
          const holder = await read();
          // The holder released or lost it between the write and the read: try again.
          if (isLeaseLive(holder, now())) return { acquired: false, holder };
        }
      }
      throw new Error('The tunnel lease changed hands several times in a row while this session tried to take it.');
    },
    /**
     * Extends this session's lease. `lost` when another session holds it now (a take-over); a lease of this session that
     * expired meanwhile (a laptop that slept) is taken back when nobody else took it.
     */
    renew: async (
      identity: LeaseIdentity,
      since: number
    ): Promise<{ lost: false } | { lost: true; holder?: TunnelLease }> => {
      const at = now();
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: tableName,
            Item: item(identity, since, at + LEASE_DURATION_MS),
            ConditionExpression: '#session = :session OR attribute_not_exists(pk) OR exp < :now',
            ExpressionAttributeNames: { '#session': 'session' },
            ExpressionAttributeValues: { ':now': { N: `${at}` }, ':session': { S: identity.session } }
          })
        );
        return { lost: false };
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
        return { lost: true, holder: await read().catch(() => undefined) };
      }
    },
    /** Gives up this session's lease, so the ingress shows the offline page at once. Another session's lease stays. */
    release: async (identity: LeaseIdentity) => {
      try {
        await dynamo.send(
          new DeleteItemCommand({
            TableName: tableName,
            Key: key,
            ConditionExpression: '#session = :session',
            ExpressionAttributeNames: { '#session': 'session' },
            ExpressionAttributeValues: { ':session': { S: identity.session } }
          })
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },
    /** Shortens a lease without removing it: used by tests to simulate a session that stopped renewing. */
    expire: async (identity: LeaseIdentity) => {
      await dynamo.send(
        new UpdateItemCommand({
          TableName: tableName,
          Key: key,
          UpdateExpression: 'SET exp = :past',
          ConditionExpression: '#session = :session',
          ExpressionAttributeNames: { '#session': 'session' },
          ExpressionAttributeValues: { ':past': { N: `${now() - 1}` }, ':session': { S: identity.session } }
        })
      );
    }
  };
};

export type LeaseStore = ReturnType<typeof createLeaseStore>;

/**
 * AWS time, from the `Date` header of the client's responses: a laptop clock that is off by a minute would otherwise
 * write leases that the ingress sees as expired, or alive for a minute after a crash. The header has whole seconds, so
 * the offset is kept to the nearest second. The first measurement sets it; later ones change it only when it moves by
 * more than a second.
 */
export const trackAwsClock = (client: { middlewareStack: DynamoDBClient['middlewareStack'] }) => {
  let offsetMs = 0;
  let measuredOnce = false;
  client.middlewareStack.add(
    (next) => async (args) => {
      const sentAt = Date.now();
      const result = await next(args);
      const date = (result.response as { headers?: Record<string, string> } | undefined)?.headers?.date;
      const serverMs = date ? Date.parse(date) : Number.NaN;
      if (Number.isFinite(serverMs)) {
        const measured = serverMs + 500 - (sentAt + Date.now()) / 2;
        if (!measuredOnce || Math.abs(measured - offsetMs) > 1000) offsetMs = Math.round(measured / 1000) * 1000;
        measuredOnce = true;
      }
      return result;
    },
    { step: 'deserialize', name: 'stacktapeTunnelAwsClock', override: true }
  );
  return { now: () => Date.now() + offsetMs, offsetMs: () => offsetMs };
};
