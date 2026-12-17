'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Markdown from 'react-markdown';

const textOf = ({ parts }: UIMessage) => parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

// The server already has the earlier messages, so only the new one is sent.
const transport = new DefaultChatTransport({
  api: '/api/chat',
  prepareSendMessagesRequest: ({ id, messages }) => ({ body: { id, text: textOf(messages.at(-1)!) } })
});

export function Chat({ id, initialMessages }: { id: string; initialMessages: UIMessage[] }) {
  const [input, setInput] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const { messages, sendMessage, status, error } = useChat({ id, messages: initialMessages, transport });
  const isBusy = status === 'submitted' || status === 'streaming';

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!input.trim() || isBusy) return;
    sendMessage({ text: input });
    setInput('');
  };

  return (
    <main className="mx-auto flex h-dvh max-w-2xl flex-col px-4">
      <header className="flex items-center justify-between py-4">
        <h1 className="font-semibold">AI chat</h1>
        <a className="text-sm underline underline-offset-4" href="/">
          New chat
        </a>
      </header>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto py-4" aria-live="polite">
        {messages.length === 0 && (
          <p className="m-auto text-neutral-500">Ask anything. Try: what is the weather in Prague?</p>
        )}
        {messages.map((message) =>
          message.role === 'user' ? (
            <p
              key={message.id}
              className="max-w-[80%] self-end rounded-2xl bg-neutral-100 px-4 py-2 whitespace-pre-wrap dark:bg-neutral-800"
            >
              {textOf(message)}
            </p>
          ) : (
            <div key={message.id} className="prose prose-neutral dark:prose-invert max-w-none">
              <Markdown>{textOf(message)}</Markdown>
            </div>
          )
        )}
        {status === 'submitted' && <p className="text-neutral-500">Thinking...</p>}
        {error && <p className="text-red-600 dark:text-red-400">{error.message}</p>}
        <div ref={end} />
      </div>

      <form className="flex gap-2 py-4" onSubmit={submit}>
        <input
          className="flex-1 rounded-xl border border-neutral-300 bg-transparent px-4 py-3 dark:border-neutral-700"
          aria-label="Message"
          placeholder="Write a message"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          autoFocus
        />
        <button
          className="rounded-xl bg-neutral-900 px-5 font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
          disabled={isBusy || !input.trim()}
        >
          Send
        </button>
      </form>
    </main>
  );
}
