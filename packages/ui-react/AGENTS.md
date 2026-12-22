# @stacktape/ui-react maintainer guide

This package owns reusable React UI, not a second application. Keep its exports explicit and its components
router-neutral. React consumers import the compiled subpath they need and import `@stacktape/ui-react/styles.css` once;
feature styles with large lazy dependencies may ship a separate stylesheet beside that feature.

## Current boundaries

- Each public component owns one top-level folder (`src/tabs/Tabs.tsx`, not `src/tabs.tsx`). Keep tests and small
  component-specific helpers beside it. There is no root barrel; every public entry point is an explicit package
  subpath.
- Reusable primitives currently include buttons and links, form controls, tabs, badges, dialog, tooltip, alerts,
  determinate progress, linear/section loaders, and responsive grid lists. Application wrappers may translate old prop
  names or add form-library/router behavior, but must not duplicate the primitive's DOM, focus, or interaction
  implementation.
- `resource-icon` owns the product-wide resource-to-icon/category mapping. `framework-icon` owns reusable framework
  artwork. The isometric diagram colours its own shapes by the same catalog's categories; do not put product category
  meaning under `isometric-diagram` or reproduce the mapping in an application.
- `resource-shape` draws one resource's isometric diagram shape at icon size, with the diagram's own drawing code in its
  small form (`node-shapes.tsx`, `detail: 'icon'`). Use it beside a resource's name where the diagram is shown nearby
  (the init wizard's rows), so a row and its node are the same object; Console keeps the flat `resource-icon`. It loads
  no layout, renderer or stylesheet.
- `command-line` is the one way to show a command to paste into a terminal: a prompt, the program accented, flags muted,
  wrapping between options, and a copy button. `copy-button` holds the copy buttons and the copied/failed feedback it
  uses. `copy-button/feedback` is the same copied/failed state and changing icon for a copy control an application draws
  itself. The Console still carries its own `Misc/CommandLine` until it switches to these subpaths.
- `steps` is the one way to show numbered steps: `Steps` and `Step` for a whole list, `StepMark` for a single numbered
  mark outside one. A step can be waiting, running, done or failed. The documentation and the init wizard use it; the
  Console still carries its own `StepNumber` until it switches.
- `link` with `tone="text"` is a link inside running text: dotted underline, solid on hover. `.stp-ui-text-links` gives
  every plain `a` inside a container the same look, for text an application does not render link by link.
- `link-button` is a `<button>` with that look, for an action inside a sentence that does not navigate ("Try again",
  "Not now"). It takes the sentence's font and the host's focus ring; `tone="muted"` is the quieter action beside a
  heading or under a list. `icon` puts a mark before the words, outside the line (the init wizard's "or Google GitHub").
  A host matches its own links through `--stp-link-underline` and `--stp-link-muted-color`, not by restyling it; a
  host's unlayered element reset must leave `.stp-ui-link-button` out, as the Console's does.
- `install-platform` detects the visitor's operating system and CPU architecture so the website and documentation
  preselect the matching installer. It is browser detection only; each application keeps its own install commands.
- `config-editor` is the editor frame: view navigation, panels, overlays and fullscreen layout. The host supplies the
  panels' content, Monaco behavior and actions.
- `isometric-diagram` is an independent component that accepts a parsed `StacktapeConfig`. It does not belong to or
  import ConfigEditor. Keep its entry point lazy in applications. `isometric-diagram/resource-solid` draws one resource
  as the solid of that diagram, and `resource-icon/aws-zone-icon` the icon of a VPC, a subnet or an account; the
  documentation's static diagrams use both.
- `monaco-editor` is the small lifecycle-safe base for Monaco models and editor instances. It has no Stacktape language
  services or toolbar.
- `monaco-yaml` is the Stacktape YAML language setup (schema associations, directive-aware diagnostics and the Monaco
  0.56 worker adapter for `monaco-yaml`). The host passes its Monaco namespace, serves the config schema and registers
  the `yaml` worker; the init wizard does so from the CLI. Console still carries its own copy in
  `components/StacktapeEditor` until it switches to this subpath.

Do not move a private API call, router, global store, account context, or navigation behavior into this package. Give an
application a thin adapter when those concerns must surround shared presentation. Conversely, do not rebuild shared
keyboard, focus, loading, or semantic behavior in an application wrapper.

## Styling

Components use stable `stp-ui-*` classes inside the `stacktape-ui` cascade layer and design-token variables. Accept
ordinary `className` and `style`; do not expose Emotion `Css`, Tailwind configuration, or a router type. Consumers may
attach Emotion's `css` prop because it compiles to `className`, without making Emotion part of this package's API.
Astro/Tailwind consumers import the same stylesheet and may map the underlying `--stp-*` tokens into Tailwind. Shared
components therefore use ordinary CSS and CSS variables—not Emotion, Tailwind utilities, or styled-component APIs.

Run:

```sh
pnpm --filter @stacktape/ui-react run typecheck
pnpm --filter @stacktape/ui-react run test
pnpm --filter @stacktape/ui-react run build
```

For the editor frame's boundaries, read `src/config-editor/AGENTS.md`. For the diagram's semantic and visual invariants,
read `src/isometric-diagram/AGENTS.md`.
