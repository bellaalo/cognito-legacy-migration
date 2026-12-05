import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { Client } from 'pg';
import { parseDbSecret, PostgresLegacyStore } from './postgres-store';
import type { QueryResultRow } from './postgres-store';
import type { LegacyStore } from './types';
import rdsCa from './rds-global-bundle.pem';

/**
 * Opens a short-lived Postgres connection per lookup. The Cognito trigger
 * must return within 5 seconds, so the connection and statement timeouts are
 * well under that budget and leave time for one bcrypt compare.
 *
 * Connection settings are not logged. Failures surface as a store outage
 * without the driver error text.
 */
export async function createStoreFromEnvironment(): Promise<LegacyStore> {
  const secretArn = process.env.SECRET_ARN;
  if (!secretArn) {
    throw new Error('SECRET_ARN is not set');
  }
  const client = new SecretsManagerClient({});
  const response = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
  if (!response.SecretString) {
    throw new Error('Database secret has no SecretString');
  }
  const secret = parseDbSecret(JSON.parse(response.SecretString) as unknown);
  return new PostgresLegacyStore(async (sql, params) => {
    const db = new Client({
      host: secret.host,
      port: secret.port,
      user: secret.username,
      password: secret.password,
      database: secret.dbname,
      connectionTimeoutMillis: 1500,
      statement_timeout: 1500,
      query_timeout: 1500,
      ssl: { rejectUnauthorized: true, ca: rdsCa },
    });
    await db.connect();
    try {
      const result = await db.query<QueryResultRow>(sql, params as unknown[]);
      return result.rows;
    } finally {
      await db.end();
    }
  });
}
