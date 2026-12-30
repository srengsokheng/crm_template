type Grants = Record<string, Record<string, string>>;
const WHOSE: Record<string, string> = { own: 'only their own', team: 'their team’s', all: 'all' };
const RECORDS = [['deal', 'deals'], ['lead', 'leads'], ['contact', 'contacts'], ['company', 'companies'], ['conversation', 'chats']] as const;
const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** What somebody with this role gets to see, in one line: "Sees all contacts and companies, and only their own deals and leads." */
export function roleInWords(role: { isAdmin: boolean; grants?: Grants }): string {
  if (role.isAdmin) return 'Sees and changes everything, including settings.';
  const seen = ['all', 'team', 'own'].flatMap((scope) => {
    const names = RECORDS.filter(([e]) => role.grants?.[e]?.view === scope).map(([, name]) => name as string);
    return names.length ? [`${WHOSE[scope]} ${list(names)}`] : [];
  });
  if (!seen.length) return 'Sees no leads, deals, contacts, companies or chats yet.';
  const edits = RECORDS.some(([e]) => (role.grants?.[e]?.edit ?? 'none') !== 'none');
  return `Sees ${seen.length < 2 ? seen[0] : `${seen.slice(0, -1).join(', ')}, and ${seen.at(-1)}`}.${edits ? '' : ' Can’t change anything.'}`;
}
