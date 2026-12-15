import { LuChevronDown, LuChevronRight } from 'react-icons/lu';
import { findPage, NAV_SECTIONS, NAV_TOP, type NavItem } from './navigation';

/* One row of the navigation. The open page is a piece of grey tape, torn at its right end. */
const RailItem = ({ item: { label, icon: Icon }, on }: { item: NavItem; on: boolean }) => (
  <p className={`cs-rail__item${on ? ' cs-rail__item--on' : ''}`}>
    <Icon size={15} />
    <span>{label}</span>
  </p>
);

type Props = {
  /** Names to look for in the navigation: the page, then the breadcrumbs. */
  names: string[];
};

/**
 * The Console's navigation, with the section of the open page unfolded and the others folded, as in the Console. The
 * window cuts it off at the height of its page, so it never makes a picture taller.
 */
export const Rail = ({ names }: Props) => {
  const here = findPage(names);
  const isOpen = ({ label }: { label: string }) => label === here.section;
  /* The open section comes right after the three top items, so a short picture still shows where you are. */
  const sections = NAV_SECTIONS.toSorted((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
  return (
    <div className="cs-rail">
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
