import type { Route } from './+types/hello';

export const meta: Route.MetaFunction = ({ params }) => [{ title: `Hello, ${params.name}` }];

export default function Hello({ params }: Route.ComponentProps) {
  return (
    <main>
      <h1>Hello, {params.name}</h1>
      <p>Change the last part of the address to greet someone else.</p>
    </main>
  );
}
