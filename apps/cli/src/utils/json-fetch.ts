type FetchOptions = {
  headers?: Record<string, string>;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown> | unknown[] | string;
};

export const jsonFetch = (url: string, options?: FetchOptions): Promise<any> => {
  const { method = 'GET', headers = {}, body } = options || {};
  return globalThis
    .fetch(url, {
      method,
      ...(body && { body: JSON.stringify(body) }),
      headers: { 'Content-Type': 'application/json', ...headers }
    })
    .then((response) => response.json());
};
