import type { CSSProperties } from 'react';
import { LuChevronDown, LuChevronRight } from 'react-icons/lu';
import { findPage, NAV_SECTIONS, NAV_TOP, type NavItem } from './navigation';

/* One row of the navigation. The open page is a piece of grey tape, torn at its right end. */
const RailItem = ({ item: { label, icon: Icon }, on }: { item: NavItem; on: boolean }) => (
  <p className={`cs-rail__item${on ? ' cs-rail__item--on' : ''}`}>
    <Icon size={15} />
    <span>{label}</span>
  </p>
);

/* How many rows down the open page is, for the least height of the navigation. */
const rowsStyle = (rows: number): CSSProperties & { '--cs-rows': number } => ({ '--cs-rows': rows });

type Props = {
  crumbs: string[];
};

/**
 * The Console's navigation, with the section of the open page unfolded and the others folded, as in the Console. The
 * window cuts it off at the height of its page, but never before the page it is on.
 */
export const Rail = ({ crumbs }: Props) => {
  const here = findPage(crumbs);
  const isOpen = ({ label }: { label: string }) => label === here.section;
  /* The open section comes right after the three top items, so a short picture still shows where you are. */
  const sections = NAV_SECTIONS.toSorted((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
  const items = sections[0] && isOpen(sections[0]) ? sections[0].items : NAV_TOP;
  const rows = items.findIndex(({ label }) => label === here.label) + 1 + (items === NAV_TOP ? 0 : NAV_TOP.length);
  return (
    <div className={`cs-rail${items === NAV_TOP ? '' : ' cs-rail--section'}`} style={rowsStyle(rows)}>
      <div className="cs-rail__in">
        {NAV_TOP.map((item) => (
          <RailItem item={item} on={!here.section && item.label === here.label} key={item.label} />
        ))}
        {sections.map((section) => (
          <div className="cs-rail__section" key={section.label}>
            <p className="cs-rail__head">
              {isOpen(section) ? <LuChevronDown size={13} /> : <LuChevronRight size={13} />}
              {section.label}
            </p>
            {isOpen(section) &&
              section.items.map((item) => <RailItem item={item} on={item.label === here.label} key={item.label} />)}
          </div>
        ))}
      </div>
    </div>
  );
};
