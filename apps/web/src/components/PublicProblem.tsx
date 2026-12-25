import { ct, type TextKey } from '@crm/shared';
import { publicError } from '../lib/api.ts';
import { EmptyState } from './ui/primitives.tsx';
import { PageTitle } from './ui/PageTitle.tsx';

/**
 * A customer's page that can't be shown. Its language isn't known yet, so the text is in both. `bad` explains a link
 * that doesn't exist (thrown as Error('bad')); a lost connection or a server problem asks to try again instead.
 */
export function PublicProblem({ error, bad, title }: { error: unknown; bad: TextKey; title?: TextKey }) {
  const both = (k: TextKey, sep = ' ') => `${ct('km', k)}${sep}${ct('en', k)}`;
  const said = publicError(error, both('somethingWrong'));
  const reason = said === 'bad' ? both(bad) : said;
  return (
    <div role="alert">
      <PageTitle text={title ? ct('en', title) : 'Error'} company="" />
      <EmptyState main title={title ? both(title, ' · ') : reason} description={title ? reason : undefined} />
    </div>
  );
}
