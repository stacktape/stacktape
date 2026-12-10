// Deployed in the dev stack: calls `api` on the developer's machine at the address dev mode gave it.
export const handler = async () => {
  const apiUrl = process.env.API_URL ?? '';
  const reply = await fetch(`${apiUrl}/from-lambda`, { signal: AbortSignal.timeout(15_000) })
    .then(async (response) => ({ status: response.status, body: (await response.text()).slice(0, 2_000) }))
    .catch((error: unknown) => ({ status: 0, body: String(error) }));
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiUrl, ...reply })
  };
};
