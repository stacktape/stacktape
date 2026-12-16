- Before the first deploy, store the key that signs Rails data: `stacktape secret set secret-key-base`. You can make one with
  `openssl rand -hex 64`.
- Create a post:
  ```bash
  curl <WEB_SERVICE_URL>/posts -H 'content-type: application/json' \
    -d '{"title": "MyPost", "content": "Hello!", "authorEmail": "info@example.com"}'
  ```
- List the posts: `curl <WEB_SERVICE_URL>/posts`
