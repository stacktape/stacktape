import type { DevModeConfig, ResourceOverrides } from './shared';
import type { RelationalDatabaseAlarm } from './alarms';
import type { LogForwardingBase } from './log-forwarding';
/**
 * #### A fully managed relational (SQL) database resource.
 *
 * ---
 *
 * Supports various database engines like PostgreSQL, MySQL, and MariaDB, with features like clustering and high availability.
 */
export interface RelationalDatabase {
  type: 'relational-database';
  properties: RelationalDatabaseProps;
  overrides?: ResourceOverrides;
}


export interface RelationalDatabaseProps {
  /**
   * #### Master user credentials (username and password).
   *
   * ---
   *
   * Included in the auto-generated connection string. Store the password in a Stacktape secret
   * to avoid exposing it in your config file.
   */
  credentials: RelationalDatabaseCredentials;
  /**
   * #### Database engine: what type of database and how it runs.
   *
   * ---
   *
   * - **RDS** (`postgres`, `mysql`, `mariadb`, etc.): Single-node, fixed-size. Simple and predictable pricing.
   * - **Aurora** (`aurora-postgresql`, `aurora-mysql`): High-performance clustered DB with auto-failover.
   *   Up to 5x faster than standard MySQL / 3x faster than standard PostgreSQL.
   * - **Aurora Serverless v2** (`aurora-postgresql-serverless-v2`): Auto-scales from 0.5 to 128 ACUs.
   *   **Recommended for most new projects** — pay only for what you use.
   */
  engine: RdsEngine | AuroraEngine | AuroraServerlessV2Engine;
  /**
   * #### Who can connect to this database (network-level access control).
   *
   * ---
   *
   * Default is `internet` — anyone with credentials can connect (fine for development).
   * For production, use `scoping-workloads-in-vpc` to restrict access to only resources
   * that list this database in their `connectTo`.
   */
  accessibility?: DatabaseAccessibility;
  /**
   * #### Prevent accidental deletion of the database. Must be disabled before deleting.
   *
 *
 * ---
 *
 * - `true`: protected on every stage.
 * - `production`: protected on production stages only, so previews, dev and test stages can be deleted. A stage is
 *   left unprotected only when Stacktape knows it is not production: `stackConfig.stageType: non-production`, a
 *   non-production type chosen in the Stacktape Console, or a name such as `dev`, `staging`, `test`, `preview` or
 *   `pr-12`. A stage whose name says neither (`main`, `acme`) is protected. A name alone never removes protection
 *   from a database that is already protected: that takes `stackConfig.stageType` or the type chosen in the Console.
 * - `false`: not protected.
 *
 * `stacktape delete` refuses to start while a database is protected. It names the database and the command that
 * turns the protection off.
   *
   * @default false
   */
  deletionProtection?: boolean | 'production';
  /**
   * #### Days to keep automated daily backups (0-35). Set to 0 to disable (RDS only).
   *
   * @default 1
   */
  automatedBackupRetentionDays?: number;
  /**
   * #### When maintenance (patching, upgrades) happens. Format: `Sun:02:00-Sun:04:00` (UTC).
   *
   * ---
   *
   * The database may be briefly unavailable during this window.
   * Use multi-AZ or Aurora to minimize downtime.
   */
  preferredMaintenanceWindow?: string;
  /**
   * #### Alarms for this database (merged with global alarms from the Stacktape Console).
   */
  alarms?: RelationalDatabaseAlarm[];
  /**
   * #### Global alarm names to exclude from this database.
   */
  disabledGlobalAlarms?: string[];
  /**
   * #### Database logging (connections, slow queries, errors).
   *
   * ---
   *
   * Logs are sent to CloudWatch and retained for 90 days by default.
   * Available log types vary by engine.
   */
  logging?: RelationalDatabaseLogging;
  /**
   * #### Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed database.
   */
  dev?: DevModeConfig;
}


export interface SharedEngineProperties {
  /**
   * #### Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`.
 *
 * ---
 *
 * Name the release line unless you need one exact minor version. AWS then runs a current minor version of that line
 * and applies new ones in the maintenance window. A full version pins the minor version, and AWS retires old minor
 * versions, after which a new database can no longer be created with it. PostgreSQL, MySQL, MariaDB and Aurora accept
 * a release line; Oracle and SQL Server need a full version.
 *
 * A database that is already deployed keeps the version it has when you switch its config to the release line.
   */
  version: string;
  /**
   * #### Skip automatic minor version upgrades (e.g., 16.4 → 16.5).
   *
   * @default false
   */
  disableAutoMinorVersionUpgrade?: boolean;
}


/**
 * #### Aurora: high-performance clustered database with auto-failover.
 *
 * ---
 *
 * Up to 5x faster than MySQL, 3x faster than PostgreSQL. Data is replicated across 3 AZs
 * automatically. If the primary instance fails, a read replica is promoted in seconds.
 */
export interface AuroraEngine {
  type: 'aurora-mysql' | 'aurora-postgresql';
  properties: AuroraEngineProperties;
}


