export type User = { id: string; name: string; email: string };

/** A fake user store. Replace it with your database. */
export const getUser = async (userId: string): Promise<User> => ({
  id: userId,
  name: `User ${userId}`,
  email: `${userId}@example.com`
});
