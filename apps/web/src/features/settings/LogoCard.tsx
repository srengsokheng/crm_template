import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { toLogo } from '../../lib/logoFile.ts';
import { Button, Card, ErrorState, Skeleton } from '../../components/ui/primitives.tsx';
import { ConfirmDialog } from '../../components/ui/overlays.tsx';

interface Answer { logo: { url: string; width: number; height: number; name: string } | null }

/** The shop's logo on everything customers get about money. Saved at once: it isn't part of the form below it. */
export function LogoCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['logo'], queryFn: () => api.get<Answer>('/settings/logo') });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const logo = q.data?.logo;

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const answer = await api.put<Answer>(`/settings/logo?fileName=${encodeURIComponent(file.name)}`, await toLogo(file));
      qc.setQueryData(['logo'], answer);
      toast.success('Logo saved');
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); if (input.current) input.current.value = ''; /* the same file can be chosen again */ }
  };
  const remove = async () => {
    try { await api.del('/settings/logo'); qc.setQueryData<Answer>(['logo'], { logo: null }); setError(''); setAsking(false); toast.success('Logo removed'); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <Card title="Your logo" className="mb-4">
      {q.isLoading ? <Skeleton className="h-24" /> : !q.data ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="flex flex-wrap items-center gap-4">
          {/* White like the paper it is printed on, in dark mode too. */}
          <div className="flex h-24 w-56 max-w-full shrink-0 items-center justify-center rounded-md border border-base bg-white p-3">
            {logo ? <img src={logo.url} alt="Your logo" width={logo.width} height={logo.height} className="h-auto max-h-full w-auto max-w-full object-contain" />
              : <span className="text-xs text-slate-500">No logo yet</span>}
          </div>
          <div className="min-w-0 flex-1 basis-64 space-y-2">
            <p className="text-sm text-muted">At the top of quotes, invoices, receipts and statements, on your customer’s page and in the emails. Documents you’ve already sent show it too when they are opened again.</p>
            <div className="flex flex-wrap gap-2">
              <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" className="sr-only" tabIndex={-1} aria-label="Logo file" onChange={(e) => void choose(e.target.files?.[0])} />
              <Button icon={<ImagePlus className="size-4" />} loading={busy} aria-describedby="logo-help" onClick={() => input.current?.click()}>{logo ? 'Change logo' : 'Add logo'}</Button>
              {logo && <Button variant="ghost" icon={<Trash2 className="size-4" />} disabled={busy} onClick={() => setAsking(true)}>Remove</Button>}
            </div>
            {error ? <p id="logo-help" className="text-xs text-rose-600 dark:text-rose-400" role="alert">{error}</p>
              : <p id="logo-help" className="text-xs text-muted">PNG, JPG, WebP or SVG. Empty edges are cut off, and it is made the right size.</p>}
          </div>
        </div>
      )}
      <ConfirmDialog open={asking} onOpenChange={setAsking} danger confirmLabel="Remove" title="Remove your logo?"
        description="Quotes and invoices show only your company’s name again, also those you’ve already sent." onConfirm={remove} />
    </Card>
  );
}
