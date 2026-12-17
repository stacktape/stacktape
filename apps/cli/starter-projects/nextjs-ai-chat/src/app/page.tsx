import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** Every visit to the home page starts a new chat. Its address keeps working, so it can be bookmarked. */
export default function Home() {
  redirect(`/chat/${crypto.randomUUID()}`);
}
