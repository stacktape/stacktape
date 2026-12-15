import type * as AgentCore from '@stacktape/config/agentcore';
import type * as AlarmMetrics from '@stacktape/config/alarm-metrics';
import type * as Alarms from '@stacktape/config/alarms';
import type * as LoadBalancers from '@stacktape/config/application-load-balancers';
import type * as AppSync from '@stacktape/config/appsync-apis';
import type * as Buckets from '@stacktape/config/buckets';
import type * as Cdn from '@stacktape/config/cdn';
import type * as Artifacts from '@stacktape/config/deployment-artifacts';
import type * as Events from '@stacktape/config/events';
import type * as Functions from '@stacktape/config/functions';
import type * as LogForwarding from '@stacktape/config/log-forwarding';
import type * as Containers from '@stacktape/config/multi-container-workloads';
import type * as Notifications from '@stacktape/config/notification-channels';
import type * as PrivateServices from '@stacktape/config/private-services';
import type * as Redis from '@stacktape/config/redis';
import type * as Databases from '@stacktape/config/relational-databases';
import type * as Shared from '@stacktape/config/shared';
import type * as Queues from '@stacktape/config/sqs-queues';
import type * as Synthetic from '@stacktape/config/synthetic-tests';
import type * as Uptime from '@stacktape/config/uptime-checks';
import type * as UserIntegrations from '@stacktape/config/user-integrations';
import type * as UserPools from '@stacktape/config/user-pools';
import type * as Firewall from '@stacktape/config/web-app-firewall';
import type * as WebServices from '@stacktape/config/web-services';
import {
  BaseTypeOnly,
  type WithAuthoringNamedResourceReferences,
  type WithAuthoringResourceReferences
} from './config.js';

/** A `{ type: '...', properties?: ... }` alternative of the authored configuration model. */
export type ConfigOption = { type: string; properties?: object };

/** The constructor argument: the authored properties, with resource objects accepted where the model takes a name. */
export type OptionClassProperties<Properties> = 'connectTo' extends keyof Properties
  ? WithAuthoringResourceReferences<WithAuthoringNamedResourceReferences<Properties>>
  : WithAuthoringNamedResourceReferences<Properties>;

type AuthoredProperties<Option extends ConfigOption> = OptionClassProperties<NonNullable<Option['properties']>>;

// Interfaces rather than inline constructor types: the compiler names them in declarations instead of expanding the
// properties of every option.
export interface ClassWithProperties<Option extends ConfigOption, Type extends string> {
  new (
    properties: AuthoredProperties<Option>
  ): BaseTypeOnly<Type> & { readonly properties: AuthoredProperties<Option> };
}
export interface ClassWithOptionalProperties<Option extends ConfigOption, Type extends string> {
  new (
    properties?: AuthoredProperties<Option>
  ): BaseTypeOnly<Type> & { readonly properties?: AuthoredProperties<Option> };
}
export interface ClassWithoutProperties<Type extends string> {
  new (): BaseTypeOnly<Type>;
}
export type OptionClass<Option extends ConfigOption, Type extends string> = 'properties' extends keyof Option
  ? Option extends { properties: object }
    ? ClassWithProperties<Option, Type>
    : ClassWithOptionalProperties<Option, Type>
  : ClassWithoutProperties<Type>;

/**
 * The base of one option class. `Option` is the authored interface the class stands for, so a `type` the interface does
 * not have is a compile error and the constructor takes exactly its properties.
 *
 * `AlsoUsedFor` names further interfaces the same class stands for, when the model describes one option separately for
 * two places. It must accept everything the class can hold.
 *
 * The CLI's generators read these declarations for everything else: the published constructors and their
 * documentation, and the map in `../generated/config-classes.ts` the YAML converter uses. They fail when an option of
 * the model has no class here.
 */
const optionClass =
  <Option extends AlsoUsedFor & ConfigOption, AlsoUsedFor = unknown>() =>
  <const Type extends Option['type']>(type: Type): OptionClass<Option, Type> =>
    class extends BaseTypeOnly<Type> {
      declare readonly properties?: object;

      constructor(properties?: object) {
        super(type);
        if (properties !== undefined) Object.assign(this, { properties });
      }
    } as unknown as OptionClass<Option, Type>;

