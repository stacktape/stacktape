/** The people who sign blog posts. A post's `author` front matter is one of these keys. */
export const AUTHORS = {
  matus: { name: 'Matúš Čongrády' },
  simon: { name: 'Šimon Obetko' }
} as const;

export type AuthorKey = keyof typeof AUTHORS;
