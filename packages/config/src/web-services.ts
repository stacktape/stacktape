import type { DomainConfiguration, ResourceOverrides, SimpleServiceContainer } from './shared';
import type { ApplicationLoadBalancerAlarm, HttpApiGatewayAlarm } from './alarms';
import type { ApplicationLoadBalancer } from './application-load-balancers';
import type { CdnConfiguration } from './cdn';
import type { HttpApiCorsConfig, HttpApiGateway } from './http-api-gateways';
import type { ContainerWorkloadDeploymentConfig } from './multi-container-workloads';
import type { NetworkLoadBalancer } from './network-load-balancer';
/**
 * #### A container running 24/7 with a public HTTPS URL.
 *
 * ---
 *
 * Use for APIs, web apps, and any service that needs to be always-on and reachable from the internet.
 * Includes TLS/SSL, auto-scaling, health checks, and zero-downtime deployments.
 */
export interface WebService {
  type: 'web-service';
  properties: WebServiceProps;
  overrides?: ResourceOverrides;
}


export interface WebServiceProps extends SimpleServiceContainer {
  /**
   * #### Update code inside running containers when eligible. Off by default, including production.
   *
   * Supports Node.js js-bundle and Python requirements.txt buildpack web services, on x86 Fargate behind an HTTP API
   * or an application load balancer, without configured health checks or side containers. The application must honor
   * PORT. Behind a load balancer, new code must pass its health check path before and after the switch.
   * Each service opts in separately. Autoscaling maximum plus deployment surge must fit within 10 tasks per service.
   * All changed services use images if any cannot swap. Python requires hash-locked requirements without local dependencies
   * or custom build/install steps; other Python packaging uses images.
   *
   * Old and new processes share task memory during the switch. A sudden memory increase can
   * fail in-flight requests. A kernel peak-memory screen rejects risky swaps and uses an image deploy.
   * Dependency, environment, runtime and configuration changes also use image deploys.
   * See https://docs.stacktape.com/deployment-and-lifecycle/code-swap/ for limits and recovery.
   *
   * @default false
   */
  codeSwap?: boolean;

  /**
   * #### Port your application listens on. Injected as the `PORT` env var, and traffic is routed to it.
   *
   * ---
   *
   * Set it when your app listens on a fixed port (for example `app.listen(8080)` or a Spring Boot default) instead
   * of reading `PORT`. Not used with `network-load-balancer`, whose `ports[].containerPort` sets the container port.
   *
   * Changing it on a deployed service replaces the load balancer target group (or the API gateway integration),
   * which briefly interrupts traffic during the update.
   *
   * @default 3000
   */
  port?: number;
  /**
   * #### CORS settings. Overrides any CORS headers from your application.
   *
   * ---
   *
   * Only works with `http-api-gateway` load balancing (the default).
   */
  cors?: HttpApiCorsConfig;
  /**
   * #### Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates.
   *
   * ---
   *
   * Your domain must be added as a Route53 hosted zone in your AWS account first.
   */
  customDomains?: DomainConfiguration[];
  /**
   * #### How traffic reaches your containers. Affects pricing, features, and protocol support.
   *
   * ---
   *
   * - **`http-api-gateway`** (default): Pay-per-request (~$1/million requests). Best for most apps.
   *   Cheapest at low traffic, but costs grow with volume.
   *
   * - **`application-load-balancer`**: Flat ~$18/month + usage. Required for gradual deployments
   *   (`deployment`), top-level firewalls (`useFirewall`), and WebSocket support.
   *   More cost-effective above ~500k requests/day. AWS Free Tier eligible.
   *
   * - **`network-load-balancer`**: For non-HTTP traffic (TCP/TLS) like MQTT, game servers, or custom protocols.
   *   Requires explicit `ports` configuration. Does not support CDN, top-level firewall, or gradual deployments.
   */
  loadBalancing?: WebServiceHttpApiGatewayLoadBalancing | WebServiceAlbLoadBalancing | WebServiceNlbLoadBalancing;
  /**
   * #### Put a CDN (CloudFront) in front of this service for caching and lower latency worldwide.
   */
  cdn?: CdnConfiguration;
  /**
   * #### Alarms for this service (merged with global alarms from the Stacktape Console).
   */
  alarms?: (HttpApiGatewayAlarm | ApplicationLoadBalancerAlarm)[];
  /**
   * #### Global alarm names to exclude from this service.
   */
  disabledGlobalAlarms?: string[];
  /**
   * #### Gradual traffic shifting for safe deployments (canary, linear, or all-at-once).
   *
   * ---
   *
   * Requires `loadBalancing` type `application-load-balancer`.
   */
  deployment?: ContainerWorkloadDeploymentConfig;
  /**
   * #### Name of a `web-app-firewall` resource to protect this service from common web exploits.
   *
   * ---
   *
   * Attaches a regional firewall directly to the service's application load balancer.
   * Requires `loadBalancing` type `application-load-balancer`.
   *
   * To protect a CDN-enabled service at CloudFront instead, use `cdn.useFirewall`
   * with a `web-app-firewall` resource whose `scope` is `cdn`.
   */
  useFirewall?: string;
}


/** #### Expose the service through an HTTP API Gateway, billed per request. */
export interface WebServiceHttpApiGatewayLoadBalancing {
  type: HttpApiGateway['type'];
}


/** #### Expose the service through an Application Load Balancer, for a flat monthly price plus usage. */
export interface WebServiceAlbLoadBalancing {
  type: ApplicationLoadBalancer['type'];
  properties?: WebServiceAlbLoadBalancingProps;
}


export interface WebServiceAlbLoadBalancingProps {
  /**
   * #### Path the load balancer pings to check container health.
   *
   * @default /
   */
  healthcheckPath?: string;
  /**
   * #### Seconds between health checks.
   *
   * @default 5
   */
  healthcheckInterval?: number;
  /**
   * #### Seconds before a health check is considered failed.
   *
   * @default 4
   */
  healthcheckTimeout?: number;
}


/** #### Expose the service through a Network Load Balancer, for TCP and TLS traffic. */
export interface WebServiceNlbLoadBalancing {
  type: NetworkLoadBalancer['type'];
  properties: WebServiceNlbLoadBalancingProps;
}


export interface WebServiceNlbLoadBalancingProps {
  /**
   * #### Health check path (only used when `healthCheckProtocol` is `HTTP`).
   *
   * @default /
   */
  healthcheckPath?: string;
  /**
   * #### Seconds between health checks (5-300).
   *
   * @default 5
   */
  healthcheckInterval?: number;
  /**
   * #### Seconds before a health check is considered failed (2-120).
   *
   * @default 4
   */
  healthcheckTimeout?: number;
  /**
   * #### Health check protocol: `TCP` (port check) or `HTTP` (path check).
   *
   * @default TCP
   */
  healthCheckProtocol?: 'HTTP' | 'TCP';
  /**
   * #### Health check port. Defaults to the traffic port.
   */
  healthCheckPort?: number;
  ports: WebServiceNlbLoadBalancingPort[];
}


export interface WebServiceNlbLoadBalancingPort {
  /**
   * #### Public port exposed by the load balancer.
   */
  port: number;
  /**
   * #### Protocol: `TLS` (encrypted) or `TCP` (raw).
   *
   * @default TLS
   */
  protocol?: 'TCP' | 'TLS';
  /**
   * #### Port on the container that receives the traffic. Defaults to `port`.
   */
  containerPort?: number;
}
