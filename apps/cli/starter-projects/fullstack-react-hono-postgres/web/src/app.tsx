import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';

const expectOk = async <T extends { ok: boolean; status: number }>(request: Promise<T>) => {
  const response = await request;
  if (!response.ok) throw new Error(`The API answered ${response.status}.`);
  return response;
};

export function App() {
  const [title, setTitle] = useState('');
  const queryClient = useQueryClient();
  const tasks = useQuery({
    queryKey: ['tasks'],
    queryFn: async () => (await expectOk(api.tasks.$get())).json()
  });
  // Each change reloads the list when the API has saved it.
  const change = useMutation({
    mutationFn: (request: () => Promise<{ ok: boolean; status: number }>) => expectOk(request()),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['tasks'] })
  });
  const error = tasks.error ?? change.error;

  const addTask = (event: FormEvent) => {
    event.preventDefault();
    change.mutate(() => api.tasks.$post({ json: { title } }), { onSuccess: () => setTitle('') });
  };

  return (
    <main>
      <h1>Tasks</h1>
      <form onSubmit={addTask}>
        <input
          aria-label="New task"
          placeholder="What needs to be done?"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={200}
          required
        />
        <button disabled={change.isPending}>Add</button>
      </form>

      {error && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
      {tasks.isPending && <p className="muted">Loading...</p>}
      {tasks.data?.length === 0 && <p className="muted">Nothing to do.</p>}

      <ul>
        {tasks.data?.map(({ id, title, isDone }) => (
          <li key={id}>
            <label className={isDone ? 'done' : undefined}>
              <input
                type="checkbox"
                checked={isDone}
                onChange={() => change.mutate(() => api.tasks[':id'].$patch({ param: { id }, json: { isDone: !isDone } }))}
              />
              {title}
            </label>
            <button
              className="quiet"
              aria-label={`Delete ${title}`}
              onClick={() => change.mutate(() => api.tasks[':id'].$delete({ param: { id } }))}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
