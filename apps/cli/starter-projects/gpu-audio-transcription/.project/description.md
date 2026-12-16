- Turns recordings into text with [Whisper](https://github.com/SYSTRAN/faster-whisper) on a GPU. Upload a file to S3, and the
  transcript with timestamps appears in another bucket.
- Each file starts a [batch job](https://docs.stacktape.com/resources/compute/batch-job/). The GPU machine starts for the job and stops after it, so you pay only
  for the minutes of work. The recordings never leave your AWS account.
- A base for any other GPU work: image generation, video processing or your own model.
