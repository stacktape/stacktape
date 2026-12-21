import type { WebSocketApiGateway } from '@stacktape/config/websocket-api-gateways';

export type StpWebSocketApiGateway = NonNullable<WebSocketApiGateway['properties']> & {
  name: string;
  type: WebSocketApiGateway['type'];
  configParentResourceType: WebSocketApiGateway['type'];
  nameChain: string[];
  /** The config's defaults set it (`$request.body.action`) when the config leaves it out. */
  routeSelectionExpression: string;
};
