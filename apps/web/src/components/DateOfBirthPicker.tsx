'use client';

// Birthday picker: three scroll-to-pick dropdowns (Month / Day / Year) instead of a calendar — far
// faster for a date decades in the past, and the constrained options can't produce bad data. Emits
// an ISO `YYYY-MM-DD` string (or '' when incomplete). Day count tracks the selected month/year.

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SELECT =
  'w-full appearance-none rounded-xl border border-input bg-background pl-3 pr-7 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-ring';

function daysInMonth(month: number, year: number): number {
  // month is 1-based; day 0 of next month = last day of this month. Default leap year so Feb→29.
  return new Date(year || 2000, month, 0).getDate();
}

// Shared chevron so the native dropdown arrow is replaced by a designed one (matches the gender
// select and the studio Selects).
function SelectField({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={SELECT} {...props}>
        {children}
      </select>
      <svg
        className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden
      >
        <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function DateOfBirthPicker({
  value,
  onChange,
}: {
  value: string; // 'YYYY-MM-DD' or ''
  onChange: (iso: string) => void;
}) {
  const [yStr = '', mStr = '', dStr = ''] = value ? value.split('-') : [];
  const year = Number(yStr) || 0;
  const month = Number(mStr) || 0;
  const day = Number(dStr) || 0;

  const thisYear = new Date().getFullYear();
  const years: number[] = [];
  for (let y = thisYear; y >= 1920; y--) years.push(y);

  function emit(y: number, m: number, d: number) {
    if (!y || !m) {
      onChange('');
      return;
    }
    const clampedDay = Math.min(d || 1, daysInMonth(m, y));
    onChange(`${y}-${String(m).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`);
  }

  const dayCount = month ? daysInMonth(month, year) : 31;

  return (
    <div className="grid grid-cols-[1.4fr_1fr_1.1fr] gap-2">
      <SelectField
        aria-label="Birth month"
        value={month || ''}
        onChange={(e) => emit(year, Number(e.target.value), day)}
      >
        <option value="">Month</option>
        {MONTHS.map((name, i) => (
          <option key={name} value={i + 1}>
            {name}
          </option>
        ))}
      </SelectField>

      <SelectField
        aria-label="Birth day"
        value={day || ''}
        onChange={(e) => emit(year, month, Number(e.target.value))}
      >
        <option value="">Day</option>
        {Array.from({ length: dayCount }, (_, i) => i + 1).map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </SelectField>

      <SelectField
        aria-label="Birth year"
        value={year || ''}
        onChange={(e) => emit(Number(e.target.value), month, day)}
      >
        <option value="">Year</option>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </SelectField>
    </div>
  );
}
