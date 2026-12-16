- Before the first deploy, store the key that encrypts the sessions: `stacktape secret set laravel-app-key`. You can make one with
  `echo "base64:$(openssl rand -base64 32)"`.
- Open the **URL** printed to the terminal and write a post.
