import type { CertificateDetail } from '@domain-services/domain-manager/types';
import { ExpectedError } from './errors';

/** Null for a name without a registrable domain, such as `localhost` or an IP address. */
export const getApexDomain = (fullDomainName: string): string | null => {
  // Loaded on first use: every command loads this module for its error messages, and the list of public suffixes is big.
  const { parse }: typeof import('tldts') = require('tldts');
  return parse(fullDomainName).domain;
};

/** The apex domain of a domain a stack uses. Stacktape manages DNS and certificates by apex domain. */
export const requireApexDomain = (fullDomainName: string): string => {
  const apexDomain = getApexDomain(fullDomainName);
  if (!apexDomain) {
    throw new ExpectedError(
      'CONFIG',
      `Domain ${fullDomainName} has no registrable domain.`,
      'Use a domain name you can register, such as api.example.com.'
    );
  }
  return apexDomain;
};

export const normalizeDomainName = (domainName: string): string => domainName.replace(/\.$/, '').toLowerCase();

export const certificateSubjectNameCoversDomain = (subjectName: string, domainName: string): boolean => {
  const normalizedSubjectName = normalizeDomainName(subjectName);
  const normalizedDomainName = normalizeDomainName(domainName);
  if (!normalizedSubjectName.startsWith('*.')) {
    return normalizedSubjectName === normalizedDomainName;
  }

  const wildcardSuffix = normalizedSubjectName.slice(2);
  return (
    normalizedDomainName.endsWith(`.${wildcardSuffix}`) &&
    normalizedDomainName.split('.').length === wildcardSuffix.split('.').length + 1
  );
};

export const certificateCoversDomain = (certificate: CertificateDetail, domainName: string): boolean => {
  const subjectNames = certificate.SubjectAlternativeNames?.length
    ? certificate.SubjectAlternativeNames
    : [certificate.DomainName].filter((name): name is string => Boolean(name));
  return subjectNames.some((subjectName) => certificateSubjectNameCoversDomain(subjectName, domainName));
};

export const getAllParentDomains = (domainName: string) => {
  const result: string[] = [];
  let parentDomain = domainName;
  while (parentDomain.includes('.')) {
    result.push(parentDomain);
    parentDomain = parentDomain.slice(parentDomain.indexOf('.') + 1);
  }
  return result;
};
