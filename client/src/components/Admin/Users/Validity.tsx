import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lorehelm/client';
import {
  TENANT_USER_TWO_MINUTE_VALIDITY_HOURS,
  TENANT_USER_VALIDITY_HOURS,
} from '@lorehelm/data-provider';
import type { TTenantUserValidityHours } from '@lorehelm/data-provider';
import useAccountLocalize from '~/hooks/useAccountLocalize';

export default function Validity({
  id,
  value,
  onChange,
}: {
  id: string;
  value?: TTenantUserValidityHours;
  onChange: (hours: TTenantUserValidityHours) => void;
}) {
  const localize = useAccountLocalize();
  const labelFor = (hours: TTenantUserValidityHours) => {
    if (hours === null) return localize('com_ui_account_unlimited');
    if (hours === TENANT_USER_TWO_MINUTE_VALIDITY_HOURS) {
      return localize('com_ui_account_validity_minutes', { minutes: 2 });
    }
    return localize('com_ui_account_validity_hours', { hours });
  };

  return (
    <Select
      value={value === undefined ? '' : String(value)}
      onValueChange={(selected) => {
        const hours = TENANT_USER_VALIDITY_HOURS.find((choice) => String(choice) === selected);
        if (hours !== undefined) onChange(hours);
      }}
    >
      <SelectTrigger id={id} className="w-full border-border-medium bg-surface-secondary">
        <SelectValue placeholder={localize('com_ui_account_validity_choose')} />
      </SelectTrigger>
      <SelectContent>
        {TENANT_USER_VALIDITY_HOURS.map((hours) => (
          <SelectItem key={String(hours)} value={String(hours)}>
            {labelFor(hours)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
