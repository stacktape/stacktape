import { useRevalidator } from 'react-router';
import type { Route } from './+types/home';

export const meta: Route.MetaFunction = () => [{ title: 'React Router on AWS' }];

/** Runs on the server for every request. Read your database here. */
export const loader = () => ({ renderedAt: new Date().toISOString(), node: process.version });

export default function Home({ loaderData }: Route.ComponentProps) {
  const { revalidate } = useRevalidator();
  return (
    <main>
      <h1>React Router on AWS</h1>
      <p>
        The server ran this page&apos;s loader at {loaderData.renderedAt} with Node.js {loaderData.node}.
      </p>
      <button onClick={() => revalidate()}>Run it again</button>
    </main>
  );
}
