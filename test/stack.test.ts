import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CognitoLegacyMigrationStack } from '../lib/cognito-migration-stack';
import { EXAMPLE_WAF_RATE_LIMIT } from '../lib/waf';
import { samplePasswords } from './credentials';

jest.setTimeout(180000);

function synth(enableLegacyRds = false): { template: Template; outdir: string } {
  const outdir = mkdtempSync(join(tmpdir(), 'cognito-migration-'));
  const app = new App({ outdir });
  const stack = new CognitoLegacyMigrationStack(app, 'TestMigration', { enableLegacyRds });
  return { template: Template.fromStack(stack), outdir };
}

function walk(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) {
      walk(path, found);
    } else if (info.isFile() && (name.endsWith('.js') || name.endsWith('.json') || name.endsWith('.zip'))) {
      found.push(path);
    }
  }
  return found;
}

describe('CognitoLegacyMigration stack', () => {
  const synthesized = synth(false);
  const template = synthesized.template;

  test('user pool uses the migration trigger, email usernames, and a 15 character policy', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolTier: 'ESSENTIALS',
      DeletionProtection: 'INACTIVE',
      AutoVerifiedAttributes: ['email'],
      UsernameAttributes: ['email'],
      UsernameConfiguration: { CaseSensitive: false },
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      Policies: {
        PasswordPolicy: {
          MinimumLength: 15,
          RequireLowercase: false,
          RequireUppercase: false,
          RequireNumbers: false,
          RequireSymbols: false,
        },
      },
      LambdaConfig: { UserMigration: Match.anyValue() },
      Schema: Match.arrayWith([
        Match.objectLike({
          Name: 'legacy_user_id',
          AttributeDataType: 'String',
          Mutable: false,
        }),
      ]),
    });
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Delete',
    });
  });

  test('migration client allows password auth and the post-cutover client allows SRP', () => {
    const clients = template.findResources('AWS::Cognito::UserPoolClient');
    const byName = Object.values(clients).map((resource) => resource.Properties as {
      ClientName: string;
      ExplicitAuthFlows: string[];
      PreventUserExistenceErrors: string;
      GenerateSecret: boolean;
    });
    const migration = byName.find((client) => client.ClientName === 'migration-window');
    const postCutover = byName.find((client) => client.ClientName === 'srp-post-cutover');
    expect(migration?.PreventUserExistenceErrors).toBe('ENABLED');
    expect(postCutover?.PreventUserExistenceErrors).toBe('ENABLED');
    expect(migration?.GenerateSecret).toBe(false);
    expect(migration?.ExplicitAuthFlows).toEqual(
      expect.arrayContaining(['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']),
    );
    expect(migration?.ExplicitAuthFlows).not.toContain('ALLOW_USER_SRP_AUTH');
    expect(migration?.ExplicitAuthFlows).not.toContain('ALLOW_USER_AUTH');
    expect(postCutover?.ExplicitAuthFlows).toEqual(expect.arrayContaining(['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']));
    expect(postCutover?.ExplicitAuthFlows).not.toContain('ALLOW_USER_PASSWORD_AUTH');
    expect(postCutover?.ExplicitAuthFlows).not.toContain('ALLOW_USER_AUTH');
  });

  test('Cognito can invoke the function, and the function cannot call Cognito', () => {
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'cognito-idp.amazonaws.com',
      Action: 'lambda:InvokeFunction',
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 5,
      Runtime: 'nodejs22.x',
      Environment: {
        Variables: {
          LEGACY_STORE: 'stub',
          SECRET_ARN: Match.anyValue(),
        },
      },
    });

    const policies = template.findResources('AWS::IAM::Policy');
    const lambdaPolicies = Object.values(policies).filter((policy) => {
      const roles = JSON.stringify(policy.Properties.Roles);
      return roles.includes('MigrateUser');
    });
    expect(lambdaPolicies.length).toBeGreaterThan(0);
    const documents = JSON.stringify(lambdaPolicies);
    expect(documents).not.toContain('cognito-idp:');
    expect(documents).toContain('secretsmanager:GetSecretValue');
    expect(documents).toContain('kms:Decrypt');
    expect(documents).toContain('kms:ViaService');
    expect(documents).not.toContain('secretsmanager:*');
    const roles = template.findResources('AWS::IAM::Role');
    const migrateRole = Object.values(roles).find((role) =>
      JSON.stringify(role).includes('Reads one legacy-directory secret'),
    );
    expect(JSON.stringify(migrateRole)).not.toContain('AWSLambdaBasicExecutionRole');
    expect(JSON.stringify(migrateRole)).not.toContain('AWSLambdaVPCAccessExecutionRole');
  });

  test('KMS rotation, log encryption, WAF association, and the import role are present', () => {
    template.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
    template.hasResourceProperties('AWS::SecretsManager::Secret', { KmsKeyId: Match.anyValue() });
    template.hasResourceProperties('AWS::WAFv2::WebACL', {
      Scope: 'REGIONAL',
      Rules: Match.arrayWith([
        Match.objectLike({
          Statement: {
            RateBasedStatement: { Limit: EXAMPLE_WAF_RATE_LIMIT, AggregateKeyType: 'IP' },
          },
        }),
      ]),
    });
    template.resourceCountIs('AWS::WAFv2::WebACLAssociation', 1);
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'cognito-idp.amazonaws.com' },
            Action: 'sts:AssumeRole',
          }),
        ]),
      },
    });
    template.resourceCountIs('AWS::RDS::DBInstance', 0);
    expect(EXAMPLE_WAF_RATE_LIMIT).toBe(1000);
  });

  test('the synthesized function bundle does not contain sample passwords', () => {
    const files = walk(synthesized.outdir);
    const passwords = Object.values(samplePasswords);
    for (const file of files) {
      if (!file.endsWith('.js') && !file.endsWith('.json')) continue;
      const text = readFileSync(file, 'utf8');
      for (const password of passwords) {
        if (text.includes(password)) {
          throw new Error(`${file} contains a sample password`);
        }
      }
    }
    expect(files.some((file) => file.endsWith('.js'))).toBe(true);
  });
});

describe('optional legacy RDS', () => {
  test('puts the function in a private VPC and switches the store to postgres', () => {
    const template = synth(true).template;
    template.resourceCountIs('AWS::RDS::DBInstance', 1);
    template.hasResourceProperties('AWS::RDS::DBInstance', {
      PubliclyAccessible: false,
      StorageEncrypted: true,
      Engine: 'postgres',
    });
    template.hasResourceProperties('AWS::EC2::VPC', {});
    template.hasResourceProperties('AWS::Lambda::Function', {
      VpcConfig: Match.anyValue(),
      Environment: {
        Variables: {
          LEGACY_STORE: 'postgres',
        },
      },
    });
    template.resourceCountIs('AWS::EC2::NatGateway', 0);
  });
});
