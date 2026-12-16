import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/hello')({
  server: {
    handlers: {
      GET: () => Response.json({ message: 'Hello from TanStack Start on Lambda!' })
    }
  }
});
