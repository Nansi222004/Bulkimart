import React from 'react';
import { parseTime12h, toTime12hParts } from '../utils/dateFormat';

const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

const selectStyle = {
  padding: '6px 8px',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  background: '#fff',
  color: '#0f172a',
  fontSize: 13,
  minHeight: 34,
};

/**
 * Simple 12-hour time picker with AM/PM.
 * Exchanges 24-hour "HH:mm" strings with React state so API payloads remain standard ISO.
 */
export default function TimeInput12h({
  value = '',
  onChange,
  disabled = false,
  required = false,
  className,
  style,
  'aria-label': ariaLabel = 'Time',
  defaultPeriod = 'AM',
}) {
  const parts = toTime12hParts(value);
  const hour = parts.hour;
  const minute = value ? parts.minute : '00';
  const period = value ? parts.period : defaultPeriod;

  const emit = (nextHour, nextMinute, nextPeriod) => {
    if (!nextHour) {
      onChange?.('');
      return;
    }
    const hhmm = parseTime12h({ hour: nextHour, minute: nextMinute || '00', period: nextPeriod || 'AM' });
    if (hhmm) onChange?.(hhmm);
  };

  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        flexWrap: 'nowrap',
        ...style,
      }}
      role="group"
      aria-label={ariaLabel}
    >
      <select
        aria-label={`${ariaLabel} hour`}
        value={hour}
        disabled={disabled}
        required={required}
        onChange={(e) => emit(e.target.value, minute, period)}
        style={{ ...selectStyle, width: 58 }}
      >
        <option value="">HH</option>
        {HOURS.map((h) => (
          <option key={h} value={h}>{h}</option>
        ))}
      </select>
      <span aria-hidden="true" style={{ fontWeight: 700, color: '#64748b' }}>:</span>
      <select
        aria-label={`${ariaLabel} minute`}
        value={minute}
        disabled={disabled || !hour}
        onChange={(e) => emit(hour || '12', e.target.value, period)}
        style={{ ...selectStyle, width: 58 }}
      >
        {MINUTES.map((m) => (
          <option key={m} value={m}>{m}</option>
        ))}
      </select>
      <select
        aria-label={`${ariaLabel} AM/PM`}
        value={period}
        disabled={disabled || !hour}
        onChange={(e) => emit(hour || '12', minute, e.target.value)}
        style={{ ...selectStyle, width: 62, fontWeight: 600 }}
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </span>
  );
}
