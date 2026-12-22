import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { CertificateDetail } from '@aws-sdk/client-acm';
import { CertificateStatus, DomainStatus } from '@aws-sdk/client-acm';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { getAwsSdkManager, requireEnv, requireValue } from '@helper-lambdas/stacktapeServiceLambda/utils';
import { AwsIdentityProtectedClient } from '@stacktape-api/aws-identity-protected';
import { wait } from '@utils/misc';

export const defaultDomainCert: ServiceLambdaResolver<StpServiceCustomResourceProperties['defaultDomainCert']> = async (
  currentProps,
  _previousProps,
  operation,
  physicalResourceId,
  ctx
) => {
  let cert: CertificateDetail | undefined;
  let usEast1Cert: CertificateDetail | undefined;
  if (operation === 'Create' || operation === 'Update') {
    const region = requireEnv('AWS_REGION');
    const regions = region === 'us-east-1' ? [region] : [region, 'us-east-1'];
    [cert, usEast1Cert] = await Promise.all(
      regions.map((certRegion) => getSuitableCertificateForRegion(currentProps.certDomainSuffix, certRegion))
    );
    if (firstDomainValidation(cert).ValidationStatus !== DomainStatus.SUCCESS) {
      // Created only here: a stack without the Console has no API endpoint, and needs none for a validated certificate.
      const awsIdentityProtectedClient = new AwsIdentityProtectedClient();
      await awsIdentityProtectedClient.init({
        credentials: await defaultProvider()(),
        region,
        apiUrl: requireEnv('STACKTAPE_TRPC_API_ENDPOINT')
      });
      await awsIdentityProtectedClient.validateCertificate.mutate({
        certificateArn: certificateArnOf(cert),
        version: Number(currentProps.version)
      });
    }
    usEast1Cert = usEast1Cert || cert;

    while (
      (firstDomainValidation(cert).ValidationStatus !== DomainStatus.SUCCESS ||
        firstDomainValidation(usEast1Cert).ValidationStatus !== DomainStatus.SUCCESS) &&
      requireValue(ctx, 'its Lambda context').getRemainingTimeInMillis() > 30000
    ) {
      [cert, usEast1Cert] = await Promise.all([
        refreshCertificateInfo(certificateArnOf(cert)),
        refreshCertificateInfo(certificateArnOf(usEast1Cert))
      ]);
      if (
        firstDomainValidation(cert).ValidationStatus === DomainStatus.FAILED ||
        firstDomainValidation(usEast1Cert).ValidationStatus === DomainStatus.FAILED
      ) {
        throw new Error('Validation of certificates failed');
      }
      await wait(5000);
    }
    const areCertificatesReady =
      cert?.DomainValidationOptions?.[0]?.ValidationStatus === DomainStatus.SUCCESS &&
      usEast1Cert?.DomainValidationOptions?.[0]?.ValidationStatus === DomainStatus.SUCCESS;

    return {
      data: { certArn: cert?.CertificateArn, usEast1CertArn: usEast1Cert?.CertificateArn },
      physicalResourceId: cert?.CertificateArn,
      chainInvocation: !areCertificatesReady
    };
  }
  return { data: {}, physicalResourceId };
};

/** The validation of the certificate's main domain name, which ACM lists first. */
const firstDomainValidation = (certificate: CertificateDetail) =>
  requireValue(
    certificate.DomainValidationOptions?.[0],
    `the domain validation of certificate ${certificate.CertificateArn}`
  );

const certificateArnOf = (certificate: CertificateDetail) =>
  requireValue(certificate.CertificateArn, 'the ARN of a certificate it read from ACM');

const refreshCertificateInfo = async (certArn: string) => {
  const region = certArn.split(':')[3];
  const awsSdkManager = await getAwsSdkManager({ region });
  console.info(`Refreshing cert info ${certArn}`);
  return awsSdkManager.domains.getCertificate(certArn);
};

const getSuitableCertificateForRegion = async (certDomainSuffix: string, region: string) => {
  const wildcardDomainName = `*${certDomainSuffix}`;
  console.info(`Getting cert info in region ${region}`);
  const awsSdkManager = await getAwsSdkManager({ region });
  const certList = await awsSdkManager.domains.listCertificates([
    CertificateStatus.ISSUED,
    CertificateStatus.PENDING_VALIDATION
  ]);

  const certArn = requireValue(certList, `the certificate list of region ${region}`).find(
    ({ DomainName }) => DomainName === wildcardDomainName
  )?.CertificateArn;

  if (certArn) {
    console.info(`Found suitable cert in region ${region}: ${certArn}`);
    return awsSdkManager.domains.getCertificate(certArn);
  }

  console.info(`No suitable cert for region ${region} found. Creating new one...`);

  const cert = await awsSdkManager.domains.requestCertificate(wildcardDomainName);

  console.info(`Successfully created cert in region ${region}.`);

  return cert;
};
