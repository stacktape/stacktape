import type { StpAuthorizer } from './user-pools';
/**
 * #### Triggers a container when a request matches the specified conditions on an Application Load Balancer.
 *
 * ---
 *
 * You can route requests based on HTTP method, path, headers, query parameters, and source IP address.
 */
export interface ContainerWorkloadLoadBalancerIntegration {
  type: 'application-load-balancer';
  properties: ContainerWorkloadLoadBalancerIntegrationProps;
}


export interface ContainerWorkloadLoadBalancerIntegrationProps extends ApplicationLoadBalancerIntegrationProps {
  /**
   * #### The container port that will receive traffic from the load balancer.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *           events:
   *             - type: application-load-balancer
   *               properties:
   *                 loadBalancerName: publicAlb
   *                 priority: 1
   *                 paths:
   *                   - '/*'
   *                 # stp-focus
   *                 containerPort: 8080
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } },
   *         events: [
   *           {
   *             type: 'application-load-balancer',
   *             properties: {
   *               loadBalancerName: 'publicAlb',
   *               priority: 1,
   *               paths: ['/*'],
   *               // stp-focus
   *               containerPort: 8080
   *               // stp-end-focus
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, appWorkload } };
   * });
   * ```
   */
  containerPort: number;
}


/**
 * #### Triggers a function when an Application Load Balancer receives a matching HTTP request.
 *
 * ---
 *
 * You can route requests based on HTTP method, path, headers, query parameters, and source IP address.
 */
export interface ApplicationLoadBalancerIntegration {
  /**
   * #### Triggers a function when an Application Load Balancer receives a matching HTTP request.
   *
   * ---
   *
   * You can route requests based on HTTP method, path, headers, query parameters, and source IP address.
   */
  type: 'application-load-balancer';
  properties: ApplicationLoadBalancerIntegrationProps;
}


export interface ApplicationLoadBalancerIntegrationProps {
  /**
   * #### The name of the Application Load Balancer.
   *
   * ---
   *
   * This must reference a load balancer defined in your Stacktape configuration.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             # stp-focus
   *             loadBalancerName: publicAlb
   *             # stp-end-focus
   *             listenerPort: 443
   *             priority: 1
   *             paths:
   *               - /api/users
   *               - '/api/articles/*'
   *             methods:
   *               - GET
   *               - POST
   *             hosts:
   *               - api.example.com
   *               - '*.myapp.com'
   *             headers:
   *               - headerName: X-Tenant-Id
   *                 values:
   *                   - acme-corp
   *                   - globex
   *             queryParams:
   *               - paramName: version
   *                 values:
   *                   - v2
   *             sourceIps:
   *               - 10.0.0.0/16
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           // stp-focus
   *           loadBalancerName: 'publicAlb',
   *           // stp-end-focus
   *           listenerPort: 443,
   *           priority: 1,
   *           paths: ['/api/users', '/api/articles/*'],
   *           methods: ['GET', 'POST'],
   *           hosts: ['api.example.com', '*.myapp.com'],
   *           headers: [{ headerName: 'X-Tenant-Id', values: ['acme-corp', 'globex'] }],
   *           queryParams: [{ paramName: 'version', values: ['v2'] }],
   *           sourceIps: ['10.0.0.0/16']
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  loadBalancerName: string;
  /**
   * #### The port of the load balancer listener to attach to.
   *
   * ---
   *
   * You only need to specify this if the load balancer uses custom listeners.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             # stp-focus
   *             listenerPort: 443
   *             # stp-end-focus
   *             priority: 1
   *             paths:
   *               - /api/users
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           // stp-focus
   *           listenerPort: 443,
   *           // stp-end-focus
   *           priority: 1,
   *           paths: ['/api/users']
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  listenerPort?: number;
  /**
   * #### The priority of this integration rule.
   *
   * ---
   *
   * Load balancer rules are evaluated in order from the lowest priority to the highest.
   * The first rule that matches an incoming request will handle it.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             # stp-focus
   *             priority: 1
   *             # stp-end-focus
   *             paths:
   *               - /api/users
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           // stp-focus
   *           priority: 1,
   *           // stp-end-focus
   *           paths: ['/api/users']
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  priority: number;
  /**
   * #### A list of URL paths that will trigger this integration.
   *
   * ---
   *
   * The request will be routed if its path matches any of the paths in this list.
   * The comparison is case-sensitive and supports `*` and `?` wildcards.
   *
   * Example: `/users`, `/articles/*`
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             # stp-focus
   *             paths:
   *               - /api/users
   *               - '/api/articles/*'
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           // stp-focus
   *           paths: ['/api/users', '/api/articles/*']
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  paths?: string[];
  /**
   * #### A list of HTTP methods that will trigger this integration.
   *
   * ---
   *
   * Example: `GET`, `POST`, `DELETE`
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             # stp-focus
   *             methods:
   *               - GET
   *               - POST
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           // stp-focus
   *           methods: ['GET', 'POST']
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  methods?: string[];
  /**
   * #### A list of hostnames that will trigger this integration.
   *
   * ---
   *
   * The hostname is parsed from the `Host` header of the request.
   * Wildcards (`*` and `?`) are supported.
   *
   * Example: `api.example.com`, `*.myapp.com`
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             # stp-focus
   *             hosts:
   *               - api.example.com
   *               - '*.myapp.com'
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           // stp-focus
   *           hosts: ['api.example.com', '*.myapp.com']
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  hosts?: string[];
  /**
   * #### A list of header conditions that the request must match.
   *
   * ---
   *
   * All header conditions must be met for the request to be routed.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             # stp-focus
   *             headers:
   *               - headerName: X-Tenant-Id
   *                 values:
   *                   - acme-corp
   *                   - globex
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           // stp-focus
   *           headers: [{ headerName: 'X-Tenant-Id', values: ['acme-corp', 'globex'] }]
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  headers?: LbHeaderCondition[];
  /**
   * #### A list of query parameter conditions that the request must match.
   *
   * ---
   *
   * All query parameter conditions must be met for the request to be routed.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             # stp-focus
   *             queryParams:
   *               - paramName: version
   *                 values:
   *                   - v2
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           // stp-focus
   *           queryParams: [{ paramName: 'version', values: ['v2'] }]
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  queryParams?: LbQueryParamCondition[];
  /**
   * #### A list of source IP addresses (in CIDR format) that are allowed to trigger this integration.
   *
   * ---
   *
   * > **Note:** If the client is behind a proxy, this will be the IP address of the proxy.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             # stp-focus
   *             sourceIps:
   *               - 10.0.0.0/16
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           // stp-focus
   *           sourceIps: ['10.0.0.0/16']
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  sourceIps?: string[];
}


export interface LbHeaderCondition {
  /**
   * #### The name of the HTTP header.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             headers:
   *               - # stp-focus
   *                 headerName: X-Tenant-Id
   *                 # stp-end-focus
   *                 values:
   *                   - acme-corp
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           headers: [
   *             {
   *               // stp-focus
   *               headerName: 'X-Tenant-Id',
   *               // stp-end-focus
   *               values: ['acme-corp']
   *             }
   *           ]
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  headerName: string;
  /**
   * #### A list of allowed values for the header.
   *
   * ---
   *
   * The condition is met if the header's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             headers:
   *               - headerName: X-Tenant-Id
   *                 # stp-focus
   *                 values:
   *                   - acme-corp
   *                   - globex
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           headers: [
   *             {
   *               headerName: 'X-Tenant-Id',
   *               // stp-focus
   *               values: ['acme-corp', 'globex']
   *               // stp-end-focus
   *             }
   *           ]
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  values: string[];
}

export interface LbQueryParamCondition {
  /**
   * #### The name of the query parameter.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             queryParams:
   *               - # stp-focus
   *                 paramName: version
   *                 # stp-end-focus
   *                 values:
   *                   - v2
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           queryParams: [
   *             {
   *               // stp-focus
   *               paramName: 'version',
   *               // stp-end-focus
   *               values: ['v2']
   *             }
   *           ]
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  paramName: string;
  /**
   * #### A list of allowed values for the query parameter.
   *
   * ---
   *
   * The condition is met if the query parameter's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicAlb:
   *     type: application-load-balancer
   *     properties: {}
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/api.ts
   *       events:
   *         - type: application-load-balancer
   *           properties:
   *             loadBalancerName: publicAlb
   *             priority: 1
   *             paths:
   *               - /api/users
   *             queryParams:
   *               - paramName: version
   *                 # stp-focus
   *                 values:
   *                   - v2
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, ApplicationLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicAlb = new ApplicationLoadBalancer({});
   *   const apiFunction = new LambdaFunction({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
   *     events: [
   *       {
   *         type: 'application-load-balancer',
   *         properties: {
   *           loadBalancerName: 'publicAlb',
   *           priority: 1,
   *           paths: ['/api/users'],
   *           queryParams: [
   *             {
   *               paramName: 'version',
   *               // stp-focus
   *               values: ['v2']
   *               // stp-end-focus
   *             }
   *           ]
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { publicAlb, apiFunction } };
   * });
   * ```
   */
  values: string[];
}

