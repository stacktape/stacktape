import type { RDSClient } from '@aws-sdk/client-rds';
import { DeleteDBInstanceCommand, DescribeDBClustersCommand, DescribeDBInstancesCommand } from '@aws-sdk/client-rds';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

export class AwsRds {
  readonly #createClient: () => RDSClient;
  readonly #getErrorHandler: ErrorHandlerFactory;

  constructor({
    createClient,
    getErrorHandler
  }: {
    createClient: () => RDSClient;
    getErrorHandler: ErrorHandlerFactory;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
  }

  /** A client with this command's credentials, for the database resize steps (`domain/database-resize`). */
  client = () => this.#createClient();

  getInstance = async ({ identifier }: { identifier: string }) => {
    const errorHandler = this.#getErrorHandler('Unable to get RDS DB instance detail');
    const response = await this.#createClient()
      .send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: identifier }))
      .catch(errorHandler);
    return response.DBInstances?.[0];
  };

  /** Whether the DB instance still exists. An instance that is being deleted still exists. */
  instanceExists = async ({ identifier }: { identifier: string }) => {
    try {
      const response = await this.#createClient().send(
        new DescribeDBInstancesCommand({ DBInstanceIdentifier: identifier })
      );
      return !!response.DBInstances?.length;
    } catch (error) {
      if (error instanceof Error && error.name === 'DBInstanceNotFoundFault') return false;
      throw error;
    }
  };

  getCluster = async ({ identifier }: { identifier: string }) => {
    const errorHandler = this.#getErrorHandler('Unable to get RDS cluster detail');
    const response = await this.#createClient()
      .send(new DescribeDBClustersCommand({ DBClusterIdentifier: identifier }))
      .catch(errorHandler);
    return response.DBClusters?.[0];
  };

  /**
   * Starts deleting a DB instance and returns at once. AWS errors are passed through unchanged so the caller can tell an
   * instance that is already being deleted from a real failure.
   */
  deleteInstance = async ({
    identifier,
    skipFinalSnapshot,
    deleteAutomatedBackups
  }: {
    identifier: string;
    /** Must be left out for an Aurora cluster member, which has no snapshot of its own. */
    skipFinalSnapshot?: boolean;
    deleteAutomatedBackups?: boolean;
  }) => {
    const response = await this.#createClient().send(
      new DeleteDBInstanceCommand({
        DBInstanceIdentifier: identifier,
        SkipFinalSnapshot: skipFinalSnapshot,
        DeleteAutomatedBackups: deleteAutomatedBackups
      })
    );
    return response.DBInstance;
  };
}
