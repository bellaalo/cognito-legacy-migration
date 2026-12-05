import { Duration } from 'aws-cdk-lib';
import type { IUserPool, IUserPoolClient } from 'aws-cdk-lib/aws-cognito';
import {
  Alarm,
  ComparisonOperator,
  Dashboard,
  GraphWidget,
  Metric,
  TreatMissingData,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';
import { FilterPattern, MetricFilter } from 'aws-cdk-lib/aws-logs';
import type { ILogGroup } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

export const MIGRATION_METRIC_NAMESPACE = 'LegacyMigrationDemo';

export interface MigrationMonitoringProps {
  readonly logGroup: ILogGroup;
  readonly migrateFn: IFunction;
  readonly userPool: IUserPool;
  readonly migrationClient: IUserPoolClient;
}

/**
 * Alarms in this construct fire on any error, throttle, or legacy-store
 * failure. Those thresholds are any-occurrence signals. They are not service
 * level objectives and they are not derived from a load test.
 *
 * Sign-in success rate is intentionally not alarmed here. `SignInSuccesses`
 * publishes 1 or 0 per request; the percentage is the Average statistic, and
 * a useful threshold depends on the traffic you have not measured yet.
 */
export class MigrationMonitoring extends Construct {
  readonly alarmTopic: Topic;

  constructor(scope: Construct, id: string, props: MigrationMonitoringProps) {
    super(scope, id);

    this.alarmTopic = new Topic(this, 'AlarmTopic', {
      displayName: 'Cognito legacy migration demo alarms',
    });

    const migrated = this.metricFilter('Migrated', props.logGroup, 'migrated', 'UsersMigrated');
    const rejected = this.metricFilter('Rejected', props.logGroup, 'rejected', 'UsersRejected');
    const failed = this.metricFilter(
      'DependencyFailure',
      props.logGroup,
      'dependency_failure',
      'DependencyFailures',
    );

    const signInThrottles = new Metric({
      namespace: 'AWS/Cognito',
      metricName: 'SignInThrottles',
      dimensionsMap: {
        UserPool: props.userPool.userPoolId,
        UserPoolClient: props.migrationClient.userPoolClientId,
      },
      statistic: 'Sum',
      period: Duration.minutes(1),
    });
    const signInSuccesses = new Metric({
      namespace: 'AWS/Cognito',
      metricName: 'SignInSuccesses',
      dimensionsMap: {
        UserPool: props.userPool.userPoolId,
        UserPoolClient: props.migrationClient.userPoolClientId,
      },
      statistic: 'Average',
      period: Duration.minutes(1),
    });

    this.alarm('LambdaErrors', 'Migration function reported at least one error.', props.migrateFn.metricErrors({
      period: Duration.minutes(1),
      statistic: 'Sum',
    }));
    this.alarm('LambdaThrottles', 'Migration function was throttled.', props.migrateFn.metricThrottles({
      period: Duration.minutes(1),
      statistic: 'Sum',
    }));
    this.alarm('SignInThrottles', 'Cognito throttled a sign-in on the migration app client.', signInThrottles);
    this.alarm('DependencyFailures', 'Migration function could not read the legacy directory.', failed);

    new Dashboard(this, 'Dashboard', {
      dashboardName: 'cognito-legacy-migration',
      widgets: [
        [
          new GraphWidget({
            title: 'SignInSuccesses average (1 = success, 0 = failure). Not a recorded baseline.',
            left: [signInSuccesses],
            width: 12,
          }),
          new GraphWidget({
            title: 'SignInThrottles sum',
            left: [signInThrottles],
            width: 12,
          }),
        ],
        [
          new GraphWidget({
            title: 'Migration Lambda invocations, errors, throttles',
            left: [
              props.migrateFn.metricInvocations({ period: Duration.minutes(1), statistic: 'Sum' }),
              props.migrateFn.metricErrors({ period: Duration.minutes(1), statistic: 'Sum' }),
              props.migrateFn.metricThrottles({ period: Duration.minutes(1), statistic: 'Sum' }),
            ],
            width: 12,
          }),
          new GraphWidget({
            title: 'Migration Lambda duration (function-reported, not a benchmark)',
            left: [props.migrateFn.metricDuration({ period: Duration.minutes(1), statistic: 'Maximum' })],
            width: 12,
          }),
        ],
        [
          new GraphWidget({
            title: 'Migration outcomes from redacted logs',
            left: [migrated, rejected, failed],
            width: 24,
          }),
        ],
      ],
    });
  }

  private metricFilter(id: string, logGroup: ILogGroup, outcome: string, metricName: string): Metric {
    const filter = new MetricFilter(this, id, {
      logGroup,
      filterPattern: FilterPattern.stringValue('$.outcome', '=', outcome),
      metricNamespace: MIGRATION_METRIC_NAMESPACE,
      metricName,
      metricValue: '1',
      defaultValue: 0,
    });
    return filter.metric({ statistic: 'Sum', period: Duration.minutes(1) });
  }

  private alarm(id: string, description: string, metric: Metric): void {
    const alarm = new Alarm(this, id, {
      alarmDescription: `${description} Threshold is any occurrence, not a load-test result.`,
      metric,
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    alarm.addAlarmAction(new SnsAction(this.alarmTopic));
  }
}