export interface ContainerWorkloadHttpApiIntegrationProps extends HttpApiIntegrationProps {
  /**
   * #### The container port that will receive traffic from the API Gateway.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   publicApi:
   *     type: http-api-gateway
   *     properties: {}
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *           events:
   *             - type: http-api-gateway
   *               properties:
   *                 httpApiGatewayName: publicApi
   *                 method: '*'
   *                 path: '/{proxy+}'
   *                 # stp-focus
   *                 containerPort: 8080
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, HttpApiGateway, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const publicApi = new HttpApiGateway({});
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } },
   *         events: [
   *           {
   *             type: 'http-api-gateway',
   *             properties: {
   *               httpApiGatewayName: 'publicApi',
   *               method: '*',
   *               path: '/{proxy+}',
   *               // stp-focus
   *               containerPort: 8080
   *               // stp-end-focus
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { publicApi, appWorkload } };
   * });
   * ```
   */
  containerPort: number;
}


/**
 * #### Triggers a container when an HTTP API Gateway receives a matching request.
 *
 * ---
 *
 * You can route requests based on HTTP method and path.
 */
export interface ContainerWorkloadHttpApiIntegration {
  type: 'http-api-gateway';
  properties: ContainerWorkloadHttpApiIntegrationProps;
}


/**
 * #### Opens a container port for connections from other containers within the same workload.
 */
export interface ContainerWorkloadInternalIntegration {
  type: 'workload-internal';
  properties: ContainerWorkloadInternalIntegrationProps;
}


export interface ContainerWorkloadInternalIntegrationProps {
  /**
   * #### The container port to open for internal traffic.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *         - name: metrics
   *           essential: false
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/metrics-sidecar:latest'
   *           events:
   *             - type: workload-internal
   *               properties:
   *                 # stp-focus
   *                 containerPort: 9090
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } }
   *       },
   *       {
   *         name: 'metrics',
   *         essential: false,
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/metrics-sidecar:latest' } },
   *         events: [
   *           {
   *             type: 'workload-internal',
   *             properties: {
   *               // stp-focus
   *               containerPort: 9090
   *               // stp-end-focus
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { appWorkload } };
   * });
   * ```
   */
  containerPort: number;
}


/**
 * #### Opens a container port for connections from other compute resources in the same stack.
 */
export interface ContainerWorkloadServiceConnectIntegration {
  type: 'service-connect';
  properties: ContainerWorkloadServiceConnectIntegrationProps;
}


export interface ContainerWorkloadServiceConnectIntegrationProps {
  /**
   * #### The container port to open for service-to-service communication.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *           events:
   *             - type: service-connect
   *               properties:
   *                 # stp-focus
   *                 containerPort: 8080
   *                 # stp-end-focus
   *                 alias: web-api
   *                 protocol: http
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } },
   *         events: [
   *           {
   *             type: 'service-connect',
   *             properties: {
   *               // stp-focus
   *               containerPort: 8080,
   *               // stp-end-focus
   *               alias: 'web-api',
   *               protocol: 'http'
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { appWorkload } };
   * });
   * ```
   */
  containerPort: number;
  /**
   * #### An alias for this service, used for service discovery.
   *
   * ---
   *
   * Other resources in the stack can connect to this service using a URL like `protocol://alias:port` (e.g., `http://my-service:8080`).
   * By default, the alias is derived from the resource and container names (e.g., `my-resource-my-container`).
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *           events:
   *             - type: service-connect
   *               properties:
   *                 containerPort: 8080
   *                 # stp-focus
   *                 alias: web-api
   *                 # stp-end-focus
   *                 protocol: http
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } },
   *         events: [
   *           {
   *             type: 'service-connect',
   *             properties: {
   *               containerPort: 8080,
   *               // stp-focus
   *               alias: 'web-api',
   *               // stp-end-focus
   *               protocol: 'http'
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { appWorkload } };
   * });
   * ```
   */
  alias?: string;
  /**
   * #### The protocol used for service-to-service communication.
   *
   * ---
   *
   * Specifying the protocol allows AWS to capture protocol-specific metrics, such as the number of HTTP 5xx errors.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   appWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: web
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/web-app:latest'
   *           events:
   *             - type: service-connect
   *               properties:
   *                 containerPort: 8080
   *                 alias: web-api
   *                 # stp-focus
   *                 protocol: http
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const appWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'web',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/web-app:latest' } },
   *         events: [
   *           {
   *             type: 'service-connect',
   *             properties: {
   *               containerPort: 8080,
   *               alias: 'web-api',
   *               // stp-focus
   *               protocol: 'http'
   *               // stp-end-focus
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { appWorkload } };
   * });
   * ```
   */
  protocol?: 'http' | 'http2' | 'grpc';
}


