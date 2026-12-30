/** What the texts of an automation rule can contain: filled in from the record when the rule runs. */
export const RULE_BLANKS = ['title', 'amount', 'owner'] as const;
export const RULE_BLANKS_HINT = 'You can use {{title}}, {{amount}} and {{owner}}';

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** A blank nobody fills in would reach people as "{{titel}}". */
function unknownBlank(v: unknown): string | undefined {
  const found = [...text(v).matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].find(([, name]) => !(RULE_BLANKS as readonly string[]).includes(name));
  return found && `There is no ${found[0]}. Use {{title}}, {{amount}} or {{owner}}`;
}

interface RuleToCheck { entityType?: string; stageId?: number | null; action?: string; config?: Record<string, unknown>; conditions?: { op: string; value?: unknown }[] }

/** What is missing or wrong in a rule beyond the shape of its fields, per field. Checked in the form and by the server. */
export function ruleErrors(r: RuleToCheck): Record<string, string> {
  const c = r.config ?? {}, out: Record<string, string | undefined> = {};
  if (r.conditions?.some((x) => !['empty', 'not_empty'].includes(x.op) && (x.value === undefined || x.value === null || x.value === ''))) {
    out.conditions = 'Enter the value the condition compares with';
  }
  const need = (key: string, message: string) => { if (!text(c[key])) out[`config.${key}`] = message; };
  switch (r.action) {
    case 'create_activity': {
      out['config.subject'] = unknownBlank(c.subject);
      need('subject', 'Enter a subject for the activity');
      const days = c.dueInDays;
      if (days !== undefined && (days === '' || !Number.isInteger(Number(days)) || Number(days) < 0 || Number(days) > 365)) out['config.dueInDays'] = 'Use a whole number from 0 to 365';
      break;
    }
    case 'notify':
      out['config.title'] = unknownBlank(c.title);
      out['config.message'] = unknownBlank(c.message);
      if (!text(c.title)) need('message', 'Enter a title or a message');
      break;
    case 'add_note':
      out['config.text'] = unknownBlank(c.text);
      need('text', 'Enter the note text');
      break;
    case 'update_field': need('field', 'Choose a field'); break;
    case 'assign_owner':
      if (c.mode === 'round_robin' ? !c.teamId : !c.userId) out[c.mode === 'round_robin' ? 'config.teamId' : 'config.userId'] = `Choose a ${c.mode === 'round_robin' ? 'team' : 'person'}`;
      break;
    case 'webhook':
      if (!URL.canParse(text(c.url))) out['config.url'] = 'Enter a full URL, like https://hooks.example.com/crm';
      break;
    case 'move_stage':
      if (!c.stageId) out['config.stageId'] = 'Choose the stage to move to';
      else if (Number(c.stageId) === r.stageId) out['config.stageId'] = 'Choose another stage than the one that starts the rule';
      break;
  }
  return Object.fromEntries(Object.entries(out).filter((e): e is [string, string] => !!e[1]));
}

/** An entry of the webhook allow-list: hooks.example.com, or *.example.com for everything under it. */
export const isHostPattern = (entry: string) => /^(\*\.)?([a-z0-9-]+(\.[a-z0-9-]+)+)$/.test(entry);
export const wrongHost = (entry: string) => `Not a host name: ${entry.trim().slice(0, 60)}. Use one like hooks.example.com or *.example.com`;
