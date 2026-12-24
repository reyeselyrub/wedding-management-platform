import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { cx } from '@/utils/cx';
import { Icon, type IconName } from './Icon';
import styles from './Button.module.css';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';
type Size = 'sm' | 'md' | 'lg';

interface CommonProps {
  variant?: Variant;
  size?: Size;
  icon?: IconName;
  iconAfter?: IconName;
  /** Guest site uses serif small-caps; dashboard uses the UI sans. */
  look?: 'stationery' | 'app';
  loading?: boolean;
  block?: boolean;
  children?: ReactNode;
}

function Content({ icon, iconAfter, loading, children }: CommonProps) {
  return (
    <>
      {loading ? <span className={styles.spinner} aria-hidden="true" /> : icon && <Icon name={icon} size={18} />}
      {children && <span>{children}</span>}
      {iconAfter && !loading && <Icon name={iconAfter} size={18} />}
    </>
  );
}

const classes = ({ variant = 'primary', size = 'md', look = 'stationery', block }: CommonProps, extra?: string) =>
  cx(styles.button, styles[variant], styles[size], styles[look], block && styles.block, extra);

export const Button = forwardRef<HTMLButtonElement, CommonProps & ButtonHTMLAttributes<HTMLButtonElement>>(function Button(
  { variant, size, icon, iconAfter, look, loading, block, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={classes({ variant, size, look, block }, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      <Content icon={icon} iconAfter={iconAfter} loading={loading}>
        {children}
      </Content>
    </button>
  );
});

export function ButtonLink({ variant, size, icon, iconAfter, look, block, className, children, ...rest }: CommonProps & LinkProps) {
  return (
    <Link className={classes({ variant, size, look, block }, className)} {...rest}>
      <Content icon={icon} iconAfter={iconAfter}>
        {children}
      </Content>
    </Link>
  );
}

const SAFE_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:', 'tel:']);

/** Reject dangerous URI schemes (`javascript:`, `data:`, `vbscript:`) as client defense-in-depth. */
export function sanitizeExternalHref(rawHref: string | undefined): string | undefined {
  if (!rawHref) return undefined;
  const trimmed = rawHref.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) {
    return trimmed.startsWith('//') ? undefined : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

/** External link styled as a button. Always opens safely in a new tab. */
export function ButtonAnchor({ variant, size, icon, iconAfter = 'external', look, block, className, children, href, ...rest }: CommonProps & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const safeHref = sanitizeExternalHref(href);
  return (
    <a className={classes({ variant, size, look, block }, className)} href={safeHref} target="_blank" rel="noopener noreferrer" {...rest}>
      <Content icon={icon} iconAfter={iconAfter}>
        {children}
      </Content>
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