/**
 * #### Triggers a function when new messages are available in a Kafka topic.
 */
export interface KafkaTopicIntegration {
  type: 'kafka-topic';
  properties: KafkaTopicIntegrationProps;
}

export type KafkaTopicIntegrationProps = (
  | StacktapeKafkaEventSource
  | ExistingMskKafkaEventSource
  | SelfManagedKafkaEventSource
) &
  KafkaTopicIntegrationOptions;

export interface StacktapeKafkaEventSource {
  /**
   * #### Stacktape Kafka cluster to consume from.
   *
   * ---
   *
   * References a `kafka-cluster` resource in this stack. Stacktape configures IAM access, broker networking, and the
   * Lambda event-source connection. This does not create the topic; create it once with a Kafka AdminClient.
   */
  kafkaClusterName: string;
  /** #### Kafka topic name to consume. */
  topicName: string;
  mskClusterArn?: never;
  customKafkaConfiguration?: never;
}

export interface ExistingMskKafkaEventSource {
  /**
   * #### ARN of an existing Amazon MSK cluster in the deployment account and region.
   *
   * ---
   *
     * The cluster VPC must already allow Lambda event-source mappings and, for on-demand pollers, must provide NAT or
     * Lambda and STS interface endpoints. Stacktape cannot safely infer or modify another stack's network.
     * This v1 source is specifically for IAM-authenticated MSK. Use `customKafkaConfiguration` for secret-based
     * SCRAM or mTLS broker authentication.
   */
  mskClusterArn: string;
  /** #### Kafka topic name to consume. */
  topicName: string;
  kafkaClusterName?: never;
  customKafkaConfiguration?: never;
}

export interface SelfManagedKafkaEventSource {
  /**
   * #### Connection details for a self-managed Kafka cluster.
   *
   * ---
   *
     * Use this for Kafka outside Amazon MSK. Authentication secrets stay in AWS Secrets Manager and are granted only to
     * the Lambda event-source mapping role.
     * If a secret uses a customer-managed KMS key, add `kms:Decrypt` for that key with `iamRoleStatements`; the KMS key
     * ARN cannot be inferred safely from a secret ARN.
   */
  customKafkaConfiguration: CustomKafkaEventSource;
  /**
   * #### VPC connection used by the Lambda event-source poller.
   *
   * ---
   *
   * Required when brokers are reachable only inside a VPC. These are the poller's subnets and security groups; they
   * are independent of the Lambda function's own `joinDefaultVpc` setting.
   */
  vpc?: KafkaEventSourceVpcConfig;
  kafkaClusterName?: never;
  mskClusterArn?: never;
  topicName?: never;
}

export interface KafkaTopicIntegrationOptions {
  /**
   * #### Which records to consume when the event source is created.
   *
   * ---
   *
   * - `latest` starts with records arriving after the event source becomes active.
   * - `earliest` replays retained records from the beginning and can cause a large initial invocation burst.
   *
   * This choice is required because silently choosing one can either miss retained records or unexpectedly replay
   * them. Changing it later does not reset an existing consumer's offsets.
   */
  startFrom: 'latest' | 'earliest';
  /**
   * #### The maximum number of records to process in a single batch.
   *
   * ---
   *
   * The function will be invoked with up to this many records. Maximum is 10,000.
   *
   * @default 100
   */
  batchSize?: number;
  /**
   * #### The maximum time (in seconds) to wait before invoking the function with a batch of records.
   *
   * ---
   *
   * The function will be triggered when either the `batchSize` is reached or this time window expires.
   * Maximum is 300 seconds.
   *
   * Omit this to keep AWS Lambda's 500 ms Kafka default.
   */
  maxBatchWindowSeconds?: number;
  /**
   * #### Stable Kafka consumer-group identifier.
   *
   * ---
   *
   * Omit this unless the consumer must retain a pre-existing group identity. AWS otherwise assigns a group for the
     * event source. This value is immutable after the event source is created. Existing committed offsets take
     * precedence over `startFrom`, and sharing an ID with another active consumer splits topic partitions between them.
     * Replacing a mapping that uses an explicit ID can require removing the old mapping in a separate deployment first,
     * because AWS will not create two event-source mappings with the same consumer group at once.
     */
  consumerGroupId?: string;
}

export interface KafkaEventSourceVpcConfig {
    /** #### Subnet IDs through which Lambda's poller can reach the brokers. Multi-AZ placement is recommended. */
  subnetIds: string[];
  /** #### Security-group IDs attached to Lambda's Kafka poller network interfaces. */
  securityGroupIds: string[];
}


export interface CustomKafkaEventSource {
  /**
   * #### A list of `host:port` addresses for your Kafka brokers.
   */
  bootstrapServers: string[];
  /**
   * #### The name of the Kafka topic to consume messages from.
   */
  topicName: string;
  /**
   * #### The authentication method for connecting to the Kafka cluster.
   *
   * ---
   *
   * - `SASL`: Authenticate using a username and password (PLAIN or SCRAM).
   * - `MTLS`: Authenticate using a client-side TLS certificate.
   */
  authentication: KafkaSASLAuth | KafkaMTLSAuth;
}


export interface KafkaSASLAuth {
  /**
   * #### The SASL authentication protocol.
   *
   * ---
   *
   * - `BASIC_AUTH`: SASL/PLAIN
   * - `SASL_SCRAM_256_AUTH`: SASL SCRAM-256
   * - `SASL_SCRAM_512_AUTH`: SASL SCRAM-512
   */
  type: 'BASIC_AUTH' | 'SASL_SCRAM_256_AUTH' | 'SASL_SCRAM_512_AUTH';
  /**
   * #### Properties of authentication method
   */
  properties: KafkaSASLAuthProps;
}


export interface KafkaSASLAuthProps {
  /**
   * #### The ARN of a secret containing the Kafka credentials.
   *
   * ---
   *
   * The secret must be a JSON object with `username` and `password` keys.
   * You can create secrets using the `stacktape secret set` command.
   */
  authenticationSecretArn: string;
}


export interface KafkaMTLSAuth {
  /**
   * #### The authentication protocol.
   *
   * ---
   *
   * `MTLS`: Mutual TLS authentication.
   */
  type: 'MTLS';
  /**
   * #### Properties of authentication method
   */
  properties: KafkaMTLSAuthProps;
}

