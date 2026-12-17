import postgres from 'postgres';

// One connection for each running copy of a function is enough: a copy handles one request at a time.
export const sql = postgres(process.env.STP_DATABASE_CONNECTION_STRING!, { ssl: 'prefer', max: 1 });

/** pgvector reads a vector written as `[0.1,0.2,...]`. */
export const toVector = (embedding: number[]) => JSON.stringify(embedding);