/**
 * #### Aurora Serverless v2: recommended for most new projects.
 *
 * ---
 *
 * Scales instantly from 0.5 to 128 ACUs in 0.5-ACU increments (~1 ACU ≈ 2 GB RAM).
 * You pay only for the capacity used, making it cost-effective for variable workloads.
 */
export interface AuroraServerlessV2Engine {
  type: 'aurora-mysql-serverless-v2' | 'aurora-postgresql-serverless-v2';
  properties: AuroraServerlessV2EngineProperties;
}


/**
 * #### Standard RDS: single-instance database with predictable pricing.
 *
 * ---
 *
 * Choose a fixed instance size and pay hourly. AWS handles patching, backups, and recovery.
 * For high availability, enable `multiAz` on the primary instance.
 */
export interface RdsEngine {
  type:
    | 'postgres'
    | 'mariadb'
    | 'mysql'
    | 'oracle-ee'
    | 'oracle-se2'
    | 'sqlserver-ee'
    | 'sqlserver-ex'
    | 'sqlserver-se'
    | 'sqlserver-web';
  properties: RdsEngineProperties;
}


export interface RdsEnginePrimaryInstance {
  /**
   * #### Instance size (e.g., `db.t4g.micro`, `db.r6g.large`).
   *
   * ---
   *
   * Determines CPU, memory, and network capacity. Quick guide:
   * - **db.t4g.micro** (~$12/mo): Dev/testing, 2 vCPU, 1 GB RAM
   * - **db.t4g.medium** (~$50/mo): Small production, 2 vCPU, 4 GB RAM
   * - **db.r6g.large** (~$180/mo): Production, 2 vCPU, 16 GB RAM
   *
   * `t` family instances are burstable (fine for low/variable load). Use `r` family for steady workloads.
   */
  instanceSize: string;
  /**
   * #### Create a standby replica in another availability zone for automatic failover.
   *
   * ---
   *
   * If the primary goes down, traffic fails over to the standby automatically.
   * Also reduces downtime during maintenance. Doubles the instance cost.
   */
  multiAz?: boolean;
}


export interface RelationalDatabaseCredentials {
  /**
   * #### Admin username. Avoid special characters: `[]{}(),;?*=!@`.
   *
   * ---
   *
   * > **Warning:** Changing this after creation **replaces the database and deletes all data**.
   *
   * @default "db_master_user"
   */
  masterUserName?: string;
  /**
   * #### Admin password. Avoid special characters: `[]{}(),;?*=!@`.
   *
   * ---
   *
   * Use `$Secret()` to store it securely instead of hardcoding.
   */
  masterUserPassword: string;
}


export interface DatabaseAccessibility {
  /**
   * #### Controls who can connect to your database.
   *
   * ---
   *
   * - **`internet`** (default): Anyone with the credentials can connect. Simplest setup, great for development.
   *   The database is still protected by username/password.
   * - **`vpc`**: Only your app's resources (and anything in the same VPC) can connect.
   *   You can also whitelist specific IPs (e.g., your office) using `whitelistedIps`.
   * - **`scoping-workloads-in-vpc`**: Most restrictive. Only resources that explicitly list this
   *   database in their `connectTo` can reach it. Best for production.
   * - **`whitelisted-ips-only`**: Only the IP addresses you list in `whitelistedIps` can connect.
   *
   * > Aurora Serverless engines only support `vpc` or `scoping-workloads-in-vpc`.
   *
   * @default "internet"
   */
  accessibilityMode: 'internet' | 'vpc' | 'scoping-workloads-in-vpc' | 'whitelisted-ips-only';
  /**
   * #### Remove the database's public IP entirely (VPC-only access).
   *
   * ---
   *
   * > For Aurora, this can only be set at creation time and cannot be changed later.
   */
  forceDisablePublicIp?: boolean;
  /**
   * #### IP addresses or CIDR ranges allowed to connect (e.g., `203.0.113.50/32`).
   *
   * ---
   *
   * - In `vpc`/`scoping-workloads-in-vpc`: adds external IPs on top of VPC access (e.g., your office).
   * - In `whitelisted-ips-only`: only these IPs can connect.
   * - No effect in `internet` mode.
   */
  whitelistedIps?: string[];
}


export interface RdsEngineReadReplica extends RdsEnginePrimaryInstance {}


export interface RdsEngineProperties extends SharedEngineProperties {
  /**
   * #### Name of the database created on initialization. For Oracle, this is the SID. Not applicable to SQL Server.
   */
  dbName?: string;
  /**
   * #### Port the database listens on. Defaults: PostgreSQL 5432, MySQL/MariaDB 3306, Oracle 1521, SQL Server 1433.
   */
  port?: number;
  /**
   * #### Storage configuration. Auto-scales up when free space is low.
   */
  storage?: RdsEngineStorage;
  /**
   * #### The primary (writer) instance. Handles all write operations.
   */
  primaryInstance: RdsEnginePrimaryInstance;
  /**
   * #### Read replicas to offload read traffic from the primary instance.
   *
   * ---
   *
   * Each replica gets its own endpoint. Data is replicated asynchronously from the primary.
   */
  readReplicas?: RdsEngineReadReplica[];
}