export interface KafkaMTLSAuthProps {
  /**
   * #### The ARN of a secret containing the client certificate.
   *
   * ---
   *
   * This secret should contain the certificate chain (X.509 PEM), private key (PKCS#8 PEM), and an optional private key password.
   * You can create secrets using the `stacktape secret set` command.
   */
  clientCertificate: string;
  /**
   * #### The ARN of a secret containing the server's root CA certificate.
   *
   * ---
   *
   * You can create secrets using the `stacktape secret set` command.
   */
  serverRootCaCertificate?: string;
}


/**
 * #### Triggers a function when a new message is published to an SNS topic.
 *
 * ---
 *
 * SNS is a pub/sub messaging service. Reference a topic from your stack's `snsTopics` or use an external ARN.
 */
export interface SnsIntegration {
  type: 'sns';
  properties: SnsIntegrationProps;
}


export interface SnsIntegrationProps {
  /**
   * #### The name of an SNS topic defined in your stack's resources.
   *
   * ---
   *
   * You must specify either `snsTopicName` or `snsTopicArn`.
   */
  snsTopicName?: string;
  /**
   * #### The ARN of an existing SNS topic.
   *
   * ---
   *
   * Use this to subscribe to a topic that is not managed by your stack.
   * You must specify either `snsTopicName` or `snsTopicArn`.
   */
  snsTopicArn?: string;
  /**
   * #### Filter messages by attributes so only relevant ones trigger the function.
   *
   * ---
   *
   * Uses SNS subscription filter policy syntax. For content-based filtering, use EventBridge instead.
   */
  filterPolicy?: any;
  /**
   * #### A destination for messages that fail to be delivered to the target.
   *
   * ---
   *
   * In rare cases (e.g., if the target function cannot scale fast enough), a message might fail to be delivered.
   * This property specifies an SQS queue where failed messages will be sent.
   */
  onDeliveryFailure?: SnsOnDeliveryFailure;
}


export interface SnsOnDeliveryFailure {
  /**
   * #### The ARN of the SQS queue for failed messages.
   *
   * Specify exactly one of `sqsQueueArn` or `sqsQueueName`.
   */
  sqsQueueArn?: string;
  /**
   * #### The name of an SQS queue (defined in your Stacktape configuration) for failed messages.
   *
   * Specify exactly one of `sqsQueueArn` or `sqsQueueName`.
   */
  sqsQueueName?: string;
}


/**
 * #### Triggers a function when new messages are available in an SQS queue.
 *
 * ---
 *
 * Messages are processed in batches. The function fires when `batchSize` is reached,
 * `maxBatchWindowSeconds` expires, or the 6 MB payload limit is hit.
 *
 * **Important:** A single SQS queue should only have one consumer function. For fan-out (multiple
 * consumers for the same message), use an SNS topic or EventBridge event bus instead.
 */
export interface SqsIntegration {
  type: 'sqs';
  properties: SqsIntegrationProps;
}


export interface SqsIntegrationProps {
  /**
   * #### The name of an SQS queue defined in your stack's resources.
   *
   * ---
   *
   * You must specify either `sqsQueueName` or `sqsQueueArn`.
   */
  sqsQueueName?: string;
  /**
   * #### The ARN of an existing SQS queue.
   *
   * ---
   *
   * Use this to consume messages from a queue that is not managed by your stack.
   * You must specify either `sqsQueueName` or `sqsQueueArn`.
   */
  sqsQueueArn?: string;
  /**
   * #### The maximum number of records to process in a single batch.
   *
   * ---
   *
   * The maximum is 10,000 for standard queues and 10 for FIFO queues. Above 10, set `maxBatchWindowSeconds` to at least 1.
   *
   * @default 10
   */
  batchSize?: number;
  /**
   * #### The maximum time (in seconds) to wait before invoking the function with a batch of records.
   *
   * ---
   *
   * Maximum is 300 seconds. If not set, the function is invoked as soon as messages are available.
   */
  maxBatchWindowSeconds?: number;
  /**
   * #### Lets the function report which records of a batch failed, so only those are retried.
   *
   * ---
   *
   * Without it, a batch succeeds or fails as a whole. With it, the function returns
   * `{ batchItemFailures: [{ itemIdentifier }] }` with the IDs of the messages it could not process, and only those
   * return to the queue. Turn it on only when the handler returns that shape: a handler that returns nothing is treated
   * as having processed every message. For batch jobs, the trigger Lambda finishes once the state machine starts.
   * A later job failure cannot return individual messages to the queue.
   *
   * @default false
   */
  reportBatchItemFailures?: boolean;
  /**
   * #### The most function instances this queue may run at the same time.
   *
   * ---
   *
   * Without it, Lambda scales the function up to its concurrency limit as messages arrive. Set it to protect a
   * database or a third-party API from too many parallel consumers. Messages wait in the queue while the limit is
   * reached. Between 2 and 1000. For batch jobs, this limits concurrent invocations of the Lambda that starts jobs.
   * Jobs can keep running after those invocations finish.
   */
  maximumConcurrency?: number;
}


/**
 * #### Triggers a function when new records are available in a Kinesis Data Stream.
 *
 * ---
 *
 * Records are processed in batches. Two consumption modes:
 * - **Direct**: Polls each shard ~1/sec, throughput shared with other consumers.
 * - **Stream Consumer** (`autoCreateConsumer`): Dedicated connection per shard — higher throughput, lower latency.
 */
export interface KinesisIntegration {
  type: 'kinesis-stream';
  properties: KinesisIntegrationProps;
}


