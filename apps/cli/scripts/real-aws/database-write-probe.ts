/**
 * Writes one row every 200 ms to a database and logs every attempt, so the longest pause in writes and any lost write
 * can be read from the log afterwards. The database resize canary runs it as a child process next to the resize.
 *
 * Usage: bun database-write-probe.ts <postgres|mysql> <host> <log file>
 * The password is read from STP_PROBE_PASSWORD; user and database are Stacktape's defaults.
 *
 * On SIGTERM it reconnects if needed and logs `final rows=<n>`: the number of rows in the table. Every `ok` line is a
 * write the database acknowledged, so the two must be equal.
 */
import { Resolver, lookup } from 'node:dns/promises';
import { appendFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import pg from 'pg';

const [engine, host, logFile] = process.argv.slice(2);
const password = process.env.STP_PROBE_PASSWORD ?? '';
const USER = 'db_master_user';
const DATABASE = 'defdb';
const INTERVAL_MS = 200;
const TIMEOUT_MS = 3000;

const resolver = new Resolver({ timeout: 1500, tries: 1 });
resolver.setServers(['1.1.1.1', '8.8.8.8']);

/** Asks a public resolver on every connect, so a local DNS cache neither hides nor stretches a switch. */
const resolveHost = async () => {
  try {
    return (await resolver.resolve4(host))[0];
  } catch {
    return (await lookup(host, { family: 4 })).address;
  }
};

type Connection = { insert: () => Promise<void>; count: () => Promise<number>; end: () => Promise<void> };

const connectPostgres = async (address: string): Promise<Connection> => {
  const client = new pg.Client({
    host: address,
    port: 5432,
    user: USER,
    password,
    database: DATABASE,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: TIMEOUT_MS,
    query_timeout: TIMEOUT_MS,
    statement_timeout: TIMEOUT_MS,
    keepAlive: true
  });
  client.on('error', () => {});
  await client.connect();
  await client.query('CREATE TABLE IF NOT EXISTS stp_probe (id bigserial PRIMARY KEY, t timestamptz NOT NULL)');
  return {
    insert: async () => {
      await client.query('INSERT INTO stp_probe (t) VALUES (now())');
    },
    count: async () => (await client.query('SELECT count(*)::int AS n FROM stp_probe')).rows[0].n as number,
    end: () => client.end()
  };
};

const connectMysql = async (address: string): Promise<Connection> => {
  const connection = await mysql.createConnection({
    host: address,
    port: 3306,
    user: USER,
    password,
    database: DATABASE,
    ssl: { rejectUnauthorized: false },
    connectTimeout: TIMEOUT_MS
  });
  connection.on('error', () => {});
  await connection.query(
    'CREATE TABLE IF NOT EXISTS stp_probe (id BIGINT AUTO_INCREMENT PRIMARY KEY, t TIMESTAMP(3) NOT NULL)'
  );
  return {
    insert: async () => {
      await connection.query({ sql: 'INSERT INTO stp_probe (t) VALUES (NOW(3))', timeout: TIMEOUT_MS });
    },
    count: async () => {
      const [rows] = await connection.query({ sql: 'SELECT COUNT(*) AS n FROM stp_probe', timeout: TIMEOUT_MS });
      return Number((rows as { n: number }[])[0].n);
    },
    end: () => connection.end()
  };
};

const log = (status: string, startedAt: number, detail = '') =>
  appendFileSync(logFile, `${new Date().toISOString()} ${status} ${Date.now() - startedAt}ms ${detail}\n`);

let connection: Connection | undefined;
let address = '';
const signals = { stop: false };
process.on('SIGTERM', () => {
  signals.stop = true;
});
process.on('SIGINT', () => {
  signals.stop = true;
});

const drop = async () => {
  const old = connection;
  connection = undefined;
  await old?.end().catch(() => {});
};

const withTimeout = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error('probe timeout')), TIMEOUT_MS + 1000))
  ]);

const tick = async () => {
  const startedAt = Date.now();
  try {
    if (!connection) {
      address = await resolveHost();
      connection = await withTimeout(engine === 'mysql' ? connectMysql(address) : connectPostgres(address));
    }
    await withTimeout(connection.insert());
    log('ok', startedAt, address);
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    log('err', startedAt, `${address} ${String(code ?? '')} ${String(message).replace(/\s+/g, ' ').slice(0, 90)}`);
    await drop();
  }
};

const main = async () => {
  while (!signals.stop) {
    const startedAt = Date.now();
    await tick();
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, INTERVAL_MS - (Date.now() - startedAt))));
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      if (!connection) {
        address = await resolveHost();
        connection = await withTimeout(engine === 'mysql' ? connectMysql(address) : connectPostgres(address));
      }
      appendFileSync(logFile, `${new Date().toISOString()} final rows=${await withTimeout(connection.count())}\n`);
      break;
    } catch (error) {
      appendFileSync(
        logFile,
        `${new Date().toISOString()} final failed ${String((error as Error).message).slice(0, 90)}\n`
      );
      await drop();
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  await drop();
};

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
