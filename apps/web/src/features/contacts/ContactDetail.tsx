import { useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Combine, MoreHorizontal, Plus, Trash2, Building2 } from 'lucide-react';
import { ContactForm } from './ContactForm.tsx';
import { contactUpdateSchema } from '@crm/shared';
import { api } from '../../lib/api.ts';
import { date, personName } from '../../lib/format.ts';
import { useCan, useDictLabel, useUserName, useFieldLock } from '../../lib/hooks.ts';
import type { Method } from '../../lib/types.ts';
import { Button, Card, IconButton, Input, Select, Textarea } from '../../components/ui/primitives.tsx';
import { Menu } from '../../components/ui/overlays.tsx';
import { MultiEntityPicker, type PickerItem } from '../../components/ui/EntityPicker.tsx';
import { useCreate } from '../../app/create.tsx';
import { AddressEditor, addressPayload, DictSelect, formatAddress, LANGUAGE_DEFAULT, languageLabel, LanguageSelect, MethodsEditor, methodsPayload, UserSelect, type Address, check } from '../records/form.tsx';
import { CustomFieldsRows, EditButton, EditRow, RecordError, RecordShell, RecordSkeleton, useDeleteWithUndo } from '../records/record.tsx';
import { MethodsView } from '../records/MethodsView.tsx';
import { ReachButtons } from '../records/ReachButtons.tsx';
import { RelatedDeals, type RelatedDeal } from '../records/RelatedDeals.tsx';
import { CustomerBalance } from '../documents/CustomerBalance.tsx';
import { Timeline } from '../records/Timeline.tsx';
import { Attachments } from '../records/Attachments.tsx';
import { LinkedConversations } from '../inbox/LinkedConversations.tsx';
import { ContactBroadcasts } from '../broadcasts/ContactBroadcasts.tsx';
import { MergeDialog } from '../records/MergeDialog.tsx';
import { MergeUndoBanner } from '../records/MergeUndoBanner.tsx';

interface Contact {
  id: number; version: number; firstName: string | null; lastName: string | null; jobTitle: string | null; birthday: string | null; typeId: number | null;
  sourceId: number | null; ownerId: number; visibility: string; language: string | null; description: string | null; address: Address | null; custom: Record<string, unknown>; createdAt: string;
  methods: Method[]; companies: { id: number; name: string }[]; deals: RelatedDeal[]; dealsTotal: number; primaryCompanyId: number | null;
}

