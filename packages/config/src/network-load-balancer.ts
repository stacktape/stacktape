import type { DomainConfiguration, ResourceOverrides } from './shared';
/**
 * #### TCP/TLS load balancer for non-HTTP traffic (MQTT, game servers, custom protocols).
 *
 * ---
 *
 * Handles millions of connections with ultra-low latency. Use when you need raw TCP/TLS
 * instead of HTTP routing. Does not support CDN, firewall, or gradual deployments.
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   gameTrafficLb:
 *     type: network-load-balancer
 *     properties:
 *       interface: internet
 *       listeners:
 *         - protocol: TCP
 *           port: 9000
 *   # stp-end-focus
 *
 *   gameServer:
 *     type: multi-container-workload
 *     properties:
 *       resources:
 *         cpu: 0.5
 *         memory: 1024
 *       containers:
 *         - name: udp-game-server
 *           packaging:
 *             type: js-bundle
 *             properties:
 *               entryfilePath: src/server.ts
 *           environment:
 *             - name: PORT
 *               value: 9000
 *           events:
 *             - type: network-load-balancer
 *               properties:
 *                 containerPort: 9000
 *                 loadBalancerName: gameTrafficLb
 *                 listenerPort: 9000
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { NetworkLoadBalancer, MultiContainerWorkload, defineConfig } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   // stp-focus
 *   const gameTrafficLb = new NetworkLoadBalancer({
 *     interface: 'internet',
 *     listeners: [{ protocol: 'TCP', port: 9000 }]
 *   });
 *   // stp-end-focus
 *
 *   const gameServer = new MultiContainerWorkload({
 *     resources: { cpu: 0.5, memory: 1024 },
 *     containers: [
 *       {
 *         name: 'udp-game-server',
 *         packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/server.ts' } },
 *         environment: { PORT: 9000 },
 *         events: [
 *           {
 *             type: 'network-load-balancer',
 *             properties: { containerPort: 9000, loadBalancerName: 'gameTrafficLb', listenerPort: 9000 }
 *           }
 *         ]
 *       }
 *     ]
 *   });
 *
 *   return { resources: { gameTrafficLb, gameServer } };
 * });
 * ```
 */
export interface NetworkLoadBalancer {
  type: 'network-load-balancer';
  properties: NetworkLoadBalancerProps;
  overrides?: ResourceOverrides;
}


export interface NetworkLoadBalancerProps {
  /**
   * #### `internet` (public) or `internal` (VPC-only).
   *
   * @default internet
   */
  interface?: 'internet' | 'internal';
  /**
   * #### Custom domains.
   *
   * ---
   *
   * By default, Stacktape creates DNS records and TLS certificates for each domain.
   * If you manage DNS yourself, set `disableDnsRecordCreation` and provide `customCertificateArn`.
   *
   * Backward compatible format `string[]` is still supported.
   */
  customDomains?: DomainConfiguration[] | string[];
  /**
   * #### Listeners define which ports and protocols (TCP/TLS) this load balancer accepts traffic on.
   */
  listeners: NetworkLoadBalancerListener[];
  // /**
  //  * #### Enables HTTPS on the load balancer (default load balancer listener)
  //  * ---
  //  * - If set to true:
  //  *   - load balancer uses HTTPS protocol for the incoming connection
  //  *   - all incoming HTTP protocol connections are redirected to the HTTPS
  //  * - To use this property, you also need to specify custom domain in `customDomains` property
  //  */
  // useHttps?: boolean;
  // /**
  //  * #### Additional alarms associated with this resource
  //  * ---
  //  * - These alarms will be merged with the alarms configured globally in the [console](https://console.stacktape.com/alarms)
  //  */
  // alarms?: NetworkLoadBalancerAlarm[];
  // /**
  //  * #### Disables globally configured alarms specifically for this resource
  //  * ---
  //  * - List of alarm names as configured in the [console](https://console.stacktape.com/alarms)
  //  */
  // disabledGlobalAlarms?: string[];
  // /**
  //  * #### Name of the 'web-app-firewall' resource to use for this load balancer
  //  * ---
  //  * - You can use `web-app-firewall` to protect your resources from common web exploits that could affect application availability, compromise security, or consume excessive resources.
  //  * - Web app firewall protects your application by filtering dangerous requests coming to your app.
  //  *   You can read more about the firewall [in our docs](https://docs.stacktape.com/resources/security/web-application-firewall/).
  //  */
  // useFirewall?: string;
}


export interface NetworkLoadBalancerListener {
  /**
   * #### `TCP` (raw) or `TLS` (encrypted). TLS requires a certificate (auto-created with `customDomains` or via `customCertificateArns`).
   */
  protocol: 'TCP' | 'TLS';
  /**
   * #### Port this listener accepts traffic on.
   */
  port: number;
  /**
   * #### ARNs of your own ACM certificates. Not needed if using `customDomains` or TCP protocol.
   */
  customCertificateArns?: string[];
  /**
   * #### Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed.
   */
  whitelistIps?: string[];
}
