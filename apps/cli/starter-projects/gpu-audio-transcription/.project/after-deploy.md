- New AWS accounts may not use GPU machines until you ask. Before the first job, request at least 4 for **All G and VT Spot Instance
  Requests** in [Service Quotas](https://console.aws.amazon.com/servicequotas/home/services/ec2/quotas).
- Upload a recording to the `recordings` bucket. The bucket names are printed to the terminal:
  ```bash
  aws s3 cp interview.mp3 s3://<RECORDINGS_BUCKET>/
  ```
- The first job waits a few minutes for its machine. Then read `interview.mp3.json` in the `transcripts` bucket.
