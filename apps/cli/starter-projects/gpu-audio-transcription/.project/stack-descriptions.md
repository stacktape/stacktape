### 1.1 Transcribe

A [batch job](https://docs.stacktape.com/resources/compute/batch-job/) in a container with one GPU. `useSpotInstances` uses spare AWS capacity, which costs
much less. AWS can take such a machine back, so a job is tried up to three times.

### 1.2 Recordings and transcripts

Two [S3 buckets](https://docs.stacktape.com/resources/storage/s3-bucket/). A new file in the first one starts a job. The job reads it, and writes the
transcript to the second one.
