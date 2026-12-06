/** Kleine, wiederverwendbare UI-Bausteine (große Touch-Ziele). */
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function TextField({ label, hint, ...props }: { label: string; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return <Field label={label} hint={hint}>{(id) => <input id={id} {...props} />}</Field>;
}

export function TextArea({ label, hint, ...props }: { label: string; hint?: ReactNode } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <Field label={label} hint={hint}>{(id) => <textarea id={id} rows={3} {...props} />}</Field>;
}

export function Select({ label, hint, children, ...props }: { label: string; hint?: ReactNode; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return <Field label={label} hint={hint}>{(id) => <select id={id} {...props}>{children}</select>}</Field>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return <div className="alert alert-error" role="alert">{msg}</div>;
}

export function Modal({ title, open, onClose, children, footer }: {
  title: string; open: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} onCancel={onClose}>
      <div className="modal-head">
        <h2>{title}</h2>
        <button type="button" className="btn-icon" onClick={onClose} aria-label="Schließen">✕</button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </dialog>
  );
}

/** Online/Offline-Status des Browsers */
export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'error' | 'info' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** Zahlenfeld mit deutschem Komma. Meldet die Zahl (oder undefined bei leer) bei jeder gültigen Eingabe. */
export function DecimalInput({ value, onValue, ...props }: {
  value: number | null | undefined; onValue: (n: number | undefined) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const fmt = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','));
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value]);
  return (
    <input
      inputMode="decimal"
      {...props}
      value={text}
      onFocus={(e) => { focused.current = true; props.onFocus?.(e); }}
      onBlur={(e) => { focused.current = false; setText(fmt(value)); props.onBlur?.(e); }}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        const v = t.trim().replace(/\./g, t.includes(',') ? '' : '.').replace(',', '.');
        if (v === '') onValue(undefined);
        else if (Number.isFinite(Number(v))) onValue(Number(v));
      }}
    />
  );
}

export function DecimalField({ label, hint, ...props }: { label: string; hint?: ReactNode } & Parameters<typeof DecimalInput>[0]) {
  return <Field label={label} hint={hint}>{(id) => <DecimalInput id={id} {...props} />}</Field>;
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: {
  value: T | undefined; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button type="button" key={String(o.value)} role="radio" aria-checked={o.value === value}
            className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

export function NumSelect({ value, values, onChange, suffix = ' A', ariaLabel }: {
  value: number | undefined; values: number[]; onChange: (v: number) => void; suffix?: string; ariaLabel: string;
}) {
  const list = value !== undefined && !values.includes(value) ? [...values, value].sort((a, b) => a - b) : values;
  return (
    <select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))} aria-label={ariaLabel} className="compact">
      {list.map((v) => <option key={v} value={v}>{v}{suffix}</option>)}
    </select>
  );
}

