/** What every part that can be a whole picture takes: with `label` it gets its own frame and goes straight into MDX. */
export type FrameProps = {
  /** What the picture shows, for screen readers. Makes the part a whole picture with its own frame. */
  label?: string;
  /** A heading inside the frame. Say what the picture shows. */
  title?: string;
  /** A quieter word beside the title: the unit, the region, what was measured. */
  meta?: string;
  /** Where the numbers come from. */
  source?: string;
  caption?: string;
  readable?: boolean;
  wide?: boolean;
};

/** The frame's own props, out of a part's. */
export const frameOf = ({ label, title, meta, source, caption, readable, wide }: FrameProps): FrameProps => ({
  label,
  title,
  meta,
  source,
  caption,
  readable,
  wide
});
