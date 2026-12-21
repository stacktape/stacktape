import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { join } from 'node:path';
import { DescribeDBEngineVersionsCommand, RDSClient } from '@aws-sdk/client-rds';
import { DB_ENGINE_VERSIONS_FOLDER } from 'src/config/project-paths';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { outputFile } from 'fs-extra';

const client = new RDSClient({ region: 'us-east-1' }); // Specify your region

const ALLOWED_RDS_ENGINES: StpRelationalDatabase['engine']['type'][] = [
  'aurora-mysql',
  'aurora-postgresql',
  'mariadb',
  'mysql',
  'oracle-ee',
  'oracle-se2',
  'postgres',
  'sqlserver-ee',
  'sqlserver-ex',
  'sqlserver-se',
  'sqlserver-web'
];

async function fetchRdsEngineVersions() {
  const finalData = {};
  let marker;

  do {
    try {
      // Fetch all engine versions, paginating through results
      const params = {
        Marker: marker,
        MaxRecords: 100 // You can adjust this number based on your needs
      };
      const command = new DescribeDBEngineVersionsCommand(params);
      const data = await client.send(command);

      // Process the data
      if (!data.DBEngineVersions) {
        throw new Error('RDS did not return a list of engine versions.');
      }
      data.DBEngineVersions.forEach((item) => {
        const engineName = item.Engine;

        if (
          engineName === undefined ||
          item.Status !== 'available' ||
          !ALLOWED_RDS_ENGINES.includes(engineName as StpRelationalDatabase['engine']['type'])
        ) {
          return;
        }
        if (!finalData[engineName]) {
          finalData[engineName] = [];
        }
        if (item.EngineVersion && !finalData[engineName].includes(item.EngineVersion)) {
          finalData[engineName].push({ version: item.EngineVersion, createDate: item.CreateTime });
        }
        const supportsServerless = item.SupportedEngineModes?.includes('serverless');
        if (supportsServerless) {
          const slsEngineName = `${engineName}-serverless`;
          if (!finalData[slsEngineName]) {
            finalData[slsEngineName] = [];
          }
          if (item.EngineVersion && !finalData[slsEngineName].includes(item.EngineVersion)) {
            finalData[slsEngineName].push({ version: item.EngineVersion, createDate: item.CreateTime });
          }
        }
        // Only versions that can scale to 0, because that is the `minCapacity` a config gets by default.
        const supportsServerlessV2 = item.ServerlessV2FeaturesSupport?.MinCapacity === 0;
        if (supportsServerlessV2) {
          const slsEngineName = `${engineName}-serverless-v2`;
          if (!finalData[slsEngineName]) {
            finalData[slsEngineName] = [];
          }
          if (item.EngineVersion && !finalData[slsEngineName].includes(item.EngineVersion)) {
            finalData[slsEngineName].push({ version: item.EngineVersion, createDate: item.CreateTime });
          }
        }
      });

      // Check if there is a next page
      marker = data.Marker;
    } catch (error) {
      console.error('Error fetching engine versions:', error);
      return;
    }
  } while (marker);
  Object.keys(finalData).forEach((engineName) => {
    finalData[engineName] = finalData[engineName].map(({ version }) => version).reverse();
  });
  return finalData;
}

export const generateDbEngineVersionsFile = async () => {
  logInfo('Generating db engine versions file...');
  const result = { rds: await fetchRdsEngineVersions() };

  await outputFile(join(DB_ENGINE_VERSIONS_FOLDER, 'versions.json'), JSON.stringify(result));

  logSuccess('Db engine versions file generated successfully.');
};

if (import.meta.main) {
  generateDbEngineVersionsFile().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
