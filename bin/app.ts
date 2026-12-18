#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { CognitoLegacyMigrationStack } from '../lib/cognito-migration-stack';

const app = new App();
const enableLegacyRds =
  app.node.tryGetContext('enableLegacyRds') === true || app.node.tryGetContext('enableLegacyRds') === 'true';

const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION;

new CognitoLegacyMigrationStack(app, 'CognitoLegacyMigration', {
  enableLegacyRds,
  description:
    'Reference demo: zero-downtime migration from a legacy SQL user store to Amazon Cognito. Sample data only. Not production client code.',
  ...(account && region ? { env: { account, region } } : {}),
});
