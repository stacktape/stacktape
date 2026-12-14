import { describe, expect, it } from 'bun:test';
import { awsProblemOf, keyProblems, keyRefusal, ssoStartUrlProblem, stackConsoleUrl } from './aws-login';

const rejected = (detail: string) => awsProblemOf({ available: false, reason: 'rejected', detail });

describe('why AWS is not usable', () => {
  it.each([
    ['The SSO session associated with this profile has expired', 'expired'],
    ['ExpiredToken: The security token included in the request is expired', 'expired'],
    ['InvalidClientTokenId: The security token included in the request is invalid', 'invalid'],
    ['SignatureDoesNotMatch', 'invalid'],
    ['AccessDenied: not authorized to perform: sts:GetCallerIdentity with an explicit deny', 'denied'],
    ['getaddrinfo ENOTFOUND sts.eu-west-1.amazonaws.com', 'unknown']
  ])('%p → %p', (detail, expected) => {
    expect(rejected(detail)).toBe(expected as ReturnType<typeof awsProblemOf>);
  });
});

describe('a pasted access key', () => {
  it('is checked by field before it is sent', () => {
    expect(keyProblems('AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toEqual({});
    expect(Object.keys(keyProblems('wrong', 'short'))).toEqual(['keyId', 'secret']);
  });

  it('refused by AWS says which of the two to copy again', () => {
    expect(Object.keys(keyRefusal('SignatureDoesNotMatch: The request signature we calculated'))).toEqual(['secret']);
    expect(Object.keys(keyRefusal('InvalidClientTokenId: The security token is invalid'))).toEqual(['keyId']);
  });
});

describe('the stack in the AWS console', () => {
  it('opens the stack itself when its id is known, and a search for its name otherwise', () => {
    expect(stackConsoleUrl('eu-west-1', 'shop-dev', 'arn:x')).toContain('stackinfo?stackId=arn%3Ax');
    expect(stackConsoleUrl('eu-west-1', 'shop-dev', undefined)).toContain('filteringText=shop-dev');
  });
});

describe('a typed AWS access portal URL', () => {
  it.each([
    ['https://acme.awsapps.com/start', undefined],
    ['acme.awsapps.com', undefined],
    ['  https://identitycenter.amazonaws.com/ssoins-1234  ', undefined],
    ['', 'Enter your AWS access portal URL.'],
    ['acme', 'Enter the whole address, like https://acme.awsapps.com/start.'],
    ['http://acme.awsapps.com/start', 'Enter the whole address, like https://acme.awsapps.com/start.']
  ])('%p', (typed, expected) => {
    expect(ssoStartUrlProblem(typed)).toBe(expected);
  });
});