export interface KinesisIntegrationProps {
  /**
   * #### The name of a Kinesis stream defined in your stack's resources.
   *
   * ---
   *
   * You must specify either `kinesisStreamName` or `streamArn`.
   */
  kinesisStreamName?: string;
  /**
   * #### The ARN of an existing Kinesis stream to consume records from.
   *
   * ---
   *
   * Use this to consume from a stream that is not managed by your stack.
   * You must specify either `kinesisStreamName` or `streamArn`.
   */
  streamArn?: string;
  /**
   * #### The ARN of a specific stream consumer to use.
   *
   * ---
   *
   * This cannot be used with `autoCreateConsumer`.
   */
  consumerArn?: string;
  /**
   * #### Automatically creates a dedicated stream consumer for this integration.
   *
   * ---
   *
   * This is recommended for minimizing latency and maximizing throughput.
   * For more details, see the [AWS documentation on stream consumers](https://docs.aws.amazon.com/streams/latest/dev/amazon-kinesis-consumers.html).
   * This cannot be used with `consumerArn`.
   */
  autoCreateConsumer?: boolean;
  /**
   * #### The maximum time (in seconds) to wait before invoking the function with a batch of records.
   *
   * ---
   *
   * Maximum is 300 seconds.
   */
  maxBatchWindowSeconds?: number;
  /**
   * #### The maximum number of records to process in a single batch.
   *
   * ---
   *
   * The maximum is 10,000. If you explicitly set a size above 10, set `maxBatchWindowSeconds` to at least 1.
   *
   * @default 100
   */
  batchSize?: number;
  /**
   * #### The position in the stream from which to start reading records.
   *
   * ---
   *
   * - `LATEST`: Read only new records.
   * - `TRIM_HORIZON`: Read all available records from the beginning of the stream.
   *
   * @default TRIM_HORIZON
   */
  startingPosition?: 'LATEST' | 'TRIM_HORIZON';
  /**
   * #### The number of times to retry a failed batch of records.
   *
   * ---
   *
   * If the handler throws, the whole batch fails. Keep the handler idempotent because retries can repeat successful work.
   */
  maximumRetryAttempts?: number;
  /**
   * #### SQS queue or SNS topic that receives metadata about discarded batches. The original records stay in the stream until they expire.
   */
  onFailure?: DestinationOnFailure;
  /**
   * #### The number of batches to process concurrently from the same shard.
   */
  parallelizationFactor?: number;
  /**
   * #### Splits a failed batch in two before retrying.
   *
   * ---
   *
   * This can be useful if a failure is caused by a batch being too large.
   */
  bisectBatchOnFunctionError?: boolean;
  /**
   * #### Retry from the lowest sequence number the function reports as failed.
   *
   * ---
   *
   * Without it, a batch succeeds or fails as a whole. With it, the function returns
   * `{ batchItemFailures: [{ itemIdentifier }] }` with the sequence numbers of failed records.
   * Lambda retries every record from the lowest reported sequence number onward, including later successes.
   * Returning nothing marks the batch as successful. Throwing an error fails the whole batch.
   *
   * @default false
   */
  reportBatchItemFailures?: boolean;
}


export interface DestinationOnFailure {
  /**
   * #### The ARN of the SNS topic or SQS queue that receives failure metadata.
   */
  arn: string;
  /**
   * #### The type of the destination.
   */
  type: 'sns' | 'sqs';
}


/**
 * #### Triggers a function when items are created, updated, or deleted in a DynamoDB table.
 *
 * ---
 *
 * Records are processed in batches. You must enable streams on the DynamoDB table first
 * (set `streaming` in your `dynamoDbTables` config).
 */
export interface DynamoDbIntegration {
  type: 'dynamo-db-stream';
  properties: DynamoDbIntegrationProps;
}


export interface DynamoDbIntegrationProps {
  /**
   * #### The ARN of the DynamoDB table stream.
   */
  streamArn: string;
  /**
   * #### The maximum time (in seconds) to wait before invoking the function with a batch of records.
   *
   * ---
   *
   * Maximum is 300 seconds.
   */
  maxBatchWindowSeconds?: number; // maximum 300 seconds
  /**
   * #### The maximum number of records to process in a single batch.
   *
   * ---
   *
   * The maximum is 10,000. If you explicitly set a size above 10, set `maxBatchWindowSeconds` to at least 1.
   *
   * @default 100
   */
  batchSize?: number;
  /**
   * #### The position in the stream from which to start reading records.
   *
   * ---
   *
   * - `LATEST`: Read only new records.
   * - `TRIM_HORIZON`: Read all available records from the beginning of the stream.
   *
   * @default TRIM_HORIZON
   */
  startingPosition?: string;
  /**
   * #### The number of times to retry a failed batch of records.
   *
   * ---
   *
   * If the handler throws, the whole batch fails. Keep the handler idempotent because retries can repeat successful work.
   */
  maximumRetryAttempts?: number;
  /**
   * #### SQS queue or SNS topic that receives metadata about discarded batches. The original records stay in the stream until they expire.
   */
  onFailure?: DestinationOnFailure;
  /**
   * #### The number of batches to process concurrently from the same shard.
   */
  parallelizationFactor?: number;
  /**
   * #### Splits a failed batch in two before retrying.
   *
   * ---
   *
   * This can be useful if a failure is caused by a batch being too large.
   */
  bisectBatchOnFunctionError?: boolean;
  /**
   * #### Retry from the lowest sequence number the function reports as failed.
   *
   * ---
   *
   * Without it, a batch succeeds or fails as a whole. With it, the function returns
   * `{ batchItemFailures: [{ itemIdentifier }] }` with the sequence numbers of failed records.
   * Lambda retries every record from the lowest reported sequence number onward, including later successes.
   * Returning nothing marks the batch as successful. Throwing an error fails the whole batch.
   *
   * @default false
   */
  reportBatchItemFailures?: boolean;
}

/**
 * #### Triggers a function when files are created, deleted, or restored in an S3 bucket.
 */
export interface S3Integration {
  type: 's3';
  properties: S3IntegrationProps;
}


export interface S3IntegrationProps {
  /**
   * #### The ARN of the S3 bucket to monitor for events.
   */
  bucketArn: string;
  /**
   * #### The type of S3 event that will trigger the function.
   */
  s3EventType:
    | 's3:ReducedRedundancyLostObject'
    | 's3:ObjectCreated:*'
    | 's3:ObjectCreated:Put'
    | 's3:ObjectCreated:Post'
    | 's3:ObjectCreated:Copy'
    | 's3:ObjectCreated:CompleteMultipartUpload'
    | 's3:ObjectRemoved:*'
    | 's3:ObjectRemoved:Delete'
    | 's3:ObjectRemoved:DeleteMarkerCreated'
    | 's3:ObjectRestore:*'
    | 's3:ObjectRestore:Post'
    | 's3:ObjectRestore:Completed'
    | 's3:Replication:*'
    | 's3:Replication:OperationFailedReplication'
    | 's3:Replication:OperationNotTracked'
    | 's3:Replication:OperationMissedThreshold'
    | 's3:Replication:OperationReplicatedAfterThreshold';
  /**
   * #### A filter to apply to objects, so the function is only triggered for relevant objects.
   */
  filterRule?: S3FilterRule;
}


export interface S3FilterRule {
  /**
   * #### The prefix that an object's key must have to trigger the function.
   */
  prefix?: string;
  /**
   * #### The suffix that an object's key must have to trigger the function.
   */
  suffix?: string;
}


/**
 * #### Triggers a function on a recurring schedule (cron jobs, periodic tasks).
 *
 * ---
 *
 * Two formats:
 * - **Rate**: `rate(5 minutes)`, `rate(1 hour)`, `rate(7 days)`
 * - **Cron**: `cron(0 18 ? * MON-FRI *)` (6-field AWS cron, all times UTC)
 */
export interface ScheduleIntegration {
  type: 'schedule';
  properties: ScheduleIntegrationProps;
}


