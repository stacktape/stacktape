/** Splits a text at paragraph and sentence ends into chunks of at most `maxLength` characters. */
export const splitIntoChunks = (text: string, maxLength = 1200): string[] => {
  const sentences = text
    .split(/\n{2,}|(?<=[.!?])\s+/)
    .flatMap((part) => part.trim().match(new RegExp(`[\\s\\S]{1,${maxLength}}`, 'g')) ?? []);
  const chunks: string[] = [];
  for (const sentence of sentences) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + sentence.length < maxLength) {
      chunks[chunks.length - 1] = `${last} ${sentence}`;
    } else {
      chunks.push(sentence);
    }
  }
  return chunks;
};
