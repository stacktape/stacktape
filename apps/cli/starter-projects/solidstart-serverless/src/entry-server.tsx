import { createHandler, StartServer } from '@solidjs/start/server';

const styles = `
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0a0a0a; color: #ededed; }
  .container { max-width: 640px; margin: 0 auto; padding: 48px 24px; }
  h1 { color: #2c4f7c; font-size: 2rem; margin-bottom: 8px; }
  p { color: #a3a3a3; line-height: 1.6; }
  code { background: #1a1a1a; padding: 2px 6px; border-radius: 4px; font-size: 0.875rem; }
  a { color: #2c4f7c; }
`;

export default createHandler(() => (
  <StartServer
    document={({ assets, children, scripts }) => (
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>SolidStart on AWS</title>
          <style>{styles}</style>
          {assets}
        </head>
        <body>
          <div id="app">{children}</div>
          {scripts}
        </body>
      </html>
    )}
  />
));
