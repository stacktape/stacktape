import { zValidator } from '@hono/zod-validator';
import { desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { database } from './database';
import { tasks } from './schema';

const taskId = zValidator('param', z.object({ id: z.uuid() }));

// Keep the routes chained: that is how the web app learns the type of each one.
export const app = new Hono()
  // The web app is on another domain, so the browser asks the API for permission first.
  .use(cors())
  .get('/', (context) => context.json({ status: 'ok' }))
  .get('/tasks', async (context) => context.json(await database.select().from(tasks).orderBy(desc(tasks.createdAt))))
  .post('/tasks', zValidator('json', z.object({ title: z.string().trim().min(1).max(200) })), async (context) => {
    const [task] = await database.insert(tasks).values(context.req.valid('json')).returning();
    return context.json(task!, 201);
  })
  .patch('/tasks/:id', taskId, zValidator('json', z.object({ isDone: z.boolean() })), async (context) => {
    await database.update(tasks).set(context.req.valid('json')).where(eq(tasks.id, context.req.valid('param').id));
    return context.body(null, 204);
  })
  .delete('/tasks/:id', taskId, async (context) => {
    await database.delete(tasks).where(eq(tasks.id, context.req.valid('param').id));
    return context.body(null, 204);
  });
