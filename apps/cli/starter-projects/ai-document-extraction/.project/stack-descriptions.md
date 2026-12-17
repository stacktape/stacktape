### 1.1 API

`POST /documents` creates a document and returns a link that accepts one upload for 15 minutes. `GET /documents/{id}`
returns the result. The file itself never passes through the API, so its size limits do not apply.

### 1.2 Uploads

An [S3 bucket](https://docs.stacktape.com/resources/storage/s3-bucket/). Each new file starts the `extract` function.

### 1.3 Extract

Sends the file to the model together with the schema, and saves the answer once it fits the schema. AWS runs a failed
event twice more.
