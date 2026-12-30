import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, errorMessage } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { Button, Field, Input } from '../../components/ui/primitives.tsx';

/** Runs a change: says that it is saved, or gives back what is wrong with it, to show where it was typed. */
export function useSave(...queries: string[]) {
  const qc = useQueryClient();
  return async (change: () => Promise<unknown>, done: string): Promise<string | undefined> => {
    try {
      await change();
      for (const q of queries) void qc.invalidateQueries({ queryKey: [q] });
      toast.success(done);
    } catch (e) { return (e instanceof ApiError && e.fields && Object.values(e.fields)[0]) || errorMessage(e); }
  };
}

/**
 * A setting in a list that is saved when you leave it or press Enter. What can't be saved stays as typed, with the
 * reason under it; Escape brings the saved value back.
 */
export function SaveOnLeave({ label, value, wrong, onSave, before, after, className, inputClassName, ...input }: {
  label: string; value: string; wrong: (v: string) => string | undefined; onSave: (v: string) => Promise<string | undefined>;
  before?: ReactNode; after?: ReactNode; className?: string; inputClassName?: string; inputMode?: 'numeric'; maxLength?: number;
}) {
  const id = useId();
  const [saved, setSaved] = useState(value);
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | undefined>();
  useEffect(() => { setSaved(value); setText(value); setError(undefined); }, [value]);
  const save = async () => {
    const v = text.trim();
    if (v === saved) { setText(saved); setError(undefined); return; }
    const problem = wrong(v) ?? await onSave(v);
    if (!problem) setSaved(v);
    setError(problem);
  };
  return (
    <div className={className}>
      <label className="flex items-center gap-1 text-xs text-muted">
        {before}
        <Input {...input} aria-label={label} invalid={!!error} aria-describedby={error ? id : undefined} value={text} className={cn('h-8 text-[var(--text)]', inputClassName)}
          onChange={(e) => { setText(e.target.value); setError(undefined); }} onBlur={() => void save()}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } else if (e.key === 'Escape') { setText(saved); setError(undefined); } }} />
        {after}
      </label>
      {error && <p id={id} className="mt-1 text-xs text-rose-600 first-letter:uppercase" role="alert">{error}</p>}
    </div>
  );
}

/** One line to add something to a list: its name and a button. */
export function AddOne({ label, button, onAdd, maxLength = 100, className, small }: {
  label: string; button: string; onAdd: (name: string) => Promise<string | undefined>; maxLength?: number; className?: string; small?: boolean;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const problem = name.trim() ? await onAdd(name.trim()) : 'Enter a name first';
    setBusy(false); setError(problem);
    if (problem) document.getElementById(id)?.focus(); else setName('');
  };
  return (
    <form className={cn('flex items-start gap-2', className)} onSubmit={(e) => void add(e)} noValidate>
      <Field label={label} hideLabel htmlFor={id} error={error} className="min-w-0 flex-1">
        <Input id={id} placeholder={label} maxLength={maxLength} value={name} onChange={(e) => { setName(e.target.value); setError(undefined); }} className={small ? 'h-8' : undefined} />
      </Field>
      <Button type="submit" size={small ? 'sm' : undefined} className="shrink-0" icon={<Plus className={small ? 'size-3.5' : 'size-4'} />} loading={busy}>{button}</Button>
    </form>
  );
}