export interface ScheduleIntegrationProps {
  /**
   * #### The schedule rate or cron expression.
   *
   * ---
   *
   * Examples: `rate(2 hours)`, `cron(0 10 * * ? *)`
   */
  scheduleRate: string;
  /**
   * #### Whether the schedule runs.
   *
   * ---
   *
   * Set to `false` to deploy the schedule without running it, for example to pause a job while keeping its
   * configuration. Setting it back to `true` resumes it from the next scheduled time.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * #### A fixed JSON object to be passed as the event payload.
   *
   * ---
   *
   * If you need to customize the payload based on the event, use `inputTransformer` instead.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   reportFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/report.ts
   *       events:
   *         - type: schedule
   *           properties:
   *             scheduleRate: rate(1 hour)
   *             # stp-focus
   *             input:
   *               source: my-scheduled-event
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const reportFunction = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/report.ts' }),
   *     events: [
   *       {
   *         type: 'schedule',
   *         properties: {
   *           scheduleRate: 'rate(1 hour)',
   *           // stp-focus
   *           input: { source: 'my-scheduled-event' }
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { reportFunction } };
   * });
   * ```
   */
  input?: any;
  /**
   * #### A JSONPath expression to extract a portion of the event to pass to the target.
   *
   * ---
   *
   * This is useful for forwarding only a specific part of the event payload.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   reportFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/report.ts
   *       events:
   *         - type: schedule
   *           properties:
   *             scheduleRate: rate(1 hour)
   *             # stp-focus
   *             inputPath: $.detail
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const reportFunction = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/report.ts' }),
   *     events: [
   *       {
   *         type: 'schedule',
   *         properties: {
   *           scheduleRate: 'rate(1 hour)',
   *           // stp-focus
   *           inputPath: '$.detail'
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { reportFunction } };
   * });
   * ```
   */
  inputPath?: string;
  /**
   * #### Customizes the event payload sent to the target.
   *
   * ---
   *
   * This allows you to extract values from the original event and use them to construct a new payload.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   reportFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/report.ts
   *       events:
   *         - type: schedule
   *           properties:
   *             scheduleRate: rate(1 hour)
   *             # stp-focus
   *             inputTransformer:
   *               inputPathsMap:
   *                 eventTime: $.time
   *               inputTemplate:
   *                 message: This event occurred at <eventTime>.
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const reportFunction = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/report.ts' }),
   *     events: [
   *       {
   *         type: 'schedule',
   *         properties: {
   *           scheduleRate: 'rate(1 hour)',
   *           // stp-focus
   *           inputTransformer: {
   *             inputPathsMap: { eventTime: '$.time' },
   *             inputTemplate: { message: 'This event occurred at <eventTime>.' }
   *           }
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { reportFunction } };
   * });
   * ```
   */
  inputTransformer?: EventInputTransformer;
}


export interface AlarmIntegration {
  type: 'cloudwatch-alarm';
  properties: AlarmIntegrationProps;
}


export interface AlarmIntegrationProps {
  /**
   * #### The alarm path in this stack. Use `api.alarms.0` for the first inline alarm on `api`.
   *
   * ---
   *
   * Include the child resource for nested alarms, for example `api.loadBalancer.alarms.0`.
   * For an organization-wide alarm, replace the index with its name. For a built-in workflow alarm,
   * use `workflowName.alarms.built-in.triggerType`.
   */
  alarmName: string;
  // input?: any;
  // inputPath?: string;
  // inputTransformer?: EventInputTransformer;
}


/**
 * #### Triggers a function when new log records appear in a CloudWatch log group.
 *
 * ---
 *
 * **Note:** The event payload is base64-encoded and gzipped — you must decode and decompress it in your handler.
 */
export interface CloudwatchLogIntegration {
  type: 'cloudwatch-log';
  properties: CloudwatchLogIntegrationProps;
}


export interface CloudwatchLogIntegrationProps {
  /**
   * #### The ARN of the log group to watch for new records.
   */
  logGroupArn: string;
  /**
   * #### A filter pattern to apply to the log records.
   *
   * ---
   *
   * Only logs that match this pattern will trigger the function.
   * For details on the syntax, see the [AWS documentation on filter and pattern syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html).
   */
  filter?: string;
}


export interface EventBusIntegrationPattern {
  /**
   * #### Filter by event version.
   */
  version?: any;
  /**
   * #### Filter by event detail-type (e.g., `["OrderPlaced"]`). This is the primary field for routing custom events.
   */
  'detail-type'?: any;
  /**
   * #### Filter by event source (e.g., `["my-app"]` or `["aws.ec2"]` for AWS service events).
   */
  source?: any;
  /**
   * #### Filter by AWS account ID.
   */
  account?: any;
  /**
   * #### Filter by AWS region.
   */
  region?: any;
  /**
   * #### Filter by resource ARNs.
   */
  resources?: any;
  /**
   * #### Filter by event payload content. Supports nested matching, prefix/suffix, numeric comparisons.
   */
  detail?: any;
  /**
   * #### Filter by replay name (only present on replayed events).
   */
  'replay-name'?: any;
}


export interface EventInputTransformer {
  /**
   * #### A map of key-value pairs to extract from the event payload.
   *
   * ---
   *
   * Each value is a JSONPath expression that extracts data from the event. These extracted values can then be used in the `inputTemplate`.
   */
  inputPathsMap?: any;
  /**
   * #### A template for constructing a new event payload.
   *
   * ---
   *
   * Use placeholders (`<placeholder>`) to insert the values extracted with `inputPathsMap`.
   */
  inputTemplate: any;
}


/**
 * #### Triggers a function when an HTTP API Gateway receives a matching request.
 *
 * ---
 *
 * Routes are matched by specificity — exact paths take priority over wildcard paths.
 */
export interface HttpApiIntegration {
  type: 'http-api-gateway';
  properties: HttpApiIntegrationProps;
}


export interface HttpApiIntegrationProps {
  /**
   * #### The name of the HTTP API Gateway.
   */
  httpApiGatewayName: string;
  /**
   * #### The HTTP method that will trigger this integration.
   *
   * ---
   *
   * You can specify an exact method (e.g., `GET`) or use `*` to match any method.
   */
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | '*';
  /**
   * #### The URL path that will trigger this integration.
   *
   * ---
   *
   * - **Exact path**: `/users`
   * - **Path with parameter**: `/users/{id}`. The `id` will be available in `event.pathParameters.id`.
   * - **Greedy path**: `/files/{proxy+}`. This will match any path starting with `/files/`.
   */
  path: string;
  /**
   * #### An authorizer to protect this route.
   *
   * ---
   *
   * Cognito and Lambda authorizers reject unauthorized requests with `401 Unauthorized`. With `aws-iam`, callers sign
   * requests with AWS credentials allowed to call `execute-api:Invoke`, and API Gateway rejects the rest with
   * `403 Forbidden`.
   */
  authorizer?: StpAuthorizer;
  /**
   * #### The payload format version for the Lambda integration.
   *
   * ---
   *
   * For details on the differences between formats, see the [AWS documentation](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html).
   *
   * @default "1.0"
   */
  payloadFormat?: '1.0' | '2.0';
}


