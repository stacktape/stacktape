- Before the first deploy, store the key that encrypts the credentials you save in n8n:
  `stacktape secret set n8n-encryption-key`. You can make one with `openssl rand -hex 32`.
- Open the **URL** printed to the terminal and create the owner account right away: the first visitor gets it.
- To use webhooks, add a `WEBHOOK_URL` variable with that URL and deploy again.
