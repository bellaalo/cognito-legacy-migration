import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import {
  InstanceClass,
  InstanceSize,
  InstanceType,
  InterfaceVpcEndpointAwsService,
  Port,
  SecurityGroup,
  SubnetType,
  Vpc,
} from 'aws-cdk-lib/aws-ec2';
import type { ISecurityGroup, IVpc } from 'aws-cdk-lib/aws-ec2';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import {
  Credentials,
  DatabaseInstance,
  DatabaseInstanceEngine,
  PostgresEngineVersion,
  StorageType,
} from 'aws-cdk-lib/aws-rds';
import type { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export interface LegacyDatabaseProps {
  readonly encryptionKey: IKey;
}

/**
 * Optional private Postgres stand-in for the legacy directory.
 *
 * Off unless the CDK context `enableLegacyRds` is true. A default demo deploy
 * uses the in-function sample directory and does not create a VPC, NAT
 * gateway, interface endpoints, or an RDS instance.
 *
 * There is no NAT gateway. The migration function reaches Secrets Manager,
 * KMS, and CloudWatch Logs through interface endpoints, and Postgres through
 * a security-group rule on port 5432 only.
 */
export class LegacyDatabase extends Construct {
  readonly vpc: IVpc;
  readonly secret: ISecret;
  readonly lambdaSecurityGroups: ISecurityGroup[];

  constructor(scope: Construct, id: string, props: LegacyDatabaseProps) {
    super(scope, id);

    this.vpc = new Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'isolated', subnetType: SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    const lambdaSg = new SecurityGroup(this, 'LambdaSecurityGroup', {
      vpc: this.vpc,
      allowAllOutbound: false,
      description: 'Migration function egress to Postgres and interface endpoints',
    });
    const databaseSg = new SecurityGroup(this, 'DatabaseSecurityGroup', {
      vpc: this.vpc,
      allowAllOutbound: false,
      description: 'Legacy Postgres accepts connections from the migration function',
    });
    const endpointSg = new SecurityGroup(this, 'EndpointSecurityGroup', {
      vpc: this.vpc,
      allowAllOutbound: false,
      description: 'Interface endpoints accept HTTPS from the migration function',
    });
    lambdaSg.addEgressRule(databaseSg, Port.tcp(5432), 'Legacy Postgres');
    lambdaSg.addEgressRule(endpointSg, Port.tcp(443), 'Interface endpoints');
    databaseSg.addIngressRule(lambdaSg, Port.tcp(5432), 'Migration function');
    endpointSg.addIngressRule(lambdaSg, Port.tcp(443), 'Migration function');
    this.lambdaSecurityGroups = [lambdaSg];

    const endpointServices = [
      InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      InterfaceVpcEndpointAwsService.KMS,
      InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
    ];
    for (const service of endpointServices) {
      this.vpc.addInterfaceEndpoint(`Endpoint${service.shortName}`, {
        service,
        subnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
        securityGroups: [endpointSg],
        privateDnsEnabled: true,
      });
    }

    const instance = new DatabaseInstance(this, 'Database', {
      engine: DatabaseInstanceEngine.postgres({ version: PostgresEngineVersion.VER_16 }),
      vpc: this.vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      securityGroups: [databaseSg],
      credentials: Credentials.fromGeneratedSecret('legacy_admin', {
        encryptionKey: props.encryptionKey,
      }),
      databaseName: 'legacyusers',
      instanceType: InstanceType.of(InstanceClass.T4G, InstanceSize.MICRO),
      allocatedStorage: 20,
      storageType: StorageType.GP3,
      storageEncrypted: true,
      storageEncryptionKey: props.encryptionKey,
      publiclyAccessible: false,
      multiAz: false,
      backupRetention: Duration.days(1),
      deleteAutomatedBackups: true,
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
      iamAuthentication: false,
    });
    if (!instance.secret) {
      throw new Error('RDS instance did not create a secret');
    }
    this.secret = instance.secret;
  }
}
