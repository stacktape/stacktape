export interface CloudWatchLogGroupOptions {
  /**
   * #### Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.
   *
   * `infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription
   * filters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is
   * created, so use this for new resources or stages.
   *
   * @default standard
   */
  logClass?: 'standard' | 'infrequent-access';
}

export interface LogForwardingBase extends CloudWatchLogGroupOptions {
  /**
   * #### Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint).
   *
   * ---
   *
   * Uses Kinesis Data Firehose (~$0.03/GB). Failed deliveries go to a backup S3 bucket.
   */
  logForwarding?: HttpEndpointLogForwarding | HighlightLogForwarding | DatadogLogForwarding;
}


/** #### Forward logs to your own HTTPS endpoint. */
export interface HttpEndpointLogForwarding {
  type: 'http-endpoint';
  properties: HttpEndpointLogForwardingProps;
}


export interface HttpEndpointLogForwardingProps {
  /**
   * #### HTTPS endpoint URL where logs are sent.
   */
  endpointUrl: string;
  /**
   * #### Compress request body with GZIP to reduce transfer costs.
   *
   * @default false
   */
  gzipEncodingEnabled?: boolean;
  /**
   * #### Extra metadata sent in the `X-Amz-Firehose-Common-Attributes` header.
   */
  parameters?: { [paramName: string]: string };
  /**
   * #### Total retry time (seconds) before sending failed logs to a backup S3 bucket.
   *
   * @default 300
   */
  retryDuration?: number;
  /**
   * #### Auth credential sent in `X-Amz-Firehose-Access-Key` header. Store as `$Secret()` for security.
   */
  accessKey?: string;
}


/** #### Forward logs to Highlight.io. */
export interface HighlightLogForwarding {
  type: 'highlight';
  properties: HighlightLogForwardingProps;
}


export interface HighlightLogForwardingProps {
  /**
   * #### Your Highlight.io project ID (from the Highlight console).
   */
  projectId: string;
  /**
   * #### Highlight.io endpoint. Override for self-hosted or regional endpoints.
   *
   * @default "https://pub.highlight.io/v1/logs/firehose"
   */
  endpointUrl?: string;
}


/** #### Forward logs to Datadog. */
export interface DatadogLogForwarding {
  type: 'datadog';
  properties: DatadogLogForwardingProps;
}


export interface DatadogLogForwardingProps {
  /**
   * #### Your Datadog API key. Store as `$Secret()` for security.
   */
  apiKey: string;
  /**
   * #### Datadog endpoint. Use the EU URL if your account is in the EU region.
   *
   * @default "https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input"
   */
  endpointUrl?: string;
}