/**
 * #### Resolves one GraphQL field with a Lambda function through AWS AppSync.
 *
 * ---
 *
 * Stacktape creates and secures the Lambda data source automatically. The function receives the complete AppSync
 * resolver context, including arguments, identity, source, request, and field information.
 */
export interface AppSyncApiIntegration {
  type: 'appsync-api';
  properties: AppSyncApiIntegrationProps;
}


export interface AppSyncApiIntegrationProps {
  /** #### Name of the `appsync-api` resource. */
  appsyncApiName: string;
  /**
   * #### GraphQL field handled by this function, written as `Type.field`.
   *
   * **Examples:** `Query.user`, `Mutation.createOrder`
   */
  field: string;
}


/**
 * #### Routes a WebSocket lifecycle event or message to a Lambda function.
 *
 * ---
 *
 * Use `$connect`, `$disconnect`, or `$default` for lifecycle and fallback routes. Other values are matched against the
 * gateway's route selection expression (by default, the message body's `action` field).
 */
export interface WebSocketApiIntegration {
  type: 'websocket-api-gateway';
  properties: WebSocketApiIntegrationProps;
}


export interface WebSocketApiIntegrationProps {
  /** #### Name of the `websocket-api-gateway` resource. */
  websocketApiGatewayName: string;
  /** #### Route key handled by this function, for example `sendMessage`, `$connect`, or `$default`. */
  routeKey: string;
  /**
   * #### Optional authorization for new connections.
   *
   * ---
   *
   * Authorizers are supported only on the `$connect` route. Existing connections are not re-authorized for later
   * messages. Use `aws-iam` for SigV4 clients or a Lambda function for application-specific authentication.
   */
  authorizer?: WebSocketAuthorizer;
  /**
   * #### Send the Lambda handler's returned `body` directly back to the client that invoked this route.
   *
   * ---
   *
   * Keep this disabled for lifecycle routes, one-way events, broadcasts, and replies sent through the API Gateway
   * Management API. Enable it on `$default` or a custom message route for simple request-response interactions where
   * the handler should answer only the calling connection.
   *
   * @default false
   */
  returnResponse?: boolean;
}


export type WebSocketAuthorizer =
  | {
      /** #### Require AWS Signature Version 4 when opening a connection. */
      type: 'aws-iam';
    }
  | {
      /** #### Call a Lambda REQUEST authorizer when opening a connection. */
      type: 'lambda';
      properties: WebSocketLambdaAuthorizerProps;
    };


export interface WebSocketLambdaAuthorizerProps {
  /** #### Name of the Stacktape Lambda function that authorizes connections. */
  functionName: string;
  /**
   * #### Request values passed to the authorizer.
   *
   * ---
   *
   * WebSocket identity sources use `route.request.header.*` or `route.request.querystring.*` expressions.
   *
   * @default ["route.request.header.Authorization"]
   */
  identitySources?: string[];
}


/**
 * #### Triggers a batch job when an event matching a specified pattern is received by an event bus.
 *
 * ---
 *
 * You can use a custom event bus or the default AWS event bus.
 */
export interface EventBusIntegration {
  type: 'event-bus';
  properties: EventBusIntegrationProps;
}


export interface EventBusIntegrationProps {
  /**
   * #### The ARN of an existing event bus.
   *
   * ---
   *
   * Use this to subscribe to an event bus that is not managed by your stack.
   * You must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.
   */
  eventBusArn?: string;
  /**
   * #### The name of an event bus defined in your stack's resources.
   *
   * ---
   *
   * You must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.
   */
  eventBusName?: string;
  /**
   * #### Uses the default AWS event bus.
   *
   * ---
   *
   * You must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.
   */
  useDefaultBus?: boolean;
  /**
   * #### A pattern to filter events from the event bus.
   *
   * ---
   *
   * Only events that match this pattern will trigger the target.
   * For details on the syntax, see the [AWS EventBridge documentation on event patterns](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html).
   */
  eventPattern: EventBusIntegrationPattern;
  /**
   * #### A destination for events that fail to be delivered to the target.
   *
   * ---
   *
   * In rare cases, an event might fail to be delivered. This property specifies an SQS queue where failed events will be sent.
   */
  onDeliveryFailure?: EventBusOnDeliveryFailure;
  /**
   * #### A fixed JSON object to be passed as the event payload.
   *
   * ---
   *
   * If you need to customize the payload based on the event, use `inputTransformer` instead.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   orderEvents:
   *     type: event-bus
   *   orderProcessor:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/process-order.ts
   *       events:
   *         - type: event-bus
   *           properties:
   *             eventBusName: orderEvents
   *             eventPattern:
   *               source:
   *                 - my.orders
   *             # stp-focus
   *             input:
   *               source: my-custom-event
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, EventBus, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const orderEvents = new EventBus({});
   *   const orderProcessor = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/process-order.ts' }),
   *     events: [
   *       {
   *         type: 'event-bus',
   *         properties: {
   *           eventBusName: 'orderEvents',
   *           eventPattern: { source: ['my.orders'] },
   *           // stp-focus
   *           input: { source: 'my-custom-event' }
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { orderEvents, orderProcessor } };
   * });
   * ```
   */
  input?: any;
  /**
   * #### A JSONPath expression to extract a portion of the event to pass to the target.
   *
   * ---
   *
   * This is useful for forwarding only a specific part of the event payload.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   orderEvents:
   *     type: event-bus
   *   orderProcessor:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/process-order.ts
   *       events:
   *         - type: event-bus
   *           properties:
   *             eventBusName: orderEvents
   *             eventPattern:
   *               source:
   *                 - my.orders
   *             # stp-focus
   *             inputPath: $.detail
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, EventBus, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const orderEvents = new EventBus({});
   *   const orderProcessor = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/process-order.ts' }),
   *     events: [
   *       {
   *         type: 'event-bus',
   *         properties: {
   *           eventBusName: 'orderEvents',
   *           eventPattern: { source: ['my.orders'] },
   *           // stp-focus
   *           inputPath: '$.detail'
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { orderEvents, orderProcessor } };
   * });
   * ```
   */
  inputPath?: string;
  /**
   * #### Customizes the event payload sent to the target.
   *
   * ---
   *
   * This allows you to extract values from the original event and use them to construct a new payload.
   * You can only use one of `input`, `inputPath`, or `inputTransformer`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   orderEvents:
   *     type: event-bus
   *   orderProcessor:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/process-order.ts
   *       events:
   *         - type: event-bus
   *           properties:
   *             eventBusName: orderEvents
   *             eventPattern:
   *               source:
   *                 - my.orders
   *             # stp-focus
   *             inputTransformer:
   *               inputPathsMap:
   *                 instanceId: $.detail.instance-id
   *                 instanceState: $.detail.state
   *               inputTemplate:
   *                 message: Instance <instanceId> is now in state <instanceState>.
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, EventBus, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const orderEvents = new EventBus({});
   *   const orderProcessor = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/process-order.ts' }),
   *     events: [
   *       {
   *         type: 'event-bus',
   *         properties: {
   *           eventBusName: 'orderEvents',
   *           eventPattern: { source: ['my.orders'] },
   *           // stp-focus
   *           inputTransformer: {
   *             inputPathsMap: {
   *               instanceId: '$.detail.instance-id',
   *               instanceState: '$.detail.state'
   *             },
   *             inputTemplate: { message: 'Instance <instanceId> is now in state <instanceState>.' }
   *           }
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *   return { resources: { orderEvents, orderProcessor } };
   * });
   * ```
   */
  inputTransformer?: EventInputTransformer;
}


