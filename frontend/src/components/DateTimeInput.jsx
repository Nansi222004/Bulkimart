import React from 'react';
import DateInput from './DateInput';
import TimeInput12h from './TimeInput12h';
import { isoToLocalDateTimeParts, localDateTimePartsToValue } from '../utils/dateFormat';

/**
 * Combined DD-MM-YYYY calendar date picker + 12-hour AM/PM time picker.
 * Drop-in replacement for `<input type="datetime-local">`: exchanges "YYYY-MM-DDTHH:mm"
 * with `onChange({ target: { value, name } })` so state and API payloads stay strictly ISO.
 */
export default function DateTimeInput({
  value = '',
  onChange,
  min,
  max,
  disabled = false,
  required = false,
  className,
  style,
  id,
  name,
  defaultTime = '09:00',
  'aria-label': ariaLabel = 'Date and time',
}) {
  const { date, time } = isoToLocalDateTimeParts(value);
  const minDate = min ? String(min).slice(0, 10) : undefined;
  const maxDate = max ? String(max).slice(0, 10) : undefined;

  const emit = (nextDate, nextTime) => {
    const combined = nextDate ? localDateTimePartsToValue(nextDate, nextTime, { defaultTime }) : '';
    onChange?.({ target: { value: combined, name } });
  };

  return (
    <span
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        width: '100%',
        ...style,
      }}
    >
      <span style={{ flex: '1 1 150px', minWidth: 140 }}>
        <DateInput
          id={id}
          name={name}
          value={date}
          min={minDate}
          max={maxDate}
          disabled={disabled}
          required={required}
          className={className}
          aria-label={ariaLabel}
          onChange={(e) => emit(e.target.value, time || defaultTime)}
        />
      </span>
      <TimeInput12h
        value={date ? (time || defaultTime) : ''}
        disabled={disabled || !date}
        required={required && Boolean(date)}
        aria-label={`${ariaLabel} time`}
        onChange={(nextTime) => {
          if (date) emit(date, nextTime || defaultTime);
        }}
      />
    </span>
  );
}
