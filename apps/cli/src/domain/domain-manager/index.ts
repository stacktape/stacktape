import type { StpDomainStatus } from '@domain-services/domain-manager/types';
import type { CertificateDetail, StacktapeCertInfo } from '@domain-services/domain-manager/types';
import type { StpDomainAttachableResourceType } from '@domain-services/config-manager/resolved-types/resources';
import type { GetHostedZoneCommandOutput, HostedZone } from '@aws-sdk/client-route-53';
import type { WhoisSearchResult } from 'whoiser';
import { promises as dnsPromises } from 'node:dns';
import { operationProgress, type Activity } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import { tuiManager } from '@application-services/tui-manager';
import { CertificateStatus } from '@aws-sdk/client-acm';
import { stpErrors } from '@errors';
import { CliError } from '@utils/errors';
import type { StacktapeAppAddress } from '@domain-services/config-manager/utils/stacktape-app-domains';
import {
  HASHED_DEFAULT_DOMAINS_VERSION,
  REGISTERED_DEFAULT_DOMAINS_VERSION,
  getDefaultDomainRootSuffix,
  getDefaultDomainSuffixForStack,
  getPrefixForUserAppResourceDefaultDomainName,
  getStacktapeAppLabelProblem,
  DNS_LABEL_MAX_LENGTH
} from '@stacktape/naming/domain-names';
import {
  getSsmParameterNameForDomainInfo,
  parseDomainNameFromSmmParamName
} from '@stacktape/naming/ssm-parameter-paths';
import { COMMENT_FOR_STACKTAPE_ZONE } from 'src/config/constants';
import { jsonFetch } from '@utils/json-fetch';
import { areStringArraysContentsEqual } from '@utils/misc';
import { shortHash } from '@stacktape/naming/short-hash';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { requireAwsField } from 'src/aws/response';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { certificateCoversDomain, normalizeDomainName, requireApexDomain } from '@utils/domains';
import { validateDomain } from '@utils/validator';
import { parse as tldtsParse } from 'tldts';
import whoiser from 'whoiser';

type DefaultDomainsInfo = {
  suffix: string;
  certDomainSuffix: string;
  version: number;
  /** Version 3: the domain the Console registered for each default prefix. A prefix without one uses the suffix. */
  domains?: Record<string, string>;
};

/**
 * The default-domain version of a deployed stack, from the `version` its default-domain custom resources were deployed
 * with. Returns the oldest one if the stack somehow has several, and `null` when it has no default domains.
 */
const getDeployedDefaultDomainsVersion = (template: CloudFormationTemplate | undefined): number | null => {
  const versions = Object.values(template?.Resources ?? {})
    .map(({ Properties }) => {
      const properties = Properties as
        | { defaultDomain?: { version?: unknown }; defaultDomainCert?: { version?: unknown } }
        | undefined;
      return Number(properties?.defaultDomain?.version ?? properties?.defaultDomainCert?.version);
    })
    .filter((version) => Number.isInteger(version) && version > 0);
  return versions.length ? Math.min(...versions) : null;
};

const USABLE_CERTIFICATE_STATUSES: (string | undefined)[] = [
  CertificateStatus.ISSUED,
  CertificateStatus.PENDING_VALIDATION
];

/**
 * Whether a deploy can use the domain status without looking the domain up in AWS: its DNS is delegated to the hosted
 * zone and it has a live certificate both in the deploy region and in us-east-1, as `stacktape domain add` and the
 * Console create them.
 */
const isDomainStatusComplete = (status: StpDomainStatus | undefined): boolean => {
  const hasUsableCertificate = (certs: (CertificateDetail | undefined)[]) =>
    certs.some((cert) => USABLE_CERTIFICATE_STATUSES.includes(cert?.Status));
  return Boolean(
    status?.ownershipVerified &&
    status.hostedZoneInfo &&
    hasUsableCertificate([status.regionalCert, ...(status.regionalCerts || [])]) &&
    hasUsableCertificate([status.usEast1Cert, ...(status.usEast1Certs || [])])
  );
};

