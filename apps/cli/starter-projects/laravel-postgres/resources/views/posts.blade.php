<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Posts</title>
    <style>
      :root { color-scheme: light dark; --border: light-dark(#d9d9d9, #3a3a3a); }
      * { box-sizing: border-box; }
      body { max-width: 600px; margin: 0 auto; padding: 48px 20px; font: 16px/1.6 system-ui, sans-serif; }
      form { display: grid; gap: 12px; margin-bottom: 40px; }
      input, textarea { padding: 10px 14px; border: 1px solid var(--border); border-radius: 8px; background: transparent; color: inherit; font: inherit; }
      button { padding: 10px 18px; border: 0; border-radius: 8px; background: light-dark(#111, #fff); color: light-dark(#fff, #111); font: inherit; font-weight: 600; cursor: pointer; }
      article { padding: 16px 0; border-top: 1px solid var(--border); }
      article form { margin: 0; justify-items: start; }
      article button { padding: 4px 10px; border: 1px solid var(--border); background: transparent; color: inherit; font-weight: 400; }
      h2 { margin: 0; font-size: 18px; }
      p { white-space: pre-wrap; }
      .error { margin: 0; color: light-dark(#b00020, #ff8a8a); }
    </style>
  </head>
  <body>
    <h1>Posts</h1>

    <form method="post" action="{{ route('posts.store') }}">
      @csrf
      <input name="title" aria-label="Title" placeholder="Title" value="{{ old('title') }}" maxlength="255" required>
      <textarea name="body" aria-label="Text" placeholder="Text" rows="4" required>{{ old('body') }}</textarea>
      @foreach ($errors->all() as $error)
        <p class="error">{{ $error }}</p>
      @endforeach
      <button>Publish</button>
    </form>

    @forelse ($posts as $post)
      <article>
        <h2>{{ $post->title }}</h2>
        <p>{{ $post->body }}</p>
        <form method="post" action="{{ route('posts.destroy', $post) }}">
          @csrf
          @method('delete')
          <button aria-label="Delete {{ $post->title }}">Delete</button>
        </form>
      </article>
    @empty
      <p>No posts yet. Write the first one.</p>
    @endforelse
  </body>
</html>
