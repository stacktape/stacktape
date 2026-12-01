const RELEASE = 'one';

/** The function the example workflow tags. It only says which release of it is deployed. */
export const handler = async () => ({ release: RELEASE });
