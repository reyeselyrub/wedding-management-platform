import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cx } from '@/utils/cx';
import styles from './Field.module.css';

interface FieldShellProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  children: (ids: { inputId: string; describedBy?: string; invalid: boolean }) => ReactNode;
  className?: string;
  counter?: { value: number; max: number };
}

/** Label + hint + error + counter wiring shared by every form control. */
export function FieldShell({ label, hint, error, optional, children, className, counter }: FieldShellProps) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const counterId = `${inputId}-count`;
  const describedBy = [hint && hintId, counter && counterId, error && errorId].filter(Boolean).join(' ') || undefined;
  const over = counter && counter.value > counter.max;
  return (
    <div className={cx(styles.field, className)} data-invalid={!!error || undefined}>
      <label htmlFor={inputId} className={styles.label}>
        {label}
        {optional && <span className={styles.optional}> (optional)</span>}
      </label>
      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
      {children({ inputId, describedBy, invalid: !!error })}
      <div className={styles.meta}>
        {error ? (
          <p id={errorId} className={styles.error}>
            <span aria-hidden="true">⚠︎ </span>
            {error}
          </p>
        ) : (
          <span />
        )}
        {counter && (
          <span id={counterId} className={styles.counter} data-over={over || undefined} aria-live={over ? 'polite' : 'off'}>
            {counter.value}/{counter.max}
            <span className="visually-hidden"> characters</span>
          </span>
        )}
      </div>
    </div>
  );
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  showCount?: boolean;
};

export function TextField({ label, hint, error, optional, className, showCount, maxLength, ...rest }: TextFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error} optional={optional} className={className} counter={showCount && maxLength ? { value: String(rest.value ?? '').length, max: maxLength } : undefined}>
      {({ inputId, describedBy, invalid }) => (
        <input id={inputId} className={styles.input} aria-describedby={describedBy} aria-invalid={invalid || undefined} {...rest} />
      )}
    </FieldShell>
  );
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> & {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  /** Soft limit shown as a counter; validation reports when exceeded. */
  limit?: number;
};

export function TextArea({ label, hint, error, optional, className, limit, ...rest }: TextAreaProps) {
  return (
    <FieldShell label={label} hint={hint} error={error} optional={optional} className={className} counter={limit ? { value: String(rest.value ?? '').length, max: limit } : undefined}>
      {({ inputId, describedBy, invalid }) => (
        <textarea id={inputId} className={cx(styles.input, styles.textarea)} aria-describedby={describedBy} aria-invalid={invalid || undefined} {...rest} />
      )}
    </FieldShell>
  );
}

type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> & {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  placeholder?: string;
};

export function SelectField({ label, hint, error, optional, className, options, placeholder, ...rest }: SelectFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error} optional={optional} className={className}>
      {({ inputId, describedBy, invalid }) => (
        <div className={styles.selectWrap}>
          <select id={inputId} className={cx(styles.input, styles.select)} aria-describedby={describedBy} aria-invalid={invalid || undefined} {...rest}>
            {placeholder && <option value="">{placeholder}</option>}
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </FieldShell>
  );
}

interface ChoiceOption<T extends string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
}

/** Large, touch-friendly radio cards inside a fieldset/legend. */
export function ChoiceGroup<T extends string>({
  legend,
  name,
  value,
  onChange,
  options,
  error,
  hint,
  columns = 2,
  className,
}: {
  legend: ReactNode;
  name: string;
  value: T | null;
  onChange: (v: T) => void;
  options: ChoiceOption<T>[];
  error?: string;
  hint?: ReactNode;
  columns?: 1 | 2 | 3;
  className?: string;
}) {
  const id = useId();
  return (
    <fieldset className={cx(styles.fieldset, className)} aria-describedby={[hint && `${id}-h`, error && `${id}-e`].filter(Boolean).join(' ') || undefined} data-invalid={!!error || undefined}>
      <legend className={styles.label}>{legend}</legend>
      {hint && (
        <p id={`${id}-h`} className={styles.hint}>
          {hint}
        </p>
      )}
      <div className={styles.choices} data-columns={columns}>
        {options.map((o) => (
          <label key={o.value} className={styles.choice} data-checked={value === o.value || undefined}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className={styles.radio} />
            <span className={styles.choiceText}>
              <span className={styles.choiceLabel}>{o.label}</span>
              {o.description && <span className={styles.choiceDesc}>{o.description}</span>}
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p id={`${id}-e`} className={styles.error}>
          <span aria-hidden="true">⚠︎ </span>
          {error}
        </p>
      )}
    </fieldset>
  );
}

export function Checkbox({ label, description, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode; description?: ReactNode }) {
  return (
    <label className={cx(styles.checkbox, className)}>
      <input type="checkbox" className={styles.checkInput} {...rest} />
      <span>
        <span className={styles.checkLabel}>{label}</span>
        {description && <span className={styles.choiceDesc}>{description}</span>}
      </span>
    </label>
  );
}
