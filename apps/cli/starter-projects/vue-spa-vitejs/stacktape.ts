import { HostingBucket, LocalScript, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const web = new HostingBucket({
    uploadDirectoryPath: './dist',
    hostingContentType: 'single-page-app',
  });

  const build = new LocalScript({
    executeCommand: 'npm run build',
  });

  return {
    resources: {
      web,
    },
    scripts: {
      build,
    },
    hooks: {
      beforeDeploy: [
        {
          scriptName: 'build',
        },
      ],
    },
  };
});
