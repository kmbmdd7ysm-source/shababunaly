import { profileImageSource } from '../../utils/profileImage';
import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';

export function getInitials(name = ''): string {
  const parts = String(name).trim().split(/\s+/u).filter(Boolean);
  if (!parts.length) return '•';
  const first = Array.from(parts[0] || '')[0] || '';
  const lastPart = parts.length > 1 ? parts[parts.length - 1] || '' : '';
  const last = lastPart ? Array.from(lastPart)[0] || '' : '';
  return `${first}${last}`.toLocaleUpperCase();
}

const AVATAR_DIMENSIONS = { small: 32, medium: 48, large: 72 } as const;
type AvatarSize = keyof typeof AVATAR_DIMENSIONS;

export default function Avatar({
  name,
  src,
  size = 'medium',
  className = '',
}: {
  name?: string;
  src?: string;
  size?: AvatarSize | string;
  className?: string;
}) {
  const { pick } = useLanguage();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const initials = useMemo(() => getInitials(name), [name]);
  const imageUrl = useMemo(() => profileImageSource(src), [src]);
  const dimension = AVATAR_DIMENSIONS[size as AvatarSize] || AVATAR_DIMENSIONS.medium;
  const label = pick({
    en: `${name || 'User'} profile photo`,
    ar: `الصورة الشخصية لـ ${name || 'المستخدم'}`,
  });
  return (
    <span className={`avatar avatar-${size} ${className}`.trim()} role="img" aria-label={label}>
      {imageUrl && !failed ? (
        <img
          src={imageUrl}
          referrerPolicy="no-referrer"
          alt=""
          width={dimension}
          height={dimension}
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden="true">{initials}</span>
      )}
    </span>
  );
}
