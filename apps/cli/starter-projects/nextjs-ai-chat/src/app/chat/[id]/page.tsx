import { loadChat } from '@/lib/chat-store';
import { Chat } from './chat';

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Chat id={id} initialMessages={await loadChat(id)} />;
}