// Database engines
export class RdsEnginePostgres extends optionClass<Databases.RdsEngine>()('postgres') {}
export class RdsEngineMariadb extends optionClass<Databases.RdsEngine>()('mariadb') {}
export class RdsEngineMysql extends optionClass<Databases.RdsEngine>()('mysql') {}
export class RdsEngineOracleEE extends optionClass<Databases.RdsEngine>()('oracle-ee') {}
export class RdsEngineOracleSE2 extends optionClass<Databases.RdsEngine>()('oracle-se2') {}
export class RdsEngineSqlServerEE extends optionClass<Databases.RdsEngine>()('sqlserver-ee') {}
export class RdsEngineSqlServerEX extends optionClass<Databases.RdsEngine>()('sqlserver-ex') {}
export class RdsEngineSqlServerSE extends optionClass<Databases.RdsEngine>()('sqlserver-se') {}
export class RdsEngineSqlServerWeb extends optionClass<Databases.RdsEngine>()('sqlserver-web') {}
export class AuroraEnginePostgresql extends optionClass<Databases.AuroraEngine>()('aurora-postgresql') {}
export class AuroraEngineMysql extends optionClass<Databases.AuroraEngine>()('aurora-mysql') {}
export class AuroraServerlessV2EnginePostgresql extends optionClass<Databases.AuroraServerlessV2Engine>()(
  'aurora-postgresql-serverless-v2'
) {}
export class AuroraServerlessV2EngineMysql extends optionClass<Databases.AuroraServerlessV2Engine>()(
  'aurora-mysql-serverless-v2'
) {}

// Redis engines
export class ValkeyServerlessEngine extends optionClass<Redis.ValkeyServerlessEngine>()('valkey-serverless') {}
export class ValkeyEngine extends optionClass<Redis.ValkeyEngine>()('valkey') {}
export class RedisOssEngine extends optionClass<Redis.RedisOssEngine>()('redis') {}

// Lambda packaging
export class JsBundleLambdaPackaging extends optionClass<Artifacts.JsBundleLambdaPackaging>()('js-bundle') {}
export class BuildpackLambdaPackaging extends optionClass<Artifacts.BuildpackLambdaPackaging>()('buildpack') {}
export class CustomArtifactLambdaPackaging extends optionClass<Artifacts.CustomArtifactLambdaPackaging>()(
  'custom-artifact'
) {}

// Container packaging
export class JsBundleImagePackaging extends optionClass<
  Artifacts.JsBundleCwImagePackaging,
  Artifacts.JsBundleBjImagePackaging
>()('js-bundle') {}
export class BuildpackImagePackaging extends optionClass<
  Artifacts.BuildpackCwImagePackaging,
  Artifacts.BuildpackBjImagePackaging
>()('buildpack') {}
export class DockerfilePackaging extends optionClass<
  Artifacts.DockerfileCwImagePackaging,
  Artifacts.DockerfileBjImagePackaging
>()('dockerfile') {}
export class PrebuiltImagePackaging extends optionClass<
  Artifacts.PrebuiltCwImagePackaging,
  Artifacts.PrebuiltBjImagePackaging
>()('prebuilt-image') {}