export interface RelationalDatabaseLogging extends LogForwardingBase {
  /**
   * #### Disable CloudWatch logging entirely.
   *
   * @default false
   */
  disabled?: boolean;
  /**
   * #### How many days to keep logs.
   *
   * @default 90
   */
  retentionDays?: 1 | 3 | 5 | 7 | 14 | 30 | 60 | 90 | 120 | 150 | 180 | 365 | 400 | 545 | 731 | 1827 | 3653;
  /**
   * #### Which log types to export. Depends on engine:
   *
   * - **PostgreSQL**: `postgresql`
   * - **MySQL/MariaDB**: `audit`, `error`, `general`, `slowquery`
   * - **Oracle**: `alert`, `audit`, `listener`, `trace`
   * - **SQL Server**: `agent`, `error`
   */
  logTypes?: string[];
  /**
   * #### Fine-grained logging settings (PostgreSQL: slow queries, statements; MySQL: audit events).
   */
  engineSpecificOptions?: PostgresLoggingOptions | MysqlLoggingOptions;
}


export interface PostgresLoggingOptions {
  /**
   * #### Log new client connections.
   *
   * @default false
   */
  log_connections?: boolean;
  /**
   * #### Log client disconnections.
   *
   * @default false
   */
  log_disconnections?: boolean;
  /**
   * #### Log sessions waiting for locks (helps find lock contention issues).
   *
   * @default false
   */
  log_lock_waits?: boolean;
  /**
   * #### Log queries slower than this (ms). `-1` = disabled, `0` = log all. Great for finding slow queries.
   *
   * @default 10000
   */
  log_min_duration_statement?: number;
  /**
   * #### Which SQL statements to log: `none`, `ddl` (CREATE/ALTER), `mod` (ddl + INSERT/UPDATE/DELETE), `all`.
   *
   * @default "ddl"
   */
  log_statement?: 'none' | 'ddl' | 'mod' | 'all';
}


export interface MysqlLoggingOptions {
  /**
   * #### What to record in the audit log: connections, all queries, DDL only, DML only, etc.
   *
   * @default ["QUERY_DDL"]
   */
  server_audit_events?: ('CONNECT' | 'QUERY' | 'QUERY_DDL' | 'QUERY_DML' | 'QUERY_DML_NO_SELECT' | 'QUERY_DCL')[];
  /**
   * #### Queries slower than this (seconds) are logged as "slow queries". `-1` to disable.
   *
   * @default 10
   */
  long_query_time?: number;
}


export interface RdsEngineStorage {
  /**
   * #### Initial storage in GB. Auto-scales up when free space is low.
   *
   * @default 20
   */
  initialSize?: number;
  /**
   * #### Max storage in GB. The database won't auto-scale beyond this.
   *
   * @default 200
   */
  maxSize?: number;
}


export interface AuroraServerlessV2EngineProperties extends SharedEngineProperties {
  /**
   * #### Name of the initial database.
   *
   * @default "defdb"
   */
  dbName?: string;
  /**
   * #### Minimum ACUs (0-128 in 0.5 increments). 0 pauses the database when it is idle. ~1 ACU ≈ 2 GB RAM.
   *
   * ---
   *
   * With the default 0, the database pauses after about 5 idle minutes and costs nothing for compute while paused; the
   * first connection after a pause waits about 15 seconds for it to resume. Set 0.5 or more to keep it running. The
   * database scales up instantly under load.
   *
   * @default 0
   */
  minCapacity?: number;
  /**
   * #### Maximum ACUs (0.5-128 in 0.5 increments). Caps your scaling and cost.
   *
   * @default 10
   */
  maxCapacity?: number;
  /**
   * #### Number of reader instances in the Aurora Serverless v2 cluster.
   *
   * ---
   *
   * Aurora Serverless v2 always has one writer instance. This value adds additional readers
   * (`0` means writer only, `2` means writer + 2 readers).
   *
   * @default 0
   */
  serverlessReadersCount?: number;
}


export interface AuroraEngineProperties extends SharedEngineProperties {
  /**
   * #### Name of the initial database.
   *
   * @default "defdb"
   */
  dbName?: string;
  /**
   * #### Port. Defaults: aurora-mysql 3306, aurora-postgresql 5432.
   */
  port?: number;
  /**
   * #### Cluster instances. First = primary (writer), rest = read replicas.
   *
   * ---
   *
   * Reads are load-balanced across all instances. If the primary fails,
   * a replica is automatically promoted (usually within 30 seconds).
   */
  instances: AuroraEngineInstance[];
}


export interface AuroraEngineInstance {
  /**
   * #### Instance size (e.g., `db.t4g.medium`, `db.r6g.large`).
   *
   * ---
   *
   * `t` family = burstable (dev/low-traffic). `r` family = memory-optimized (production).
   */
  instanceSize: string;
}
