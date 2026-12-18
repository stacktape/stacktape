import { TextField, type TextFieldProps } from '@stacktape/ui-react/text-field';

/**
 * What every field of the wizard carries so that no browser or password manager offers anything about it: no "Save
 * password?", no saved logins, addresses or cards to fill in, no strong password to suggest, no spelling or
 * capitalising of a key. The wizard runs on `localhost` at a port that changes each time, so anything saved for it is
 * useless later, the Stacktape account's password included, and a secret must never end up in a password manager.
 *
 * `autocomplete="off"` alone does not do it: Chrome ignores it on password fields and for address and card autofill.
 * What makes Chrome and Safari offer to save is a `type="password"` field, so the wizard never renders one (see
 * `Field`'s `isConcealed`). The `data-*` attributes tell 1Password, LastPass, Bitwarden and Dashlane to leave the field
 * alone.
 */
export const NO_BROWSER_OFFERS = {
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
  'data-1p-ignore': true,
  'data-lpignore': 'true',
  'data-bwignore': true,
  'data-form-type': 'other'
} as const;

type InputProps = Extract<TextFieldProps, { multiline?: false }>;

export type FieldProps = Omit<InputProps, 'type' | keyof typeof NO_BROWSER_OFFERS | 'multiline'> & {
  /** Never `password`: a concealed value is `isConcealed`. */
  type?: 'text' | 'url' | 'search';
  /**
   * The characters show as dots, the way a password field shows them, in a plain text field: a password field is what
   * makes browsers offer to save the value.
   */
  isConcealed?: boolean;
};

/**
 * A text field of the wizard: `TextField` with `NO_BROWSER_OFFERS`, which callers cannot turn off. Every field the
 * wizard adds is one of these, so a new field is quiet by default.
 */
export function Field({ isConcealed = false, type = 'text', className, ...props }: FieldProps) {
  const classes = [className, isConcealed ? 'w-concealed' : undefined].filter(Boolean).join(' ');
  return (
    <TextField {...props} {...NO_BROWSER_OFFERS} {...(classes === '' ? {} : { className: classes })} type={type} />
  );
}
