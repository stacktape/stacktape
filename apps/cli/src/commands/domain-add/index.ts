import { stacktapeConsoleUrl } from 'src/config/params';
import { requireAwsField } from 'src/aws/response';
import type { CertificateDetail } from '@domain-services/domain-manager/types';
import { tuiManager } from '@application-services/tui-manager';
import { CertificateStatus } from '@aws-sdk/client-acm';
import { domainManager } from '@domain-services/domain-manager';
import { stpErrors } from '@errors';
import { consoleLinks } from '@stacktape/naming/console-links';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getApexDomain, normalizeDomainName } from '@utils/domains';
import { loadUserCredentials } from '../_utils/initialization';

const mergeCertificate = (certs: CertificateDetail[] | undefined, cert: CertificateDetail | undefined) => {
  if (!cert) {
    return certs;
  }
  return (certs || []).filter(({ CertificateArn }) => CertificateArn !== cert.CertificateArn).concat(cert);
};

export const commandDomainAdd = async () => {
  const domainName = normalizeDomainName(
    await tuiManager.promptText({
      message: 'Domain name (example: mydomain.com or api.internal.mydomain.com):'
    })
  );
  const apexDomain = getApexDomain(domainName);
  if (!apexDomain) {
    throw stpErrors.e38({ domainName });
  }
  const { region } = await loadUserCredentials();

  await domainManager.init({
    domains: [apexDomain]
  });
  const domainStatus = domainManager.getDomainStatus(apexDomain);
  if (!domainStatus.registered) {
    tuiManager.warn(`Domain ${tuiManager.makeBold(apexDomain)} is not registered. Register it first.`);
    tuiManager.hint(
      'Register via Route 53: https://us-east-1.console.aws.amazon.com/route53/home#DomainRegistration\n'
        .concat(`Prices start at $3/year for ${tuiManager.colorize('gray', '.click')}.\n`)
        .concat(`After purchase, manage and verify the domain in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`)
    );
    return;
  }
  let zoneInfo = domainStatus.hostedZoneInfo;
  if (!domainStatus.ownershipVerified) {
    // if there is NO hosted zone for our domain we will ask user if he wants to create it
    // he can than use this hosted zone to migrate his domain.

    tuiManager.info(
      [
        `DNS for ${tuiManager.makeBold(apexDomain)} is managed outside AWS.`,
        'To let Stacktape manage DNS/certs, move DNS to Route 53.',
        `To learn more about options, visit: ${tuiManager.terminalLink(
          'https://docs.stacktape.com/resources/networking/custom-domains/',
          'docs'
        )}\n`
      ].join('\n')
    );
    const controlDomainDnsWithAws = await tuiManager.promptConfirm({
      message: "Do you wish to manage your domain's DNS records in your AWS account?"
    });
    if (!controlDomainDnsWithAws) {
      tuiManager.warn('Domain add canceled.');
      return;
    }

    tuiManager.info('Route 53 hosted zones store DNS records.');

    if (!zoneInfo) {
      tuiManager.warn(
        [
          `No Route 53 hosted zone for ${tuiManager.makeBold(apexDomain)}.`,
          "Create one to manage the domain's DNS in AWS.",
          `${tuiManager.colorize('gray', 'Your registrar still controls the domain after creation.\n')}`
        ].join('\n')
      );

      const createHostedZone = await tuiManager.promptConfirm({
        message: `Proceed with creating hosted zone for the domain ${tuiManager.makeBold(apexDomain)} in your AWS account?`
      });
      if (!createHostedZone) {
        tuiManager.warn('Domain add canceled.');
        return;
      }
      zoneInfo = await awsSdkManager.domains.createHostedZone(apexDomain);
    }
    tuiManager.success(
      `Hosted zone created. Update your registrar to use these name servers:\n${tuiManager.colorize(
        'cyan',
        requireAwsField(zoneInfo.DelegationSet?.NameServers, 'NameServers')
          .map((ns) => `- ${ns}`)
          .join('\n')
      )}`
    );

    tuiManager.info(
      [
        'Next: set your registrar name servers to the values above.',
        "This tells your registrar to use Route 53 for your domain's DNS.\n"
      ].join('\n')
    );
    tuiManager.warn(
      `If the domain is already in use, copy existing DNS records into the hosted zone first: ${consoleLinks.route53HostedZone(
        requireAwsField(zoneInfo.HostedZone?.Id, 'HostedZone.Id').split('/')[2]
      )}\n`
    );
    tuiManager.info(
      [
        'Update name servers at your registrar. Guides:',
        '- GoDaddy: https://www.godaddy.com/en-ph/help/edit-my-domain-nameservers-664',
        '- NameCheap: https://www.namecheap.com/support/knowledgebase/article.aspx/767/10/how-to-change-dns-for-a-domain/',
        '- Hostinger: https://support.hostinger.com/en/articles/1696789-how-to-change-nameservers-at-hostinger',
        `${tuiManager.colorize('yellow', 'NOTE:')} Propagation can take hours to days.\n`
      ].join('\n')
    );
    tuiManager.hint(
      [
        `Open Stacktape Console to verify DNS ownership and continue setup: ${stacktapeConsoleUrl('/domains')}`,
        'If DNS is valid, you can continue with TLS certificate setup.\n'
      ].join('\n')
    );

    domainStatus.hostedZoneInfo = zoneInfo;
    await domainManager.storeDomainStatusIntoParameterStore({ domainName: apexDomain, status: domainStatus });
    return;
  }
  tuiManager.success('Domain ownership verified.');
  // The domain may have no certificate yet.
  let regionalCert: CertificateDetail | undefined = domainManager.getCorrectCertForDomainAndResource(
    domainName,
    'application-load-balancer'
  );
  let usEast1Cert: CertificateDetail | undefined = domainManager.getCorrectCertForDomainAndResource(domainName, 'cdn');
  if (!regionalCert || !usEast1Cert) {
    tuiManager.warn(`Stacktape can create free TLS certs for ${tuiManager.makeBold(domainName)} in your AWS account.`);
    const generateCerts = await tuiManager.promptConfirm({
      message: `Do you wish to generate certificates for ${tuiManager.makeBold(domainName)} in your AWS account?`
    });
    if (!generateCerts) {
      tuiManager.warn('Domain add canceled.');
      await domainManager.storeDomainStatusIntoParameterStore({ domainName: apexDomain, status: domainStatus });
      return;
    }
    const certRequests: Promise<CertificateDetail>[] = [];
    if (!regionalCert) {
      certRequests.push(awsSdkManager.domains.requestCertificate(domainName, false));
    }
    if (!usEast1Cert && region !== 'us-east-1') {
      certRequests.push(awsSdkManager.domains.requestCertificate(domainName, true));
    }
    const requestedCerts = await Promise.all(certRequests);
    regionalCert ||= requestedCerts.find(
      ({ CertificateArn }) => !requireAwsField(CertificateArn, 'CertificateArn').includes(':us-east-1:')
    );
    usEast1Cert ||= requestedCerts.find(({ CertificateArn }) =>
      requireAwsField(CertificateArn, 'CertificateArn').includes(':us-east-1:')
    );
    if (region === 'us-east-1') {
      // Here one certificate serves both, and the search above finds it under either name.
      usEast1Cert ||= regionalCert;
      regionalCert ||= usEast1Cert;
    }
  }
  // A missing certificate was requested above; in us-east-1 one certificate serves both.
  if (!regionalCert || !usEast1Cert) {
    throw new Error(`A TLS certificate for ${domainName} is missing after the requests.`);
  }
  tuiManager.success(`TLS certificate requests created for ${domainName}.`);
  const certsNeedingValidationRecord = [regionalCert, usEast1Cert].filter(
    (cert, index, certs): cert is CertificateDetail =>
      !!cert &&
      cert.Status !== CertificateStatus.ISSUED &&
      certs.findIndex((comparedCert) => comparedCert?.CertificateArn === cert.CertificateArn) === index
  );
  if (certsNeedingValidationRecord.length) {
    if (!zoneInfo) throw new Error(`The hosted zone of ${apexDomain} is missing.`);
    const hostedZoneId = requireAwsField(zoneInfo.HostedZone?.Id, 'HostedZone.Id');
    await Promise.all(
      certsNeedingValidationRecord.map((cert) =>
        awsSdkManager.domains.upsertCertificateValidationRecord(
          hostedZoneId,
          requireAwsField(
            cert.DomainValidationOptions?.find((domainValOpt) => domainValOpt.ResourceRecord)?.ResourceRecord,
            'ResourceRecord'
          )
        )
      )
    );
    tuiManager.success('Added DNS validation record(s) to the hosted zone.');
    tuiManager.info('Certificate validation can take a few minutes.');
    tuiManager.hint(`Check certificate status in Stacktape Console: ${stacktapeConsoleUrl('/domains')}`);
    if (domainName === apexDomain) {
      domainStatus.regionalCert = regionalCert;
      domainStatus.usEast1Cert = usEast1Cert;
    }
    domainStatus.regionalCerts = mergeCertificate(
      mergeCertificate(domainStatus.regionalCerts, domainStatus.regionalCert),
      regionalCert
    );
    domainStatus.usEast1Certs = mergeCertificate(
      mergeCertificate(domainStatus.usEast1Certs, domainStatus.usEast1Cert),
      usEast1Cert
    );
    await domainManager.storeDomainStatusIntoParameterStore({ domainName: apexDomain, status: domainStatus });
    return;
  }
  tuiManager.success('TLS certificates validated.');
  if (domainName === apexDomain) {
    domainStatus.regionalCert = regionalCert;
    domainStatus.usEast1Cert = usEast1Cert;
  }
  domainStatus.regionalCerts = mergeCertificate(
    mergeCertificate(domainStatus.regionalCerts, domainStatus.regionalCert),
    regionalCert
  );
  domainStatus.usEast1Certs = mergeCertificate(
    mergeCertificate(domainStatus.usEast1Certs, domainStatus.usEast1Cert),
    usEast1Cert
  );
  await domainManager.storeDomainStatusIntoParameterStore({ domainName: apexDomain, status: domainStatus });
  tuiManager.success(`Domain ready to use in ${region}.`);
};
