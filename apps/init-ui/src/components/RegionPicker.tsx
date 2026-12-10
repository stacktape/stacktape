import { Select, type SelectOption } from '@stacktape/ui-react/select';

/** Every region Stacktape deploys to, the ones most people choose first. */
export const REGIONS: ReadonlyArray<{ id: string; place: string }> = [
  { id: 'us-east-1', place: 'N. Virginia' },
  { id: 'us-west-2', place: 'Oregon' },
  { id: 'eu-west-1', place: 'Ireland' },
  { id: 'eu-central-1', place: 'Frankfurt' },
  { id: 'ap-southeast-1', place: 'Singapore' },
  { id: 'ap-southeast-2', place: 'Sydney' },
  { id: 'us-east-2', place: 'Ohio' },
  { id: 'us-west-1', place: 'N. California' },
  { id: 'ca-central-1', place: 'Montreal' },
  { id: 'sa-east-1', place: 'São Paulo' },
  { id: 'eu-west-2', place: 'London' },
  { id: 'eu-west-3', place: 'Paris' },
  { id: 'eu-north-1', place: 'Stockholm' },
  { id: 'eu-south-1', place: 'Milan' },
  { id: 'ap-south-1', place: 'Mumbai' },
  { id: 'ap-northeast-1', place: 'Tokyo' },
  { id: 'ap-northeast-2', place: 'Seoul' },
  { id: 'ap-northeast-3', place: 'Osaka' },
  { id: 'ap-east-1', place: 'Hong Kong' },
  { id: 'me-south-1', place: 'Bahrain' },
  { id: 'af-south-1', place: 'Cape Town' }
];

/** "Ireland (eu-west-1)"; a region the list does not know by its code alone. */
export const regionLabel = (id: string): string => {
  const place = REGIONS.find((region) => region.id === id)?.place;
  return place === undefined ? id : `${place} (${id})`;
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
  const ids = REGIONS.map((region) => region.id);
  const options = (ids.includes(value) ? ids : [...ids, value]).map((id) => ({ value: id, label: regionLabel(id) }));

  return (
    <Select
      disabled={isDisabled}
      hideLabel={hideLabel}
      {...(width === undefined ? {} : { width })}
      label="Region"
      // The list is short enough to show whole. Without room for all of it below (the picker sits low on Review, above
      // the bar), it opens upwards instead of being cut by the window's edge.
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
