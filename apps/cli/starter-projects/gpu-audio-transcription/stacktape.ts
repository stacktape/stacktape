import { BatchJob, Bucket, DockerfilePackaging, S3Integration, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const recordings = new Bucket({});
  const transcripts = new Bucket({});
  const transcribe = new BatchJob({
    container: {
      packaging: new DockerfilePackaging({
        buildContextPath: './',
      }),
    },
    resources: {
      cpu: 4,
      memory: 14000,
      gpu: 1,
    },
    useSpotInstances: true,
    retryConfig: {
      attempts: 3,
    },
    connectTo: [recordings, transcripts],
    events: [
      new S3Integration({
        bucketArn: recordings.arn,
        s3EventType: 's3:ObjectCreated:*',
      }),
    ],
  });

  return {
    resources: {
      recordings,
      transcripts,
      transcribe,
    },
  };
});