// Function events
export class HttpApiIntegration extends optionClass<Events.HttpApiIntegration>()('http-api-gateway') {}
export class AppSyncApiIntegration extends optionClass<Events.AppSyncApiIntegration>()('appsync-api') {}
export class WebSocketApiIntegration extends optionClass<Events.WebSocketApiIntegration>()('websocket-api-gateway') {}
export class S3Integration extends optionClass<Events.S3Integration>()('s3') {}
export class ScheduleIntegration extends optionClass<Events.ScheduleIntegration>()('schedule') {}
export class SnsIntegration extends optionClass<Events.SnsIntegration>()('sns') {}
export class SqsIntegration extends optionClass<Events.SqsIntegration>()('sqs') {}
export class KinesisIntegration extends optionClass<Events.KinesisIntegration>()('kinesis-stream') {}
export class DynamoDbIntegration extends optionClass<Events.DynamoDbIntegration>()('dynamo-db-stream') {}
export class CloudwatchLogIntegration extends optionClass<Events.CloudwatchLogIntegration>()('cloudwatch-log') {}
export class ApplicationLoadBalancerIntegration extends optionClass<Events.ApplicationLoadBalancerIntegration>()(
  'application-load-balancer'
) {}
export class EventBusIntegration extends optionClass<Events.EventBusIntegration>()('event-bus') {}
export class KafkaTopicIntegration extends optionClass<Events.KafkaTopicIntegration>()('kafka-topic') {}
export class AlarmIntegration extends optionClass<Events.AlarmIntegration>()('cloudwatch-alarm') {}
export class IotIntegration extends optionClass<Events.IotIntegration>()('iot') {}

// Kafka authentication
export class KafkaBasicAuth extends optionClass<Events.KafkaSASLAuth>()('BASIC_AUTH') {}
export class KafkaSaslScram256Auth extends optionClass<Events.KafkaSASLAuth>()('SASL_SCRAM_256_AUTH') {}
export class KafkaSaslScram512Auth extends optionClass<Events.KafkaSASLAuth>()('SASL_SCRAM_512_AUTH') {}
export class KafkaMtlsAuth extends optionClass<Events.KafkaMTLSAuth>()('MTLS') {}

// Queue events
export class SqsQueueEventBusIntegration extends optionClass<Queues.SqsQueueEventBusIntegration>()('event-bus') {}

// Container events
export class MultiContainerWorkloadHttpApiIntegration extends optionClass<Events.ContainerWorkloadHttpApiIntegration>()(
  'http-api-gateway'
) {}
export class MultiContainerWorkloadLoadBalancerIntegration extends optionClass<Events.ContainerWorkloadLoadBalancerIntegration>()(
  'application-load-balancer'
) {}
export class MultiContainerWorkloadNetworkLoadBalancerIntegration extends optionClass<Events.ContainerWorkloadNetworkLoadBalancerIntegration>()(
  'network-load-balancer'
) {}
export class MultiContainerWorkloadInternalIntegration extends optionClass<Events.ContainerWorkloadInternalIntegration>()(
  'workload-internal'
) {}
export class MultiContainerWorkloadServiceConnectIntegration extends optionClass<Events.ContainerWorkloadServiceConnectIntegration>()(
  'service-connect'
) {}

// Service load balancing
export class WebServiceHttpApiGatewayLoadBalancing extends optionClass<WebServices.WebServiceHttpApiGatewayLoadBalancing>()(
  'http-api-gateway'
) {}
export class WebServiceAlbLoadBalancing extends optionClass<WebServices.WebServiceAlbLoadBalancing>()(
  'application-load-balancer'
) {}
export class WebServiceNlbLoadBalancing extends optionClass<WebServices.WebServiceNlbLoadBalancing>()(
  'network-load-balancer'
) {}
export class PrivateServiceServiceConnectLoadBalancing extends optionClass<PrivateServices.PrivateServiceLoadBalancing>()(
  'service-connect'
) {}
export class PrivateServiceAlbLoadBalancing extends optionClass<PrivateServices.PrivateServiceLoadBalancing>()(
  'application-load-balancer'
) {}
export class ApplicationLoadBalancerRedirect extends optionClass<LoadBalancers.LbRedirect>()('redirect') {}

// CDN routes
export class CdnLoadBalancerRoute extends optionClass<Cdn.CdnLoadBalancerRoute>()('application-load-balancer') {}
export class CdnHttpApiGatewayRoute extends optionClass<Cdn.CdnHttpApiGatewayRoute>()('http-api-gateway') {}
export class CdnLambdaFunctionRoute extends optionClass<Cdn.CdnLambdaFunctionRoute>()('function') {}
export class CdnCustomDomainRoute extends optionClass<Cdn.CdnCustomDomainRoute>()('custom-origin') {}
export class CdnBucketRoute extends optionClass<Cdn.CdnBucketRoute>()('bucket') {}