export class DomainManager {
  domainStatuses: { [domainName: string]: StpDomainStatus } = {};
  /** The deployed stack serves URLs on `*.stacktape-app.com` default domains. */
  deployedStackHasDefaultDomains = false;
  publicHostedZones: HostedZone[] = [];
  dnsResolver: dnsPromises.Resolver;
  // populating with dummy values to make resource resolvers work (in dummy mode) without trpc api
  defaultDomainsInfo: DefaultDomainsInfo = {
    suffix: '-xxxxxxxx.stacktape-app.com',
    certDomainSuffix: '.stacktape-app.com',
    version: 1
  };

  // populating with dummy values to make resource resolvers work (in dummy mode) without trpc api
  #stackName: string = 'project-stage';
  /** Names chosen in `customDomains`, by default prefix. */
  #chosenDomains = new Map<string, string>();
  init = async ({
    domains,
    fromParameterStore,
    parent
  }: {
    domains: string[];
    fromParameterStore?: boolean;
    /** The activity this one belongs to, such as loading the stack's metadata. */
    parent?: Activity;
  }) => {
    this.dnsResolver = new dnsPromises.Resolver();
    this.dnsResolver.setServers(['8.8.8.8']);
    await operationProgress.run(
      {
        kind: 'FETCH_DOMAIN_STATUSES',
        title: 'Fetching domain statuses',
        ...(parent && { instance: 'Domain statuses' })
      },
      async () => {
        if (domains.length) {
          await (fromParameterStore
            ? this.#fetchDomainStatusesFromParameterStore({ domains })
            : this.#fetchDomainStatuses({ domains }));
        }
      },
      parent
    );
  };

  /**
   * Loads the stack's `*.stacktape-app.com` names. A stack whose deployed default domains use version 1 or 2 keeps it,
   * so their URLs stay the same. A stack without default domains gets version 3: the Console registers a name for each
   * default prefix of `addresses` (`web-myshop-production`, or with a random tail when that is taken). Names chosen in
   * `customDomains` are registered for the stack on any version.
   *
   * Without the Console (`synth`, `validate`) nothing is registered: a new stack shows hashed version 2 names, and a
   * version 3 stack shows each prefix as its name, which is what the Console assigns unless the name was taken.
   */
  loadDefaultDomainsInfo = async ({
    stackName,
    deployedTemplate,
    fromControlPlane,
    addresses = []
  }: {
    stackName: string;
    deployedTemplate: CloudFormationTemplate | undefined;
    fromControlPlane: boolean;
    /** The configuration's `*.stacktape-app.com` addresses (`configManager.stacktapeAppAddresses`). */
    addresses?: StacktapeAppAddress[];
  }) => {
    this.#stackName = stackName;
    this.#chosenDomains = new Map(
      addresses.flatMap(({ prefix, chosen }) => (chosen ? [[prefix, chosen.domainName] as const] : []))
    );
    const deployedVersion = getDeployedDefaultDomainsVersion(deployedTemplate);
    this.deployedStackHasDefaultDomains = deployedVersion !== null;
    const stack = {
      stackName,
      region: globalStateManager.region,
      awsAccountId: globalStateManager.targetAwsAccountId
    };
    if (fromControlPlane) {
      const info = await stacktapeTrpcApiManager.apiClient.defaultDomainsInfo({
        ...stack,
        deployedVersion,
        defaultDomainPrefixes: [
          ...new Set(addresses.filter(({ served, chosen }) => served && !chosen).map(({ prefix }) => prefix))
        ],
        chosenLabels: [...new Set(addresses.flatMap(({ chosen }) => (chosen ? [chosen.label] : [])))]
      });
      // A Console that registers names always answers `domains`. An older one ignores chosen names, so their DNS
      // records would be refused in the middle of the deploy.
      if (this.#chosenDomains.size && !info?.domains) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'STACKTAPE_APP_NAME_UNSUPPORTED_BY_CONSOLE',
          message: `The Stacktape Console does not register stacktape-app.com names from customDomains yet, so ${[...this.#chosenDomains.values()].join(', ')} cannot be used.`,
          hints: ['Remove the name from customDomains to deploy with the default address, or try again later.']
        });
      }
      this.defaultDomainsInfo = this.#validateDefaultDomainsInfo(info);
      return;
    }
    const version = deployedVersion ?? HASHED_DEFAULT_DOMAINS_VERSION;
    this.defaultDomainsInfo = this.#validateDefaultDomainsInfo({
      suffix: getDefaultDomainSuffixForStack({ ...stack, accountId: stack.awsAccountId, version }),
      certDomainSuffix: getDefaultDomainRootSuffix({ version }),
      version,
      domains:
        version === REGISTERED_DEFAULT_DOMAINS_VERSION
          ? Object.fromEntries(
              addresses
                .filter(
                  ({ prefix, chosen }) =>
                    !chosen && !getStacktapeAppLabelProblem(prefix, { maxLength: DNS_LABEL_MAX_LENGTH })
                )
                .map(({ prefix }) => [prefix, `${prefix}${getDefaultDomainRootSuffix({ version })}`])
            )
          : undefined
    });
  };

  #validateDefaultDomainsInfo(info: Partial<DefaultDomainsInfo> | undefined): DefaultDomainsInfo {
    if (!info || info?.suffix === undefined || info?.certDomainSuffix === undefined || info?.version === undefined) {
      throw new Error(`Fetched default domains info invalid: ${JSON.stringify(info)}`);
    }
    return {
      suffix: info.suffix,
      certDomainSuffix: info.certDomainSuffix,
      version: info.version,
      ...(info.domains && { domains: info.domains })
    };
  }

  getDomainStatus = (domainName: string): StpDomainStatus => {
    return this.domainStatuses[requireApexDomain(domainName)];
  };

  getDefaultDomainForResource = ({
    stpResourceName,
    cdn,
    customPrefix
  }: {
    stpResourceName: string;
    cdn?: boolean;
    customPrefix?: string;
  }) => {
    let prefix =
      customPrefix ||
      getPrefixForUserAppResourceDefaultDomainName({ stpResourceName, cdn, stackName: this.#stackName });
    const named = this.#chosenDomains.get(prefix) ?? this.defaultDomainsInfo.domains?.[prefix];
    if (named) return named;
    const labelSuffixLength = this.defaultDomainsInfo.suffix.split('.')[0].length;
    if (prefix.length + labelSuffixLength > 63) {
      const prefixHash = shortHash(prefix);
      prefix = `${prefix.slice(0, 63 - prefixHash.length - labelSuffixLength)}${prefixHash}`;
    }
    return `${prefix}${this.defaultDomainsInfo.suffix}`;
  };

  #fetchDomainStatusesFromParameterStore = async ({ domains }: { domains: string[] }) => {
    const parameters = await awsSdkManager.parameterStore.getMany({
      names: domains.map((domainName) =>
        getSsmParameterNameForDomainInfo({ domainName, region: globalStateManager.region })
      )
    });

    await Promise.all(
      (parameters || []).map(async ({ Name, Value }) => {
        const domainName = parseDomainNameFromSmmParamName({
          paramName: requireAwsField(Name, 'Name'),
          region: globalStateManager.region
        });
        validateDomain(domainName);
        const status = JSON.parse(requireAwsField(Value, 'Value')) as StpDomainStatus;
        const certificateStatusSignatureBeforeRefresh = this.#getCertificateStatusSignature(status);
        await this.#refreshCachedCertificates(status);
        const lookupNameServers = await this.resolveCurrentNameServersForDomain(domainName);
        // refreshing few properties that are quick to verify
        status.registered = !!lookupNameServers;
        status.ownershipVerified = areStringArraysContentsEqual(
          status.hostedZoneInfo?.DelegationSet?.NameServers,
          lookupNameServers
        );
        this.domainStatuses[domainName] = status;
        if (certificateStatusSignatureBeforeRefresh !== this.#getCertificateStatusSignature(status)) {
          await this.storeDomainStatusIntoParameterStore({ domainName, status });
        }
      })
    );

    // Only `stacktape domain add` writes the parameter. A domain set up in the Console or by hand has none, and one
    // written before the setup finished lacks the delegation or the certificates the Console added later.
    const domainsToLookUp = domains.filter((domainName) => !isDomainStatusComplete(this.domainStatuses[domainName]));
    if (domainsToLookUp.length) {
      await this.#lookUpDomainStatusesForDeploy({ domains: domainsToLookUp });
    }
  };

  /**
   * Looks the domains up in Route 53 and ACM the way `stacktape domain add` does, and stores a complete result so the
   * next deploy reads it from the parameter again. A cached status stays when the lookup fails or finds the domain
   * undelegated: it may still work for a domain that brings its own certificate.
   */
  #lookUpDomainStatusesForDeploy = async ({ domains }: { domains: string[] }) => {
    let publicHostedZones: HostedZone[];
    try {
      publicHostedZones = await this.#listAllPublicHostedZones();
    } catch (error) {
      if (domains.some((domainName) => !this.domainStatuses[domainName])) throw error;
      tuiManager.debug(`Could not list hosted zones to refresh the cached domain statuses: ${error}`);
      return;
    }
    this.publicHostedZones = publicHostedZones;
    await Promise.all(
      domains.map(async (domainName) => {
        const cachedStatus = this.domainStatuses[domainName];
        let status: StpDomainStatus;
        try {
          status = await this.#fetchDomainStatus(domainName, { useWhois: false });
        } catch (error) {
          if (!cachedStatus) throw error;
          tuiManager.debug(`Could not refresh the cached status of domain ${domainName}: ${error}`);
          return;
        }
        if (cachedStatus && !status.ownershipVerified) {
          return;
        }
        this.domainStatuses[domainName] = status;
        if (isDomainStatusComplete(status)) {
          // A parameter that cannot be written only means the next deploy looks the domain up again.
          await this.storeDomainStatusIntoParameterStore({ domainName, status }).catch((error) =>
            tuiManager.debug(`Could not cache the status of domain ${domainName}: ${error}`)
          );
        }
      })
    );
  };

  storeDomainStatusIntoParameterStore = async ({
    domainName,
    status
  }: {
    domainName: string;
    status: StpDomainStatus;
  }) => {
    // A standard parameter holds at most 4,096 characters, and four full certificate descriptions exceed it. A deploy
    // describes every cached certificate again before using it, and Stacktape 3 reads only the ARN and status.
    const cachedCertificate = (cert: CertificateDetail): CertificateDetail => ({
      CertificateArn: cert.CertificateArn,
      DomainName: cert.DomainName,
      SubjectAlternativeNames: cert.SubjectAlternativeNames,
      Status: cert.Status
    });
    const cleanedStatus: StpDomainStatus = {
      registered: status.registered,
      ownershipVerified: status.ownershipVerified,
      hostedZoneInfo: status.hostedZoneInfo && {
        HostedZone: status.hostedZoneInfo.HostedZone,
        DelegationSet: status.hostedZoneInfo.DelegationSet
      },
      regionalCert: status.regionalCert && cachedCertificate(status.regionalCert),
      usEast1Cert: status.usEast1Cert && cachedCertificate(status.usEast1Cert),
      regionalCerts: status.regionalCerts?.map(cachedCertificate),
      usEast1Certs: status.usEast1Certs?.map(cachedCertificate)
    };
    await awsSdkManager.parameterStore.put({
      name: getSsmParameterNameForDomainInfo({ domainName, region: globalStateManager.region }),
      value: JSON.stringify(cleanedStatus)
    });
  };

  #fetchDomainStatuses = async ({ domains }: { domains: string[] }) => {
    this.publicHostedZones = await this.#listAllPublicHostedZones();
    await Promise.all(
      domains.map(async (domainName) => {
        validateDomain(domainName);
        const status = await this.#fetchDomainStatus(domainName, { useWhois: true });
        this.domainStatuses[domainName] = status;
      })
    );
  };

  /**
   * `stacktape domain add` asks the registry (`useWhois`), which knows about a name server change first. A deploy asks
   * DNS, as it does for cached statuses, so both agree and a deploy needs no registry service.
   */
  #fetchDomainStatus = async (domainName: string, { useWhois }: { useWhois: boolean }): Promise<StpDomainStatus> => {
    const lookupNameServers = useWhois
      ? await this.resolveCurrentNameServersForDomain(domainName, true)
      : await this.resolveCurrentNameServersForDomain(domainName).catch((error: NodeJS.ErrnoException) => {
          if (error?.code === dnsPromises.NOTFOUND || error?.code === dnsPromises.NODATA) return undefined;
          throw error;
        });
    // if we were unable to lookup nameservers, the domain is not registered
    if (!lookupNameServers) {
      return {
        registered: false,
        ownershipVerified: false,
        hostedZoneInfo: undefined,
        regionalCert: undefined,
        usEast1Cert: undefined
      };
    }
    const { nameServersMatch, zone } = await this.#findMatchingHostedZone(lookupNameServers, domainName);
    // we will create certificates for stacktape only after we are sure, we have domain under aws control.
    if (nameServersMatch) {
      // check certificates for domain
      // get info about all available certificates - both current region and eu-east-1 region
      const certificatesInfo = await this.#getCertificatesRecordedInHostedZone(
        requireAwsField(zone.HostedZone?.Id, 'HostedZone.Id'),
        domainName
      );
      return {
        registered: true,
        ownershipVerified: true,
        regionalCert: certificatesInfo?.regionalCert,
        usEast1Cert: certificatesInfo?.usEast1Cert,
        regionalCerts: certificatesInfo?.regionalCerts,
        usEast1Certs: certificatesInfo?.usEast1Certs,
        hostedZoneInfo: zone
      };
    }
    return {
      registered: true,
      ownershipVerified: false,
      hostedZoneInfo: zone,
      regionalCert: undefined,
      usEast1Cert: undefined
    };
  };

  getCertificateForDomain = (fullDomainName: string, attachingTo: StpDomainAttachableResourceType) => {
    // this.validateDomainUsability(fullDomainName);
    const cert = this.getCorrectCertForDomainAndResource(fullDomainName, attachingTo);
    const region = attachingTo === 'cdn' || attachingTo === 'appsync-api' ? 'us-east-1' : globalStateManager.region;
    if (!cert) {
      throw stpErrors.e39({ fullDomainName, attachingTo, region });
    }
    if (cert.Status !== CertificateStatus.ISSUED) {
      throw stpErrors.e40({ fullDomainName, certificateStatus: requireAwsField(cert.Status, 'Status') });
    }
    return requireAwsField(cert.CertificateArn, 'CertificateArn');
  };

  getCorrectCertForDomainAndResource = (
    fullDomainName: string,
    attachingTo: StpDomainAttachableResourceType
  ): CertificateDetail | undefined => {
    const domainStatus = this.getDomainStatus(fullDomainName);
    const certs =
      attachingTo === 'cdn' || attachingTo === 'appsync-api'
        ? [domainStatus?.usEast1Cert, ...(domainStatus?.usEast1Certs || [])]
        : [domainStatus?.regionalCert, ...(domainStatus?.regionalCerts || [])];
    return this.#findCertificateCoveringDomain(
      certs.filter((cert): cert is CertificateDetail => Boolean(cert)),
      fullDomainName
    );
  };

  validateDomainUsability = (fullDomainName: string) => {
    const domainStatus = this.getDomainStatus(fullDomainName);
    if (!domainStatus) {
      throw stpErrors.e88({ domainName: fullDomainName });
    }
    if (!domainStatus.registered) {
      throw stpErrors.e48({ domainName: fullDomainName });
    }
    if (!domainStatus?.ownershipVerified) {
      throw stpErrors.e49({
        domainName: fullDomainName,
        desiredNameServers: domainStatus.hostedZoneInfo?.DelegationSet?.NameServers
      });
    }
  };

  resolveCurrentNameServersForDomain = async (domainName: string, useWhois = false): Promise<string[] | undefined> => {
    let nameServers: string[] | undefined;
    if (useWhois) {
      const domainNameTld = tldtsParse(domainName).publicSuffix;
      const dnsRegistrationBootstrapJson: { services: string[][] } = await jsonFetch(
        'https://data.iana.org/rdap/dns.json'
      );

      const ianaBootstrapFileEntry = dnsRegistrationBootstrapJson.services.find(
        ([tlds]) => domainNameTld !== null && tlds.includes(domainNameTld)
      );

      if (ianaBootstrapFileEntry) {
        const [, availableWhoisUrls] = ianaBootstrapFileEntry || [];

        const domainInfo = await jsonFetch(`${availableWhoisUrls[0]}domain/${domainName}`);

        nameServers = domainInfo.nameservers.map(({ ldhName }) => ldhName);
      }
      if (!nameServers) {
        const whoisResponse = await whoiser(domainName, { follow: 1 });
        // response may contain multiple search results from different WHOIS servers
        // we will take first one which contains nameservers
        nameServers = Object.values(whoisResponse).find(
          (serverResponse: WhoisSearchResult) => serverResponse?.['Name Server']
        )?.['Name Server'];
      }
      if (!nameServers) {
        nameServers = await this.dnsResolver.resolveNs(domainName);
      }
    } else {
      nameServers = await this.dnsResolver.resolveNs(domainName);
    }
    return nameServers.map((nameServer: string) => nameServer.toLowerCase());
  };

  findAuthoritativePublicHostedZoneId = async (domainName: string): Promise<string | undefined> => {
    const normalize = (value: string | undefined) => requireAwsField(value, 'Name').replace(/\.$/, '').toLowerCase();
    const normalizedDomain = normalize(domainName);
    const zones = (await awsSdkManager.domains.listHostedZones())
      .filter(({ Config }) => !Config?.PrivateZone)
      .filter(({ Name }) => normalizedDomain === normalize(Name) || normalizedDomain.endsWith(`.${normalize(Name)}`))
      .sort((left, right) => normalize(right.Name).length - normalize(left.Name).length);

    // Resolve from the identity domain toward its parents so a subdomain delegated elsewhere never falls through to
    // a Route 53 parent zone that is present in the account but is not authoritative for that identity.
    let delegatedNameServers: string[] | undefined;
    const labels = normalizedDomain.split('.');
    for (let index = 0; index < labels.length - 1 && !delegatedNameServers; index += 1) {
      try {
        delegatedNameServers = await this.resolveCurrentNameServersForDomain(labels.slice(index).join('.'));
      } catch {
        // A non-zone name normally returns ENODATA; continue to its parent delegation.
      }
    }
    if (!delegatedNameServers) return undefined;

    for (const zone of zones) {
      const details = await awsSdkManager.domains.getHostedZone(requireAwsField(zone.Id, 'Id'));
      if (areStringArraysContentsEqual(details.DelegationSet?.NameServers, delegatedNameServers)) {
        return requireAwsField(details.HostedZone?.Id, 'HostedZone.Id').replace(/^\/hostedzone\//, '');
      }
    }
    return undefined;
  };

  #refreshCachedCertificates = async (status: StpDomainStatus) => {
    const refreshedCertificates = new Map<string, Promise<CertificateDetail>>();
    const getRefreshedCertificate = (cert: CertificateDetail) => {
      if (!cert.CertificateArn) {
        return Promise.resolve(cert);
      }
      const useUsEast1Acm = cert.CertificateArn.includes(':us-east-1:');
      const cacheKey = `${useUsEast1Acm}:${cert.CertificateArn}`;
      let refreshedCertificate = refreshedCertificates.get(cacheKey);
      if (!refreshedCertificate) {
        refreshedCertificate = awsSdkManager.domains.getCertificate(cert.CertificateArn, useUsEast1Acm);
        refreshedCertificates.set(cacheKey, refreshedCertificate);
      }
      return refreshedCertificate;
    };

    const [regionalCert, usEast1Cert] = await Promise.all([
      status.regionalCert && getRefreshedCertificate(status.regionalCert),
      status.usEast1Cert && getRefreshedCertificate(status.usEast1Cert)
    ]);
    status.regionalCert = regionalCert;
    status.usEast1Cert = usEast1Cert;
    if (status.regionalCerts) {
      status.regionalCerts = await Promise.all(status.regionalCerts.map(getRefreshedCertificate));
    }
    if (status.usEast1Certs) {
      status.usEast1Certs = await Promise.all(status.usEast1Certs.map(getRefreshedCertificate));
    }
  };

  #getCertificateStatusSignature = (status: StpDomainStatus) => {
    return [status.regionalCert, status.usEast1Cert, ...(status.regionalCerts || []), ...(status.usEast1Certs || [])]
      .filter((cert): cert is CertificateDetail => Boolean(cert?.CertificateArn))
      .map((cert) => `${cert.CertificateArn}:${cert.Status}`)
      .sort()
      .join('|');
  };

  #listAllPublicHostedZones = async () => {
    return (await awsSdkManager.domains.listHostedZones()).filter(({ Config }) => !Config?.PrivateZone);
  };

  #findMatchingHostedZone = async (
    lookupNameServers: string[],
    domainName: string
  ): Promise<
    | { nameServersMatch: true; zone: GetHostedZoneCommandOutput }
    | { nameServersMatch: false; zone: GetHostedZoneCommandOutput | undefined }
  > => {
    const relevantPublicHostedZones = await Promise.all(
      this.publicHostedZones
        .filter(({ Name }) => normalizeDomainName(requireAwsField(Name, 'Name')) === normalizeDomainName(domainName))
        .map(async ({ Id }) => awsSdkManager.domains.getHostedZone(requireAwsField(Id, 'Id')))
    );

    const fullMatch = relevantPublicHostedZones.find(({ DelegationSet }) => {
      return areStringArraysContentsEqual(DelegationSet?.NameServers, lookupNameServers);
    });

    if (fullMatch) {
      return { nameServersMatch: true, zone: fullMatch };
    }
    return {
      nameServersMatch: false,
      // `stacktape domain add` comments its zones `STACKTAPE`, the Console `Created by Stacktape Console`.
      zone: relevantPublicHostedZones.find(({ HostedZone }) =>
        HostedZone?.Config?.Comment?.toUpperCase().includes(COMMENT_FOR_STACKTAPE_ZONE)
      )
    };
  };

  #findCertificateCoveringDomain = (certs: CertificateDetail[], domainName: string) => {
    return certs
      .filter((cert) => certificateCoversDomain(cert, domainName))
      .sort(
        (cert1, cert2) =>
          this.#getCertificateSpecificity(cert2, domainName) - this.#getCertificateSpecificity(cert1, domainName)
      )
      .at(0);
  };

  #getCertificateSpecificity = (cert: CertificateDetail, domainName: string) => {
    const normalizedDomainName = normalizeDomainName(domainName);
    const subjectNames = cert.SubjectAlternativeNames?.length
      ? cert.SubjectAlternativeNames
      : [cert.DomainName].filter((name): name is string => Boolean(name));
    if (subjectNames.some((subjectName) => normalizeDomainName(subjectName) === normalizedDomainName)) {
      return 2;
    }
    if (subjectNames.some((subjectName) => normalizeDomainName(subjectName).startsWith('*.'))) {
      return 1;
    }
    return 0;
  };

  #certificateMayCoverApexDomain = (certSummary: { DomainName?: string }, apexDomain: string) => {
    const certDomainName = certSummary.DomainName && normalizeDomainName(certSummary.DomainName);
    const normalizedApexDomain = normalizeDomainName(apexDomain);
    return certDomainName === normalizedApexDomain || certDomainName?.endsWith(`.${normalizedApexDomain}`);
  };

  #certificateHasValidationRecordInHostedZone = (
    certInfo: CertificateDetail,
    recordsForHostedZone: { Name?: string }[]
  ) => {
    return certInfo.DomainValidationOptions?.some(({ ResourceRecord }) =>
      recordsForHostedZone.some(({ Name }) => Name === ResourceRecord?.Name)
    );
  };

  // returns object StacktapeCertInfo
  // if object contains information about certificate, it means suitable certificate was found which also has record within hostedZone
  #getCertificatesRecordedInHostedZone = async (
    hostedZoneId: string,
    domainName: string
  ): Promise<StacktapeCertInfo> => {
    const [certsForDomain, usEast1CertsForDomain] = await Promise.all([
      Promise.all(
        requireAwsField(
          await awsSdkManager.domains.listCertificates(
            [CertificateStatus.ISSUED, CertificateStatus.PENDING_VALIDATION],
            false
          ),
          'CertificateSummaryList'
        )
          .filter((certSummary) => this.#certificateMayCoverApexDomain(certSummary, domainName))
          .map(({ CertificateArn }) =>
            awsSdkManager.domains.getCertificate(requireAwsField(CertificateArn, 'CertificateArn'))
          )
      ),
      Promise.all(
        requireAwsField(
          await awsSdkManager.domains.listCertificates(
            [CertificateStatus.ISSUED, CertificateStatus.PENDING_VALIDATION],
            true
          ),
          'CertificateSummaryList'
        )
          .filter((certSummary) => this.#certificateMayCoverApexDomain(certSummary, domainName))
          .map(({ CertificateArn }) =>
            awsSdkManager.domains.getCertificate(requireAwsField(CertificateArn, 'CertificateArn'), true)
          )
      )
    ]).then((certificateLists) =>
      certificateLists.map((certList) =>
        certList.sort(({ CertificateArn: certArn1 }, { CertificateArn: certArn2 }) =>
          requireAwsField(certArn1, 'CertificateArn').localeCompare(requireAwsField(certArn2, 'CertificateArn'))
        )
      )
    );

    if (!certsForDomain?.length && !usEast1CertsForDomain?.length) {
      return {};
    }
    const recordsForHostedZone = await awsSdkManager.domains.listHostedZoneRecords(hostedZoneId);

    const regionalCerts = certsForDomain.filter((certInfo) =>
      this.#certificateHasValidationRecordInHostedZone(certInfo, recordsForHostedZone)
    );
    const usEast1Certs = usEast1CertsForDomain.filter((certInfo) =>
      this.#certificateHasValidationRecordInHostedZone(certInfo, recordsForHostedZone)
    );
    return {
      regionalCert: this.#findCertificateCoveringDomain(regionalCerts, domainName),
      usEast1Cert: this.#findCertificateCoveringDomain(usEast1Certs, domainName),
      regionalCerts,
      usEast1Certs
    };
  };
}

export const domainManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new DomainManager());
