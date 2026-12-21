import React, { useEffect, useState } from 'react';

export const ADMIN_AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const ADMIN_AVATAR_ACCEPT = 'image/jpeg,image/png,image/webp';

export const adminInitials = (name) => {
  const parts = String(name || 'Admin').trim().split(/\s+/).filter(Boolean);
  return parts.map((p) => p[0]).slice(0, 2).join('').toUpperCase() || 'A';
};

export const validateAdminAvatarFile = (file) => {
  if (!file) return 'Choose an image file.';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    return 'Profile picture must be a JPEG, PNG or WebP image.';
  }
  if (file.size > ADMIN_AVATAR_MAX_BYTES) {
    return 'Profile picture must be 2 MB or smaller.';
  }
  return null;
};

/**
 * Circular admin / staff avatar with automatic initials fallback if no image is set
 * or if the image fails to load.
 */
export default function AdminAvatar({
  src,
  name,
  size = 36,
  fontSize,
  background = '#0ea5e9',
  color = '#ffffff',
  className,
  style,
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const showImg = Boolean(src) && !failed;
  const computedFontSize = fontSize ?? Math.max(11, Math.round(size * 0.38));

  return (
    <span
      className={className}
      aria-label={name ? `${name} avatar` : 'Admin avatar'}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        overflow: 'hidden',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        background,
        color,
        fontWeight: 800,
        fontSize: computedFontSize,
        lineHeight: 1,
        userSelect: 'none',
        ...style,
      }}
    >
      {showImg ? (
        <img
          src={src}
          alt={name || 'Admin'}
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        adminInitials(name)
      )}
    </span>
  );
}
