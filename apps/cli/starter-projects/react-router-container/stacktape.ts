import { DockerfilePackaging, WebService, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const web = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
    }),
    resources: {
      cpu: 0.25,
      memory: 512,
    },
    cdn: {
      enabled: true,
    },
  });

  return {
    resources: {
      web,
    },
  };
});
