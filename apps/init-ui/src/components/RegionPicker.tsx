import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { AU, BH, BR, CA, DE, FR, GB, HK, IE, IN, IT, JP, KR, SE, SG, US, ZA } from 'country-flag-icons/react/3x2';

type Flag = typeof IE;

/** Every region Stacktape deploys to, the ones most people choose first, with the flag of the country it is in. */
export const REGIONS: ReadonlyArray<{ id: string; place: string; flag: Flag }> = [
  { id: 'us-east-1', place: 'N. Virginia', flag: US },
  { id: 'us-west-2', place: 'Oregon', flag: US },
  { id: 'eu-west-1', place: 'Ireland', flag: IE },
  { id: 'eu-central-1', place: 'Frankfurt', flag: DE },
  { id: 'ap-southeast-1', place: 'Singapore', flag: SG },
  { id: 'ap-southeast-2', place: 'Sydney', flag: AU },
  { id: 'us-east-2', place: 'Ohio', flag: US },
  { id: 'us-west-1', place: 'N. California', flag: US },
  { id: 'ca-central-1', place: 'Montreal', flag: CA },
  { id: 'sa-east-1', place: 'São Paulo', flag: BR },
  { id: 'eu-west-2', place: 'London', flag: GB },
  { id: 'eu-west-3', place: 'Paris', flag: FR },
  { id: 'eu-north-1', place: 'Stockholm', flag: SE },
  { id: 'eu-south-1', place: 'Milan', flag: IT },
  { id: 'ap-south-1', place: 'Mumbai', flag: IN },
  { id: 'ap-northeast-1', place: 'Tokyo', flag: JP },
  { id: 'ap-northeast-2', place: 'Seoul', flag: KR },
  { id: 'ap-northeast-3', place: 'Osaka', flag: JP },
  { id: 'ap-east-1', place: 'Hong Kong', flag: HK },
  { id: 'me-south-1', place: 'Bahrain', flag: BH },
  { id: 'af-south-1', place: 'Cape Town', flag: ZA }
];

/** "Ireland (eu-west-1)"; a region the list does not know by its code alone. */
export const regionLabel = (id: string): string => {
  const place = REGIONS.find((region) => region.id === id)?.place;
  return place === undefined ? id : `${place} (${id})`;
};

/**
 * The flag of the country a region is in, drawn as SVG (Windows shows flag emoji as two letters). Decorative: the
 * region's name beside it says the same. Nothing for a region the list does not know.
 */
export function RegionFlag({ region }: { region: string }) {
  const Flag = REGIONS.find((entry) => entry.id === region)?.flag;
  return Flag === undefined ? null : <Flag aria-hidden className="w-flag" focusable="false" />;
}

/** Every region as a select's options, a flag on each. One the list does not know, set by the file, is added at the end. */
export const regionOptions = (value: string): SelectOption<string>[] => {
  const ids = REGIONS.map((region) => region.id);
  return (ids.includes(value) ? ids : [...ids, value]).map((id) => ({
    value: id,
    label: regionLabel(id),
    icon: <RegionFlag region={id} />
  }));
};

/**
 * The region the file declares. A region already set to something Stacktape does not list (by the AWS profile, say) is
 * added to the list rather than silently replaced.
 */
export function RegionPicker({
  value,
  onChange,
  isDisabled = false,
  hideLabel = false,
  width
}: {
  value: string;
  onChange: (region: string) => void;
  isDisabled?: boolean;
  /** For a row that names the setting itself; the select keeps "Region" as its accessible name. */
  hideLabel?: boolean;
  width?: string | number;
}) {
  const options = regionOptions(value);

  return (
    <Select
      disabled={isDisabled}
      hideLabel={hideLabel}
      {...(width === undefined ? {} : { width })}
      label="Region"
      leading={<RegionFlag region={value} />}
      // The list is short enough to show whole. Without room for all of it below, it opens upwards instead of being
      // cut by the window's edge.
      minMenuHeight={280}
      name="region"
      onChange={(selected) => {
        if (selected !== null && !Array.isArray(selected)) onChange((selected as SelectOption<string>).value);
      }}
      options={options}
      reserveMessageSpace={false}
      value={options.find((option) => option.value === value) ?? null}
    />
  );
}
