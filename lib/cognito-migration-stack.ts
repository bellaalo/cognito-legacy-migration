import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import { ManagedPolicy, PolicyDocument, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { SubnetType } from 'aws-cdk-lib/aws-ec2';
import { Runtime, Tracing } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup } from 'aws-cdk-lib/aws-logs';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import {
  AccountRecovery,
  ClientAttributes,
  FeaturePlan,
  Mfa,
  StringAttribute,
  UserPool,
  UserPoolClient,
} from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';
import { join } from 'node:path';
import { MIN_PASSWORD_LENGTH } from '../src/migrate-user/password-policy';
import { LegacyDatabase } from './legacy-rds';
import { MigrationMonitoring } from './monitoring';
import { UserPoolWebAcl } from './waf';

export interface CognitoLegacyMigrationStackProps extends StackProps {
  /**
   * Create a private Postgres instance and point the migration function at it.
   * Default is false: the function uses the embedded sample directory.
   */
  readonly enableLegacyRds?: boolean;
}

/**
 * Reference stack for migrating a legacy SQL user directory into Cognito.
 *
 * The resources are destroyable on purpose so `cdk destroy` can tear the demo
 * down. A production directory would use deletion protection and RETAIN.
 */
export class CognitoLegacyMigrationStack extends Stack {
  constructor(scope: Construct, id: string, props: CognitoLegacyMigrationStackProps = {}) {
    super(scope, id, props);

    Tags.of(this).add('Project', 'cognito-legacy-migration');
    Tags.of(this).add('Purpose', 'reference-demo');

    const encryptionKey = new Key(this, 'EncryptionKey', {
      description: 'CMK for the migration demo secret and log group. Does not encrypt the Cognito user directory.',
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.DESTROY,
      pendingWindow: Duration.days(7),
      alias: 'alias/cognito-legacy-migration-demo',
    });
    encryptionKey.addToResourcePolicy(
      new PolicyStatement({
        sid: 'AllowCloudWatchLogs',
        principals: [new ServicePrincipal(`logs.${this.region}.amazonaws.com`)],
        actions: ['kms:Encrypt', 'kms:Decrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'],
        resources: ['*'],
        conditions: {
          ArnLike: {
            'kms:EncryptionContext:aws:logs:arn': `arn:${Aws.PARTITION}:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:log-group:*`,
          },
        },
      }),
    );

    const logGroup = new LogGroup(this, 'MigrateUserLogGroup', {
      retention: RetentionDays.ONE_MONTH,
      encryptionKey,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const legacyDatabase = props.enableLegacyRds
      ? new LegacyDatabase(this, 'LegacyDatabase', { encryptionKey })
      : undefined;

    const legacySecret =
      legacyDatabase?.secret ??
      new Secret(this, 'LegacyDbCredential', {
        description:
          'Placeholder legacy database credential. Stub mode does not read it. Replace the value before setting LEGACY_STORE=postgres.',
        encryptionKey,
        generateSecretString: {
          secretStringTemplate: JSON.stringify({
            username: 'legacy_admin',
            host: 'localhost',
            port: 5432,
            dbname: 'legacyusers',
          }),
          generateStringKey: 'password',
          excludePunctuation: true,
        },
      });

    // Identity policies only. Do not grantDecrypt on the key: that writes the
    // role ARN into the key policy and cycles with the secret and the database.
    // The key policy allows the account root, so these identity statements are
    // what authorize the function. CloudWatch Logs encrypts the log group with
    // the logs service principal, not with this role.
    const migrateRole = new Role(this, 'MigrateUserRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: 'Reads one legacy-directory secret and writes one log group. No Cognito API permissions.',
    });
    migrateRole.addToPolicy(
      new PolicyStatement({
        sid: 'WriteMigrateUserLogs',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [logGroup.logGroupArn, `${logGroup.logGroupArn}:*`],
      }),
    );
    migrateRole.addToPolicy(
      new PolicyStatement({
        sid: 'ReadLegacyDirectorySecret',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: [legacySecret.secretArn],
      }),
    );
    migrateRole.addToPolicy(
      new PolicyStatement({
        sid: 'DecryptLegacyDirectorySecret',
        actions: ['kms:Decrypt'],
        resources: [encryptionKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `secretsmanager.${Aws.REGION}.amazonaws.com`,
          },
        },
      }),
    );
    migrateRole.addToPolicy(
      new PolicyStatement({
        sid: 'WriteXRayTraces',
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );
    if (legacyDatabase) {
      migrateRole.addManagedPolicy(
        ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaVPCAccessExecutionRole'),
      );
    }

    const migrateFn = new NodejsFunction(this, 'MigrateUserFunction', {
      description: 'Cognito migrate-user trigger. Reference demo. Does not log the invocation event or password.',
      entry: join(__dirname, '../src/migrate-user/index.ts'),
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      timeout: Duration.seconds(5),
      memorySize: 512,
      tracing: Tracing.ACTIVE,
      logGroup,
      role: migrateRole,
      depsLockFilePath: join(__dirname, '../package-lock.json'),
      environment: {
        LEGACY_STORE: legacyDatabase ? 'postgres' : 'stub',
        SECRET_ARN: legacySecret.secretArn,
      },
      bundling: {
        minify: false,
        sourceMap: false,
        target: 'node22',
        externalModules: ['@aws-sdk/*'],
        loader: { '.pem': 'text' },
      },
      vpc: legacyDatabase?.vpc,
      vpcSubnets: legacyDatabase ? { subnetType: SubnetType.PRIVATE_ISOLATED } : undefined,
      securityGroups: legacyDatabase?.lambdaSecurityGroups,
    });

    const userPool = new UserPool(this, 'UserPool', {
      userPoolName: 'legacy-sql-migration-demo',
      featurePlan: FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      signInPolicy: {
        allowedFirstAuthFactors: { password: true },
      },
      autoVerify: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
        givenName: { required: false, mutable: true },
        familyName: { required: false, mutable: true },
        phoneNumber: { required: false, mutable: true },
      },
      customAttributes: {
        legacy_user_id: new StringAttribute({ minLen: 1, maxLen: 64, mutable: false }),
      },
      passwordPolicy: {
        minLength: MIN_PASSWORD_LENGTH,
        requireLowercase: false,
        requireUppercase: false,
        requireDigits: false,
        requireSymbols: false,
        tempPasswordValidity: Duration.days(7),
      },
      mfa: Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      lambdaTriggers: { userMigration: migrateFn },
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const readableAttributes = (): ClientAttributes =>
      new ClientAttributes()
        .withStandardAttributes({
          email: true,
          givenName: true,
          familyName: true,
          phoneNumber: true,
        })
        .withCustomAttributes('legacy_user_id');

    const migrationClient = new UserPoolClient(this, 'MigrationWindowClient', {
      userPool,
      userPoolClientName: 'migration-window',
      generateSecret: false,
      disableOAuth: true,
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      authFlows: {
        userPassword: true,
        userSrp: false,
        custom: false,
        adminUserPassword: false,
        user: false,
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      readAttributes: readableAttributes(),
    });

    const postCutoverClient = new UserPoolClient(this, 'PostCutoverClient', {
      userPool,
      userPoolClientName: 'srp-post-cutover',
      generateSecret: false,
      disableOAuth: true,
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      authFlows: {
        userPassword: false,
        userSrp: true,
        custom: false,
        adminUserPassword: false,
        user: false,
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      readAttributes: readableAttributes(),
    });

    new UserPoolWebAcl(this, 'WebAcl', { userPool });
    const monitoring = new MigrationMonitoring(this, 'Monitoring', {
      logGroup,
      migrateFn,
      userPool,
      migrationClient,
    });

    const importRole = new Role(this, 'UserImportLogRole', {
      assumedBy: new ServicePrincipal('cognito-idp.amazonaws.com'),
      description: 'CloudWatch Logs role for Cognito CSV import jobs. Not assumed by the migration function.',
      inlinePolicies: {
        ImportLogs: new PolicyDocument({
          statements: [
            new PolicyStatement({
              actions: [
                'logs:CreateLogGroup',
                'logs:CreateLogStream',
                'logs:DescribeLogStreams',
                'logs:PutLogEvents',
              ],
              resources: [
                `arn:${Aws.PARTITION}:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:log-group:/aws/cognito/*`,
                `arn:${Aws.PARTITION}:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:log-group:/aws/cognito/*:log-stream:*`,
              ],
            }),
          ],
        }),
      },
    });

    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId, description: 'Demo user pool id' });
    new CfnOutput(this, 'MigrationClientId', {
      value: migrationClient.userPoolClientId,
      description: 'App client that allows USER_PASSWORD_AUTH for the migration window',
    });
    new CfnOutput(this, 'PostCutoverClientId', {
      value: postCutoverClient.userPoolClientId,
      description: 'App client that allows USER_SRP_AUTH only',
    });
    new CfnOutput(this, 'MigrateUserFunctionArn', { value: migrateFn.functionArn });
    new CfnOutput(this, 'UserImportLogRoleArn', {
      value: importRole.roleArn,
      description: 'Pass this ARN as --cloud-watch-logs-role-arn on create-user-import-job',
    });
    new CfnOutput(this, 'LegacySecretArn', { value: legacySecret.secretArn });
    new CfnOutput(this, 'LegacyStoreMode', { value: legacyDatabase ? 'postgres' : 'stub' });
    new CfnOutput(this, 'AlarmTopicArn', {
      value: monitoring.alarmTopic.topicArn,
      description: 'Subscribe an endpoint here before opening the migration window. No subscription is created by the stack.',
    });
  }
}
