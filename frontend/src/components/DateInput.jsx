import React, { useEffect, useRef, useState } from 'react';

export const formatIsoToDmy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

export const parseDmyToIso = (dmy) => {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(dmy ?? '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};

const formatTypingDmy = (raw, prev) => {
  const cleaned = String(raw || '').replace(/[^\d-]/g, '');
  if (cleaned.length <= String(prev || '').length) return cleaned.slice(0, 10);
  const digits = cleaned.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
};

/**
 * Date input that always displays and accepts DD-MM-YYYY while exchanging ISO YYYY-MM-DD
 * with React state and keeping a native `<input type="date">` calendar picker attached.
 */
export default function DateInput({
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
  placeholder = 'DD-MM-YYYY',
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
}) {
  const isoValue = /^(\d{4})-(\d{2})-(\d{2})/.test(String(value || '')) ? String(value).slice(0, 10) : '';
  const [text, setText] = useState(() => formatIsoToDmy(isoValue));
  const textRef = useRef(null);

  useEffect(() => {
    setText(formatIsoToDmy(isoValue));
  }, [isoValue]);

  const handleTextChange = (e) => {
    const next = formatTypingDmy(e.target.value, text);
    setText(next);
    e.target.setCustomValidity?.('');
    if (!next) {
      onChange?.({ target: { value: '', name } });
      return;
    }
    const iso = parseDmyToIso(next);
    if (iso) onChange?.({ target: { value: iso, name } });
  };

  const handleBlur = (e) => {
    if (text && !parseDmyToIso(text)) {
      e.target.setCustomValidity?.('Enter date in DD-MM-YYYY format');
    } else {
      e.target.setCustomValidity?.('');
    }
  };

  const handlePickerChange = (e) => {
    textRef.current?.setCustomValidity?.('');
    onChange?.(e);
  };

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: '100%' }}>
      <input
        ref={textRef}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        maxLength={10}
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        required={required}
        className={className}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        onChange={handleTextChange}
        onBlur={handleBlur}
        style={{ ...style, paddingRight: 34 }}
      />
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          right: 10,
          display: 'inline-flex',
          alignItems: 'center',
          pointerEvents: 'none',
          color: '#64748b',
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </span>
      <input
        type="date"
        lang="en-IN"
        tabIndex={-1}
        aria-label={ariaLabel ? `${ariaLabel} calendar` : 'Choose date'}
        value={isoValue}
        min={min}
        max={max}
        disabled={disabled}
        onChange={handlePickerChange}
        onClick={(e) => {
          try { e.currentTarget.showPicker?.(); } catch { /* ignore unsupported showPicker */ }
        }}
        style={{
          position: 'absolute',
          right: 0,
          top: 0,
          width: 32,
          height: '100%',
          opacity: 0,
          cursor: disabled ? 'not-allowed' : 'pointer',
          border: 0,
          padding: 0,
          margin: 0,
        }}
      />
    </span>
  );
}