export interface EventBusOnDeliveryFailure {
  /**
   * #### The ARN of the SQS queue for failed events.
   */
  sqsQueueArn?: string;
  /**
   * #### The name of an SQS queue (defined in your Stacktape configuration) for failed events.
   */
  sqsQueueName?: string;
}


/**
 * #### Triggers a container when a request is made to a Network Load Balancer.
 *
 * ---
 *
 * A Network Load Balancer operates at the transport layer (Layer 4) and can handle TCP and TLS traffic.
 */
export interface ContainerWorkloadNetworkLoadBalancerIntegration {
  type: 'network-load-balancer';
  properties: ContainerWorkloadNetworkLoadBalancerIntegrationProps;
}


export interface ContainerWorkloadNetworkLoadBalancerIntegrationProps extends NetworkLoadBalancerIntegrationProps {
  /**
   * #### The container port that will receive traffic from the load balancer.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   tcpNlb:
   *     type: network-load-balancer
   *     properties:
   *       listeners:
   *         - port: 5432
   *           protocol: TCP
   *   proxyWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.25
   *         memory: 512
   *       containers:
   *         - name: proxy
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/tcp-proxy:latest'
   *           events:
   *             - type: network-load-balancer
   *               properties:
   *                 loadBalancerName: tcpNlb
   *                 listenerPort: 5432
   *                 # stp-focus
   *                 containerPort: 5432
   *                 # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, NetworkLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const tcpNlb = new NetworkLoadBalancer({ listeners: [{ port: 5432, protocol: 'TCP' }] });
   *   const proxyWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.25, memory: 512 },
   *     containers: [
   *       {
   *         name: 'proxy',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/tcp-proxy:latest' } },
   *         events: [
   *           {
   *             type: 'network-load-balancer',
   *             properties: {
   *               loadBalancerName: 'tcpNlb',
   *               listenerPort: 5432,
   *               // stp-focus
   *               containerPort: 5432
   *               // stp-end-focus
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { tcpNlb, proxyWorkload } };
   * });
   * ```
   */
  containerPort: number;
}


export interface NetworkLoadBalancerIntegrationProps {
  /**
   * #### The name of the Network Load Balancer.
   *
   * ---
   *
   * This must reference a load balancer defined in your Stacktape configuration.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   tcpNlb:
   *     type: network-load-balancer
   *     properties:
   *       listeners:
   *         - port: 5432
   *           protocol: TCP
   *   proxyWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.25
   *         memory: 512
   *       containers:
   *         - name: proxy
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/tcp-proxy:latest'
   *           events:
   *             - type: network-load-balancer
   *               properties:
   *                 # stp-focus
   *                 loadBalancerName: tcpNlb
   *                 # stp-end-focus
   *                 listenerPort: 5432
   *                 containerPort: 5432
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, NetworkLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const tcpNlb = new NetworkLoadBalancer({ listeners: [{ port: 5432, protocol: 'TCP' }] });
   *   const proxyWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.25, memory: 512 },
   *     containers: [
   *       {
   *         name: 'proxy',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/tcp-proxy:latest' } },
   *         events: [
   *           {
   *             type: 'network-load-balancer',
   *             properties: {
   *               // stp-focus
   *               loadBalancerName: 'tcpNlb',
   *               // stp-end-focus
   *               listenerPort: 5432,
   *               containerPort: 5432
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { tcpNlb, proxyWorkload } };
   * });
   * ```
   */
  loadBalancerName: string;
  /**
   * #### The port of the listener that will forward traffic to this integration.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   tcpNlb:
   *     type: network-load-balancer
   *     properties:
   *       listeners:
   *         - port: 5432
   *           protocol: TCP
   *   proxyWorkload:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.25
   *         memory: 512
   *       containers:
   *         - name: proxy
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: 'my-org/tcp-proxy:latest'
   *           events:
   *             - type: network-load-balancer
   *               properties:
   *                 loadBalancerName: tcpNlb
   *                 # stp-focus
   *                 listenerPort: 5432
   *                 # stp-end-focus
   *                 containerPort: 5432
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { MultiContainerWorkload, NetworkLoadBalancer, defineConfig } from 'stacktape';
   * export default defineConfig(() => {
   *   const tcpNlb = new NetworkLoadBalancer({ listeners: [{ port: 5432, protocol: 'TCP' }] });
   *   const proxyWorkload = new MultiContainerWorkload({
   *     resources: { cpu: 0.25, memory: 512 },
   *     containers: [
   *       {
   *         name: 'proxy',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/tcp-proxy:latest' } },
   *         events: [
   *           {
   *             type: 'network-load-balancer',
   *             properties: {
   *               loadBalancerName: 'tcpNlb',
   *               // stp-focus
   *               listenerPort: 5432,
   *               // stp-end-focus
   *               containerPort: 5432
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { tcpNlb, proxyWorkload } };
   * });
   * ```
   */
  listenerPort: number;
}

// The IoT lambda event integration. `stacktape` publishes `IotIntegration`/`IotIntegrationProps`, but no
// resource references it from `StacktapeConfig` yet, so the npm build used to emit a
// `Record<string, unknown>` placeholder for it. Owning the authored declaration here replaces that with the
// real shape; it lives with the other event integrations so `events.d.ts` stays its documentation source.
export interface IotIntegration {
  type: 'iot';
  properties: IotIntegrationProps;
}
export interface IotIntegrationProps {
  /**
   * #### The SQL statement for the IoT topic rule.
   */
  sql: string;
  /**
   * #### The version of the IoT SQL rules engine to use.
   */
  sqlVersion?: string;
}
