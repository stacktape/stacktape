import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('hello/:name', 'routes/hello.tsx'),
  route('api/health', 'routes/health.ts')
] satisfies RouteConfig;
