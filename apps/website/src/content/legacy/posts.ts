import ecs from './ecs-enhanced-deployment.html?raw';
import loadBalancer from './why-i-do-not-use-load-balancer.html?raw';

/** The two posts from the v3 site, kept as HTML at their old URLs. New posts are MDX in src/content/blog. */
export const legacyPosts = [
  {
    slug: 'ecs-enhanced-deployment',
    title: 'Improving ECS deployment',
    date: '2024-02-21',
    author: 'simon',
    note: 'The screenshots show the 2024 CLI. Stacktape still reports stopped ECS tasks and their logs during full stack deployments.',
    body: ecs
  },
  {
    slug: 'why-i-do-not-use-load-balancer',
    title: 'Why I Do Not Use AWS Load Balancer for My ECS Containers',
    date: '2024-08-01',
    author: 'simon',
    note: 'Prices are from 2024. In Stacktape v4, HTTP API Gateway is still the default for web services. Configure internalHealthCheck to enable application health checks.',
    body: loadBalancer
  }
] as const;
