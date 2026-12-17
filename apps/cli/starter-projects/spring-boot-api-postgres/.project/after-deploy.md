- Create a post:
  ```bash
  curl <WEB_SERVICE_URL>/posts -H 'content-type: application/json' \
    -d '{"title": "MyPost", "content": "Hello!", "authorEmail": "info@example.com"}'
  ```
- List the posts: `curl <WEB_SERVICE_URL>/posts`