// Web app firewall rules
export class ManagedRuleGroup extends optionClass<Firewall.ManagedRuleGroup>()('managed-rule-group') {}
export class CustomRuleGroup extends optionClass<Firewall.CustomRuleGroup>()('custom-rule-group') {}
export class RateBasedRule extends optionClass<Firewall.RateBasedStatement>()('rate-based-rule') {}

// Authorizers and authentication
export class CognitoAuthorizer extends optionClass<UserPools.CognitoAuthorizer>()('cognito') {}
export class LambdaAuthorizer extends optionClass<UserPools.LambdaAuthorizer>()('lambda') {}
export class IamAuthorizer extends optionClass<UserPools.IamAuthorizer>()('aws-iam') {}
export class WebSocketLambdaAuthorizer extends optionClass<Events.WebSocketLambdaAuthorizer>()('lambda') {}
export class WebSocketIamAuthorizer extends optionClass<Events.WebSocketIamAuthorizer>()('aws-iam') {}
export class AppSyncUserAuthPoolAuthentication extends optionClass<AppSync.AppSyncUserAuthPoolAuthentication>()(
  'user-auth-pool'
) {}
export class AppSyncApiKeyAuthentication extends optionClass<AppSync.AppSyncApiKeyAuthentication>()('api-key') {}
export class AppSyncIamAuthentication extends optionClass<AppSync.AppSyncIamAuthentication>()('aws-iam') {}
export class AgentCoreGatewayJwtAuthorizer extends optionClass<AgentCore.AgentCoreGatewayJwtAuthorizer>()('jwt') {}
export class AgentCoreGatewayNoAuthorizer extends optionClass<AgentCore.AgentCoreGatewayNoAuthorizer>()('none') {}

// Scripts
export class LocalScript extends optionClass<Shared.LocalScript>()('local-script') {}
export class BastionScript extends optionClass<Shared.BastionScript>()('bastion-script') {}
export class LocalScriptWithBastionTunneling extends optionClass<Shared.LocalScriptWithBastionTunneling>()(
  'local-script-with-bastion-tunneling'
) {}

// Log forwarding
export class HttpEndpointLogForwarding extends optionClass<LogForwarding.HttpEndpointLogForwarding>()(
  'http-endpoint'
) {}
export class HighlightLogForwarding extends optionClass<LogForwarding.HighlightLogForwarding>()('highlight') {}
export class DatadogLogForwarding extends optionClass<LogForwarding.DatadogLogForwarding>()('datadog') {}

// Bucket lifecycle rules
export class ExpirationLifecycleRule extends optionClass<Buckets.Expiration>()('expiration') {}
export class NonCurrentVersionExpirationLifecycleRule extends optionClass<Buckets.NonCurrentVersionExpiration>()(
  'non-current-version-expiration'
) {}
export class ClassTransitionLifecycleRule extends optionClass<Buckets.ClassTransition>()('class-transition') {}
export class NonCurrentVersionClassTransitionLifecycleRule extends optionClass<Buckets.NonCurrentVersionClassTransition>()(
  'non-current-version-class-transition'
) {}
export class AbortIncompleteMultipartUploadLifecycleRule extends optionClass<Buckets.AbortIncompleteMultipartUpload>()(
  'abort-incomplete-multipart-upload'
) {}

// Volume mounts
export class ContainerEfsMount extends optionClass<Containers.ContainerEfsMount>()('efs') {}
export class LambdaEfsMount extends optionClass<Functions.LambdaEfsMount>()('efs') {}
export class LambdaS3FilesMount extends optionClass<Functions.LambdaS3FilesMount>()('s3files') {}

