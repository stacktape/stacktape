/** A chat page without a build step. Replace it with your own frontend. */
export const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>AI agent</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0 auto; max-width: 720px; height: 100dvh; padding: 24px; display: flex; flex-direction: column; gap: 16px; font: 16px/1.6 system-ui, sans-serif; background: #111; color: #eee; }
      h1 { margin: 0; font-size: 18px; }
      #messages { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; }
      .message { white-space: pre-wrap; }
      .user { align-self: flex-end; max-width: 80%; padding: 8px 14px; border-radius: 12px; background: #2b2b2b; }
      form { display: flex; gap: 8px; }
      input { flex: 1; padding: 12px; border: 1px solid #444; border-radius: 8px; background: #1a1a1a; color: inherit; font: inherit; }
      button { padding: 12px 20px; border: 0; border-radius: 8px; background: #eee; color: #111; font: inherit; font-weight: 600; cursor: pointer; }
      button:disabled { opacity: 0.5; cursor: default; }
    </style>
  </head>
  <body>
    <h1>AI agent</h1>
    <div id="messages" aria-live="polite"></div>
    <form id="form">
      <input id="input" aria-label="Message" placeholder="What is the weather in Prague?" autocomplete="off" autofocus />
      <button>Send</button>
    </form>
    <script>
      const conversationId = crypto.randomUUID();
      const messages = document.getElementById('messages');
      const form = document.getElementById('form');
      const input = document.getElementById('input');
      const button = form.querySelector('button');

      const addMessage = (role, text) => {
        const element = document.createElement('div');
        element.className = 'message ' + role;
        element.textContent = text;
        messages.append(element);
        element.scrollIntoView();
        return element;
      };

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const message = input.value.trim();
        if (!message || button.disabled) return;
        input.value = '';
        button.disabled = true;
        addMessage('user', message);
        const answer = addMessage('assistant', 'Thinking...');
        try {
          const response = await fetch('/chat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message, conversationId })
          });
          if (!response.ok) throw new Error((await response.json()).error);
          let text = '';
          for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
            text += chunk;
            answer.textContent = text;
            answer.scrollIntoView({ block: 'end' });
          }
        } catch (error) {
          answer.textContent = 'Error: ' + error.message;
        } finally {
          button.disabled = false;
          input.focus();
        }
      });
    </script>
  </body>
</html>`;
