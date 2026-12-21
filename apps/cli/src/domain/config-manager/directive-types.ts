import type { ConfigResolver } from '@domain-services/config-manager/config-resolver';
/** A directive's function. It gets the directive's arguments, checked against `requiredParams` when it has them. */
type DirectiveFunction = (...args: unknown[]) => unknown;

export type Directive = {
  name: string;
  resolveFunction: (configResolver: ConfigResolver) => DirectiveFunction;
  localResolveFunction?: (configResolver: ConfigResolver) => DirectiveFunction;
  requiredParams: RequiredDirectivePrimitiveParams;
  lazyLoad?: boolean;
  isRuntime: boolean;
};

export type CustomDirective = Pick<Directive, 'name' | 'resolveFunction'>;

/** A built-in directive, or a custom one, which has only a name and a function. */
export type RegisteredDirective = CustomDirective & Partial<Omit<Directive, 'name' | 'resolveFunction'>>;

export type RequiredDirectivePrimitiveParams = { [propertyName: string]: 'boolean' | 'number' | 'string' };
