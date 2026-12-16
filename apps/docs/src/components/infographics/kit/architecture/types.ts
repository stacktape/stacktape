/** Where something is. Each kind has its own colour and icon, the ones AWS uses in its own diagrams; zones nest. */
export type ZoneKind = 'account' | 'region' | 'vpc' | 'public' | 'private' | 'zone' | 'place';

export type Zone = {
  id: string;
  name: string;
  /** `zone` is an availability zone, `place` anything else that holds things (your office, another provider). */
  kind: ZoneKind;
  /** The zone this one is inside. */
  in?: string;
  /** A quieter word after the name, such as a region. */
  note?: string;
};

export type Node = {
  id: string;
  name: string;
  /** A Stacktape resource type (`web-service`), or `user`, `internet`, `computer`, `code`, `api`. */
  type: string;
  /** The zone it stands in. */
  in?: string;
  /** One short line under the name; `\n` starts a second one. */
  detail?: string;
  /** The name is one from the config. */
  mono?: boolean;
  /** Copies that run: cubes of a container service, a database's writer and readers. */
  copies?: number;
  /** The most copies it scales to: dashed cubes. */
  upTo?: number;
  /** Several functions or jobs as one deck. */
  group?: boolean;
  /** The one resource the picture is about. */
  on?: boolean;
  /** There, but not what the picture is about. */
  quiet?: boolean;
};

export type Link = {
  from: string;
  to: string;
  /** One or two words on the line: a protocol, a port, what is sent. */
  label?: string;
  /** Its place in the order things happen. */
  step?: number;
  /** `main` (the default) is what the picture is about and moves; `quiet` is also there; `bad` is a failure. */
  tone?: 'main' | 'quiet' | 'bad';
  dashed?: boolean;
  /** Goes against the reading direction, such as an answer: it does not put its target after its source. */
  back?: boolean;
};