// Notification channels
export class SlackIntegration extends optionClass<UserIntegrations.SlackIntegration>()('slack') {}
export class SlackAppIntegration extends optionClass<UserIntegrations.SlackAppIntegration>()('slack-app') {}
export class MsTeamsIntegration extends optionClass<UserIntegrations.MsTeamsIntegration>()('ms-teams') {}
export class DiscordIntegration extends optionClass<UserIntegrations.DiscordIntegration>()('discord') {}
export class EmailIntegration extends optionClass<UserIntegrations.EmailIntegration>()('email') {}
export class WebhookIntegration extends optionClass<UserIntegrations.WebhookIntegration>()('webhook') {}
export class ConsoleChannelIntegration extends optionClass<Notifications.ConsoleChannelIntegration>()(
  'console-channel'
) {}

// Uptime check assertions
export class StatusCodeAssertion extends optionClass<Uptime.StatusCodeAssertion>()('status-code') {}
export class BodyContainsAssertion extends optionClass<Uptime.BodyContainsAssertion>()('body-contains') {}

// Synthetic tests
export class SyntheticBrowserTest extends optionClass<Synthetic.SyntheticBrowserTest>()('browser') {}
export class SyntheticApiTest extends optionClass<Synthetic.SyntheticApiTest>()('api') {}

// Alarm triggers
export class ApplicationLoadBalancerCustomTrigger extends optionClass<AlarmMetrics.ApplicationLoadBalancerCustomTrigger>()(
  'application-load-balancer-custom'
) {}
export class ApplicationLoadBalancerErrorRateTrigger extends optionClass<Alarms.ApplicationLoadBalancerErrorRateTrigger>()(
  'application-load-balancer-error-rate'
) {}
export class ApplicationLoadBalancerUnhealthyTargetsTrigger extends optionClass<Alarms.ApplicationLoadBalancerUnhealthyTargetsTrigger>()(
  'application-load-balancer-unhealthy-targets'
) {}
export class HttpApiGatewayErrorRateTrigger extends optionClass<Alarms.HttpApiGatewayErrorRateTrigger>()(
  'http-api-gateway-error-rate'
) {}
export class HttpApiGatewayLatencyTrigger extends optionClass<Alarms.HttpApiGatewayLatencyTrigger>()(
  'http-api-gateway-latency'
) {}
export class RelationalDatabaseReadLatencyTrigger extends optionClass<Alarms.RelationalDatabaseReadLatencyTrigger>()(
  'database-read-latency'
) {}
export class RelationalDatabaseWriteLatencyTrigger extends optionClass<Alarms.RelationalDatabaseWriteLatencyTrigger>()(
  'database-write-latency'
) {}
export class RelationalDatabaseCPUUtilizationTrigger extends optionClass<Alarms.RelationalDatabaseCPUUtilizationTrigger>()(
  'database-cpu-utilization'
) {}
export class RelationalDatabaseFreeStorageTrigger extends optionClass<Alarms.RelationalDatabaseFreeStorageTrigger>()(
  'database-free-storage'
) {}
export class RelationalDatabaseFreeMemoryTrigger extends optionClass<Alarms.RelationalDatabaseFreeMemoryTrigger>()(
  'database-free-memory'
) {}
export class RelationalDatabaseConnectionCountTrigger extends optionClass<Alarms.RelationalDatabaseConnectionCountTrigger>()(
  'database-connection-count'
) {}
export class SqsQueueReceivedMessagesCountTrigger extends optionClass<Alarms.SqsQueueReceivedMessagesCountTrigger>()(
  'sqs-queue-received-messages-count'
) {}
export class SqsQueueNotEmptyTrigger extends optionClass<Alarms.SqsQueueNotEmptyTrigger>()('sqs-queue-not-empty') {}
export class DurableWorkflowFailedRunsTrigger extends optionClass<Alarms.DurableWorkflowFailedRunsTrigger>()(
  'durable-workflow-failed-runs'
) {}
export class DurableWorkflowTimedOutRunsTrigger extends optionClass<Alarms.DurableWorkflowTimedOutRunsTrigger>()(
  'durable-workflow-timed-out-runs'
) {}
export class LambdaErrorRateTrigger extends optionClass<Alarms.LambdaErrorRateTrigger>()('lambda-error-rate') {}
export class LambdaDurationTrigger extends optionClass<Alarms.LambdaDurationTrigger>()('lambda-duration') {}
