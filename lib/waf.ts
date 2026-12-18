import { aws_wafv2 as wafv2, Stack } from 'aws-cdk-lib';
import type { IUserPool } from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';

/**
 * Example limit for the rate-based rule, evaluated by AWS WAF over a
 * five-minute window. This is not the result of a load test. Replace it
 * with a limit taken from your own traffic baseline before production use.
 * The minimum rate-based limit AWS WAF accepts is 100.
 */
export const EXAMPLE_WAF_RATE_LIMIT = 1000;

export interface UserPoolWebAclProps {
  readonly userPool: IUserPool;
}

/**
 * Regional web ACL associated with the user pool.
 *
 * Cognito forwards selected request data to AWS WAF for the classic hosted
 * UI, managed login, and user-pool API endpoints. Association is
 * `wafv2:AssociateWebACL`; Cognito has no separate association API.
 *
 * AWSManagedRulesCommonRuleSet is omitted. Its body-size rules are a frequent
 * source of false positives on Cognito API calls, and managed login does not
 * forward the request body. Known-bad-inputs and IP reputation are included
 * because they target exploit payloads and address reputation rather than
 * request shape. Watch sampled requests during the migration window.
 *
 * @see https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-waf.html
 */
export class UserPoolWebAcl extends Construct {
  readonly webAcl: wafv2.CfnWebACL;

  constructor(scope: Construct, id: string, props: UserPoolWebAclProps) {
    super(scope, id);
    const stack = Stack.of(this);

    this.webAcl = new wafv2.CfnWebACL(this, 'WebAcl', {
      name: `cognito-migration-${stack.stackName}`.slice(0, 128),
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      description:
        'Example web ACL for the Cognito migration demo. The rate limit is not a measured baseline.',
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: 'CognitoMigrationWebAcl',
        sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: 'ExampleIpRateLimit',
          priority: 10,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: EXAMPLE_WAF_RATE_LIMIT,
              aggregateKeyType: 'IP',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'ExampleIpRateLimit',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'AmazonIpReputation',
          priority: 20,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesAmazonIpReputationList',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'AmazonIpReputation',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'KnownBadInputs',
          priority: 30,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesKnownBadInputsRuleSet',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'KnownBadInputs',
            sampledRequestsEnabled: true,
          },
        },
      ],
    });

    const association = new wafv2.CfnWebACLAssociation(this, 'Association', {
      resourceArn: props.userPool.userPoolArn,
      webAclArn: this.webAcl.attrArn,
    });
    association.node.addDependency(this.webAcl);
  }
}