export function ContactDetail() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const locked = useFieldLock();
  const create = useCreate();
  const label = useDictLabel();
  const userName = useUserName();
  const q = useQuery({ queryKey: ['contact', id], queryFn: () => api.get<Contact>(`/contacts/${id}`) });
  const del = useDeleteWithUndo('contacts', 'Contact', () => nav('/contacts'));
  const [merging, setMerging] = useState(false);
  const [editing, setEditing] = useState(false);
  if (q.isLoading) return <RecordSkeleton />;
  if (q.error || !q.data) return <RecordError error={q.error} back="/contacts" />;
  const c = q.data;
  const edit = can('contact', 'edit', c.ownerId, c.visibility);
  const patch = async (body: Record<string, unknown>) => {
    await api.patch(`/contacts/${id}`, body);
    await qc.invalidateQueries({ queryKey: ['contact', id] });
    qc.invalidateQueries({ queryKey: ['timeline', 'contact', id] });
    qc.invalidateQueries({ queryKey: ['contacts'] });
    qc.invalidateQueries({ queryKey: ['contact-marketing', id] });
  };
  const name = personName(c.firstName, c.lastName);
  return (
    <RecordShell back={{ to: '/contacts', label: 'Contacts' }} title={name}
      subtitle={<>{c.jobTitle && <span>{c.jobTitle}</span>}{c.companies[0] && <Link to={`/companies/${c.companies[0].id}`} className="inline-flex items-center gap-1 hover:underline"><Building2 className="size-3.5" />{c.companies[0].name}</Link>}<span>Owner: {userName(c.ownerId)}</span></>}
      actions={<>
        {edit && <EditButton onClick={() => setEditing(true)} />}
        {can('deal', 'create') && <Button icon={<Plus className="size-4" />} onClick={() => create.open('deal', { contacts: [{ id, label: name }], company: c.companies[0] ? { id: c.companies[0].id, label: c.companies[0].name } : undefined })}>New deal</Button>}
        <Menu trigger={<IconButton label="More actions"><MoreHorizontal className="size-4" /></IconButton>}
          items={[
            { label: 'Merge with…', icon: <Combine className="size-4" />, hidden: !edit, onSelect: () => setMerging(true) },
            { label: 'Delete contact', icon: <Trash2 className="size-4" />, danger: true, hidden: !can('contact', 'delete', c.ownerId, c.visibility), onSelect: () => del(id) },
          ]} />
        <MergeDialog entity="contact" open={merging} onOpenChange={setMerging}
          current={{ id, name, emails: c.methods.filter((m) => m.kind === 'email').map((m) => m.value), phones: c.methods.filter((m) => m.kind === 'phone').map((m) => m.value) }} />
      </>}
      reach={<ReachButtons methods={c.methods} linked={{ contactId: id }} />}
      left={<>
        <MergeUndoBanner entity="contact" id={id} canEdit={edit} />
        <Card title="Details">
          <div className="divide-y divide-[var(--border)]">
            <EditRow name="firstName" rules={(v) => check(contactUpdateSchema, { firstName: v })} label="First name" value={c.firstName ?? ''} canEdit={edit} locked={locked('contact', 'firstName')} display={c.firstName ?? <span className="text-muted">—</span>} renderEditor={(v, s) => <Input autoFocus value={v} onChange={(e) => s(e.target.value)} />} onSave={(v) => patch({ firstName: v || null, version: c.version })} />
            <EditRow name="lastName" rules={(v) => check(contactUpdateSchema, { lastName: v })} label="Last name" value={c.lastName ?? ''} canEdit={edit} locked={locked('contact', 'lastName')} display={c.lastName ?? <span className="text-muted">—</span>} renderEditor={(v, s) => <Input autoFocus value={v} onChange={(e) => s(e.target.value)} />} onSave={(v) => patch({ lastName: v || null, version: c.version })} />
            <EditRow name="jobTitle" rules={(v) => check(contactUpdateSchema, { jobTitle: v })} label="Job title" value={c.jobTitle ?? ''} canEdit={edit} locked={locked('contact', 'jobTitle')} display={c.jobTitle ?? <span className="text-muted">—</span>} renderEditor={(v, s) => <Input autoFocus value={v} onChange={(e) => s(e.target.value)} />} onSave={(v) => patch({ jobTitle: v || null })} />
            <EditRow name="methods" rules={(v) => check(contactUpdateSchema, { methods: methodsPayload(v) })} label="Contact details" value={c.methods} canEdit={edit} display={<MethodsView methods={c.methods} />} renderEditor={(v, s, errors) => <MethodsEditor value={v} onChange={s} errors={errors} kinds={['email', 'phone', 'messenger']} />} onSave={(v) => patch({ methods: methodsPayload(v) })} />
            <EditRow<PickerItem[]> label="Companies" value={c.companies.map((x) => ({ id: x.id, label: x.name }))} canEdit={edit} locked={locked('contact', 'primaryCompanyId')}
              display={c.companies.length ? <div className="flex flex-wrap gap-x-2">{c.companies.map((x) => <Link key={x.id} className="text-brand-600 hover:underline" to={`/companies/${x.id}`}>{x.name}</Link>)}</div> : <span className="text-muted">—</span>}
              renderEditor={(v, s) => <MultiEntityPicker entity="companies" value={v} onChange={s} placeholder="Add company" />}
              onSave={(v) => patch({ companyIds: v.map((x) => x.id), primaryCompanyId: v[0]?.id ?? null })} />
            <EditRow label="Type" value={c.typeId} canEdit={edit} locked={locked('contact', 'typeId')} display={label(c.typeId)} renderEditor={(v, s) => <DictSelect kind="contact_type" value={v} onChange={s} />} onSave={(v) => patch({ typeId: v })} />
            <EditRow label="Source" value={c.sourceId} canEdit={edit} locked={locked('contact', 'sourceId')} display={label(c.sourceId)} renderEditor={(v, s) => <DictSelect kind="lead_source" value={v} onChange={s} />} onSave={(v) => patch({ sourceId: v })} />
            <EditRow label="Language" value={c.language} canEdit={edit} locked={locked('contact', 'language')} display={languageLabel(c.language) ?? <span className="text-muted">{LANGUAGE_DEFAULT.contact}</span>} renderEditor={(v, s) => <LanguageSelect entity="contact" value={v} onChange={s} />} onSave={(v) => patch({ language: v })} />
            <EditRow name="birthday" rules={(v) => check(contactUpdateSchema, { birthday: v || null })} label="Birthday" value={c.birthday ?? ''} canEdit={edit} locked={locked('contact', 'birthday')} display={date(c.birthday)} renderEditor={(v, s) => <Input type="date" value={v} onChange={(e) => s(e.target.value)} />} onSave={(v) => patch({ birthday: v || null })} />
            <EditRow label="Owner" value={c.ownerId} canEdit={edit} locked={locked('contact', 'ownerId')} display={userName(c.ownerId)} renderEditor={(v, s) => <UserSelect value={v} onChange={(x) => s(x ?? v)} />} onSave={(v) => patch({ ownerId: v })} />
            <EditRow label="Visibility" value={c.visibility} canEdit={edit} locked={locked('contact', 'visibility')} display={c.visibility === 'private' ? 'Private (owner & admins)' : 'Shared'} renderEditor={(v, s) => <Select value={v} onChange={(e) => s(e.target.value)}><option value="shared">Shared</option><option value="private">Private</option></Select>} onSave={(v) => patch({ visibility: v })} />
            <EditRow label="Address" value={(c.address ?? {}) as Address} canEdit={edit} locked={locked('contact', 'address')} display={formatAddress(c.address) || <span className="text-muted">—</span>} renderEditor={(v, s) => <AddressEditor value={v} onChange={s} />} onSave={(v) => patch({ address: addressPayload(v) })} />
            <EditRow name="description" rules={(v) => check(contactUpdateSchema, { description: v })} label="Notes" value={c.description ?? ''} canEdit={edit} locked={locked('contact', 'description')} display={c.description ? <span className="whitespace-pre-wrap">{c.description}</span> : <span className="text-muted">—</span>} renderEditor={(v, s) => <Textarea autoFocus value={v} onChange={(e) => s(e.target.value)} />} onSave={(v) => patch({ description: v || null })} />
            <CustomFieldsRows entity="contact" custom={c.custom} canEdit={edit} onSave={(p) => patch({ custom: p })} />
          </div>
        </Card>
        <RelatedDeals deals={c.deals} total={c.dealsTotal} filter={{ contactId: id }} onAdd={can('deal', 'create') ? () => create.open('deal', { contacts: [{ id, label: name }], stay: true }) : undefined} />
        <LinkedConversations contactId={id} />
        <ContactBroadcasts contactId={id} />
        {can('deal', 'view') && <CustomerBalance party="contact" id={id} name={name} />}
        <Attachments entityType="contact" entityId={id} canEdit={edit} />
      </>}
      right={<>{editing && <ContactForm open record={c} onClose={() => setEditing(false)} />}<Timeline type="contact" id={id} /></>} />
  );
}
