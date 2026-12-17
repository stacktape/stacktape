/** A route without a component is an API endpoint. */
export const loader = () => Response.json({ status: 'ok' });
