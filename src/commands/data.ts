import { type Command, type Ctx, intOpt, jsonOpt, list, readInput, requireArg, spend } from '../context.js';
import { CliError, EXIT } from '../errors.js';
import type { View } from '../output.js';

const enc = encodeURIComponent;

/** Rows from a data pull, whichever key the route uses, or from a task read-back. */
const ROW_KEYS = ['results', 'postings', 'job_changes', 'posts', 'engagers', 'companies', 'signals', 'meetings', 'people', 'groups', 'rows'];
const rowsOf = (d: any): any[] => {
  for (const k of ROW_KEYS) if (Array.isArray(d?.[k])) return d[k];
  return [];
};
const view = (columns?: string[]): View => ({ rows: rowsOf, columns });

/** Values from repeated/comma flags plus a file (or - for stdin), one per line; the first CSV column is used. */
function values(ctx: Ctx, flag: string, fileFlag: string, split = true): string[] | undefined {
  const out = [...(list(ctx.opts[flag], split) ?? [])];
  if (ctx.opts[fileFlag]) {
    for (const line of readInput(ctx.opts[fileFlag]).split(/\r?\n/)) {
      const v = line.split(',')[0].trim().replace(/^"|"$/g, '');
      if (v && !/^(domain|email|linkedin_url|lead_id|url)$/i.test(v)) out.push(v);
    }
  }
  const uniq = [...new Set(out)];
  return uniq.length ? uniq : undefined;
}

const domainsOf = (ctx: Ctx) =>
  values(ctx, 'company-domain', 'domains-file')?.map((d) => d.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').toLowerCase());

const companyCriteria = (ctx: Ctx) => jsonArg(ctx, 'company-criteria');

/**
 * Big pulls answer with a task handle instead of rows. The task read-back is
 * MCP-only, so people pulls point at the CLI's own path: save into a list.
 */
function logTaskHint(ctx: Ctx, data: any, { people = false } = {}): any {
  if (data?.task_id && !rowsOf(data).length) {
    ctx.log(`Started as task ${data.task_id}.${people ? ` Save the people: cleanlist lists add <list> --from-task ${data.task_id}` : ''}`);
  }
  return data;
}

/**
 * Routes that price the request themselves (jobs, job changes, company
 * signals): ask without a quote_id, quote exactly the `details.estimate` the
 * 400 quote_required names, then send the same body with the quote_id. A
 * request with nothing to charge comes back on the first call.
 */
async function routeQuoted(ctx: Ctx, path: string, body: Record<string, unknown>, what: string): Promise<any> {
  let estimate: Record<string, unknown> | undefined;
  try {
    return (await ctx.api.post(path, body)).data;
  } catch (e) {
    estimate = e instanceof CliError && e.apiCode === 'quote_required' ? (e.detail as any)?.error?.details?.estimate : undefined;
    if (!estimate) throw e;
  }
  return spend(ctx, estimate, what, async (quote_id) => (await ctx.api.post(path, { ...body, quote_id })).data);
}

/** Social and technology pulls: the quote signs the route body itself, as `filters`. */
async function filtersQuoted(ctx: Ctx, tool: string, path: string, body: Record<string, unknown>, what: string): Promise<any> {
  return spend(ctx, { tool, filters: body }, what, async (quote_id) => (await ctx.api.post(path, { ...body, quote_id })).data);
}

/** A JSON-object flag: inline JSON, or a file / stdin holding it. */
function jsonArg(ctx: Ctx, flag: string): Record<string, unknown> | undefined {
  const v = ctx.opts[flag];
  if (v === undefined) return undefined;
  return jsonOpt(String(v).trim().startsWith('{') ? v : readInput(v), flag);
}

const limitOpt = (dflt: number, max: number) => ({ limit: { type: 'string' as const, desc: `How many (default ${dflt}, up to ${max}).` } });

function limitOf(ctx: Ctx, dflt: number, max: number): number {
  const n = intOpt(ctx.opts.limit, 'limit') ?? dflt;
  if (n < 1 || n > max) throw new CliError(EXIT.USAGE, `--limit must be 1 to ${max}.`);
  return n;
}

const criteriaOpts = {
  'company-domain': { type: 'string' as const, multiple: true, desc: 'Company domain, e.g. acme.com (repeatable or comma separated).' },
  'domains-file': { type: 'string' as const, desc: 'File (or -) with one company domain per line; the first CSV column is used.' },
  'company-criteria': { type: 'string' as const, desc: 'The employer as JSON, or a JSON file (or -): {"industries":[...],"company_sizes":[...]}; no other keys.' },
};

const SIGNAL_TYPES = ['job_posting', 'news', 'funding', 'headcount'];

/**
 * --persona "Label=Title,Title" (one person), or a JSON object
 * {label, titles, exclude_titles?, count?}. Up to 3.
 */
function personas(ctx: Ctx): Record<string, unknown>[] | undefined {
  const raw = list(ctx.opts.persona, false);
  if (!raw) return undefined;
  if (raw.length > 3) throw new CliError(EXIT.USAGE, 'Pass at most 3 --persona groups.');
  return raw.map((p) => {
    if (p.startsWith('{')) return jsonOpt(p, 'persona')!;
    const at = p.indexOf('=');
    const label = at > 0 ? p.slice(0, at).trim() : '';
    const titles = at > 0 ? list(p.slice(at + 1)) : undefined;
    if (!label || !titles) throw new CliError(EXIT.USAGE, `--persona takes "Label=Title,Title", not "${p}".`, 'e.g. --persona "Sales leadership=VP Sales,CRO"');
    return { label, titles };
  });
}

const MEETING_COLUMNS = ['meeting_id', 'title', 'started_at', 'tool', 'duration_minutes', 'host_email'];

export const dataCommands: Command[] = [
  {
    name: 'jobs search',
    summary: 'Find open job postings by title, keyword, company and location. Paid: shows a quote first.',
    paid: true,
    options: {
      title: { type: 'string', multiple: true, desc: 'Job title in the posting (repeatable).' },
      keyword: { type: 'string', multiple: true, desc: 'Keyword in the posting (repeatable).' },
      location: { type: 'string', multiple: true, desc: 'Posting location (repeatable).' },
      'posted-within-days': { type: 'string', desc: 'Only postings from the last N days.' },
      ...criteriaOpts,
      ...limitOpt(25, 10000),
    },
    view: view(['title', 'company_name', 'company_domain', 'city', 'country', 'posted_at', 'url']),
    examples: [
      'cleanlist jobs search --title "Head of RevOps" --posted-within-days 30 --limit 50 --yes',
      'cut -d, -f1 accounts.csv | cleanlist jobs search --domains-file - --keyword salesforce --format csv',
    ],
    async run(ctx) {
      const body = {
        titles: list(ctx.opts.title, false),
        keywords: list(ctx.opts.keyword, false),
        company_domains: domainsOf(ctx),
        company_criteria: companyCriteria(ctx),
        locations: list(ctx.opts.location, false),
        posted_within_days: intOpt(ctx.opts['posted-within-days'], 'posted-within-days'),
        limit: limitOf(ctx, 25, 10000),
      };
      if (!body.titles && !body.keywords && !body.company_domains && !body.company_criteria) {
        throw new CliError(EXIT.USAGE, 'Add --title, --keyword, --company-domain or --company-criteria.', 'See `cleanlist jobs search --help`.');
      }
      return logTaskHint(ctx, await routeQuoted(ctx, '/api/v2/jobs/search', body, 'Job postings search'));
    },
  },
  {
    name: 'job-changes list',
    summary: 'People in your lists who changed jobs. Free.',
    examples: ['cleanlist job-changes list --since 2026-11-01'],
    options: {
      since: { type: 'string', desc: 'Only changes detected after this ISO date, e.g. 2026-11-01.' },
      list: { type: 'string', desc: 'Only people in this list (id).' },
      ...limitOpt(50, 200),
    },
    view: view(['name', 'list_name', 'new_company', 'new_title', 'left_on', 'checked_at', 'linkedin_url']),
    async run(ctx) {
      return (await ctx.api.get('/api/v2/job-changes', { since: ctx.opts.since, list_id: ctx.opts.list, limit: limitOf(ctx, 50, 200) })).data;
    },
  },
  {
    name: 'job-changes check',
    summary: 'Check people for a job change now, by lead id or LinkedIn URL. Paid: shows a quote first.',
    paid: true,
    options: {
      lead: { type: 'string', multiple: true, desc: 'Lead id (repeatable or comma separated).' },
      linkedin: { type: 'string', multiple: true, desc: 'LinkedIn profile URL (repeatable or comma separated).' },
      file: { type: 'string', desc: 'File (or -) with one LinkedIn URL per line; the first CSV column is used.' },
    },
    view: view(), // the row's own fields: they vary by signal type / step output
    examples: ['cleanlist job-changes check --linkedin https://linkedin.com/in/jane --yes', 'cat champions.txt | cleanlist job-changes check --file - --format jsonl'],
    async run(ctx) {
      const leadIds = list(ctx.opts.lead);
      const urls = values(ctx, 'linkedin', 'file');
      if (!leadIds === !urls) throw new CliError(EXIT.USAGE, 'Pass --lead or --linkedin/--file (one kind, not both).');
      const data = await routeQuoted(ctx, '/api/v2/job-changes/check', { lead_ids: leadIds, linkedin_urls: urls }, 'Job change check');
      return logTaskHint(ctx, data, { people: true });
    },
  },
  {
    name: 'linkedin posts',
    args: '<topic>',
    summary: 'Recent LinkedIn posts on a topic, through your connected LinkedIn account. Free.',
    options: {
      account: { type: 'string', desc: 'Your connected LinkedIn account id (required).' },
      days: { type: 'string', desc: 'How recent: 1, 7 (default) or 30.' },
      ...limitOpt(10, 20),
    },
    view: view(['author', 'author_headline', 'posted', 'reactions', 'comments', 'url']),
    examples: ['cleanlist linkedin posts "cold email reply rates" --account <account_id> --days 30'],
    async run(ctx) {
      const keywords = ctx.args.join(' ').trim();
      if (!keywords) throw new CliError(EXIT.USAGE, 'Name the topic, e.g. cleanlist linkedin posts "revops hiring".');
      if (!ctx.opts.account) throw new CliError(EXIT.USAGE, 'Pass --account, your connected LinkedIn account id.', 'Connect one in Settings > Sequencing.');
      const days = intOpt(ctx.opts.days, 'days') ?? 7;
      if (![1, 7, 30].includes(days)) throw new CliError(EXIT.USAGE, '--days must be 1, 7 or 30.');
      return (await ctx.api.post('/api/v2/linkedin/posts/search', { keywords, days, limit: limitOf(ctx, 10, 20), account_id: ctx.opts.account })).data;
    },
  },
  {
    name: 'linkedin engagers',
    summary: 'People who reacted to or commented on recent LinkedIn posts by named authors or with named phrases. Paid: shows a quote first.',
    paid: true,
    options: {
      author: { type: 'string', multiple: true, desc: 'LinkedIn person or company URL whose posts count (repeatable or comma separated, up to 50).' },
      phrase: { type: 'string', multiple: true, desc: 'Exact phrase a post contains (repeatable, up to 25).' },
      people: { type: 'string', desc: 'People filters engagers must match as JSON, or a JSON file (or -), e.g. {"job_titles_include":["VP Sales"]}. Required.' },
      'posted-within-days': { type: 'string', desc: 'Posts from the last N days, 1 to 90 (default 14).' },
      who: { type: 'string', desc: 'engagers (default): people who reacted or commented; authors: people who wrote the posts.' },
      ...limitOpt(25, 100),
    },
    view: view(['full_name', 'title', 'company_name', 'engagement', 'linkedin_url']),
    examples: [`cleanlist linkedin engagers --author https://www.linkedin.com/in/jane --people '{"job_titles_include":["VP Sales"]}' --yes`],
    async run(ctx) {
      const authors = list(ctx.opts.author) ?? [];
      const bad = authors.filter((u) => !/^https:\/\/([a-z]+\.)?linkedin\.com\//i.test(u));
      if (bad.length) throw new CliError(EXIT.USAGE, `--author takes LinkedIn URLs (https://www.linkedin.com/...), not ${bad.join(', ')}.`);
      const phrases = list(ctx.opts.phrase, false) ?? [];
      if (!authors.length && !phrases.length) throw new CliError(EXIT.USAGE, 'Pass --author or --phrase.');
      const people = jsonArg(ctx, 'people');
      if (!people || !Object.keys(people).length) throw new CliError(EXIT.USAGE, 'Pass --people, the people filters engagers must match.');
      const who = ctx.opts.who;
      if (who !== undefined && who !== 'engagers' && who !== 'authors') throw new CliError(EXIT.USAGE, '--who must be engagers or authors.');
      const body = {
        people,
        ...(who ? { who } : {}),
        author_urls: authors,
        text_phrases: phrases,
        posted_within_days: intOpt(ctx.opts['posted-within-days'], 'posted-within-days') ?? 14,
        limit: limitOf(ctx, 25, 100),
      };
      return logTaskHint(ctx, await filtersQuoted(ctx, 'post_engagers', '/api/v2/linkedin/posts/engagers', body, 'Post engagers'), { people: true });
    },
  },
  {
    name: 'companies tech',
    summary: 'Companies that use a tool or technology. Paid: shows a quote first.',
    paid: true,
    options: {
      tool: { type: 'string', multiple: true, desc: 'Tool or technology, e.g. Salesforce (repeatable or comma separated).' },
      'company-criteria': { type: 'string', desc: 'Company filters as JSON, or a JSON file (or -), as in company search (e.g. {"industries_include":[...]}). Required.' },
      ...limitOpt(25, 200),
    },
    view: view(['name', 'domain', 'linkedin_url', 'technologies']),
    examples: [`cleanlist companies tech --tool Outreach,Salesloft --company-criteria '{"industries_include":["Software Development"]}' --limit 100 --yes --format csv > accounts.csv`],
    async run(ctx) {
      const tools = list(ctx.opts.tool);
      if (!tools) throw new CliError(EXIT.USAGE, 'Pass --tool, e.g. --tool Salesforce.');
      const criteria = companyCriteria(ctx);
      if (!criteria || !Object.keys(criteria).length) throw new CliError(EXIT.USAGE, 'Pass --company-criteria, the company filters the companies must match.');
      const body = { tools, company_criteria: criteria, limit: limitOf(ctx, 25, 200) };
      return logTaskHint(ctx, await filtersQuoted(ctx, 'companies_by_technology', '/api/v2/companies/by-technology', body, 'Companies by technology'));
    },
  },
  {
    name: 'companies signals',
    summary: 'Buying signals (job postings, news, funding, headcount) your signal watches delivered for these companies. Paid when unpaid signals remain: shows a quote first.',
    paid: true,
    options: {
      type: { type: 'string', multiple: true, desc: `Signal type: ${SIGNAL_TYPES.join(', ')} (repeatable or comma separated). Omit for every type.` },
      since: { type: 'string', desc: 'First day read (YYYY-MM-DD). Default 30 days back.' },
      'company-domain': criteriaOpts['company-domain'],
      'domains-file': criteriaOpts['domains-file'],
    },
    view: view(), // the row's own fields: they vary by signal type / step output
    examples: ['cleanlist companies signals --company-domain acme.com --since 2026-10-01 --yes', 'cleanlist companies signals --domains-file accounts.csv --type job_posting --format jsonl --yes'],
    async run(ctx) {
      const domains = domainsOf(ctx);
      if (!domains) throw new CliError(EXIT.USAGE, 'Pass --company-domain or --domains-file.');
      const body = { signal_types: list(ctx.opts.type) ?? SIGNAL_TYPES, company_domains: domains, since: ctx.opts.since };
      return logTaskHint(ctx, await routeQuoted(ctx, '/api/v2/companies/signals', body, 'Company signals'));
    },
  },
  {
    name: 'companies committee',
    args: '<domain>',
    summary: 'The buying committee at a company, by persona. Free.',
    options: {
      persona: { type: 'string', multiple: true, desc: 'Role group as "Label=Title,Title", or JSON {label, titles, exclude_titles, count} (repeatable, up to 3). Omit for the default committee.' },
    },
    view: { rows: (d) => (d.groups ?? []).flatMap((g: any) => (g.people ?? []).map((p: any) => ({ group: g.label, ...p }))), columns: ['group', 'full_name', 'title', 'in_crm', 'linkedin_url'] },
    examples: ['cleanlist companies committee acme.com --persona "Sales leadership=VP Sales,CRO" --persona "RevOps=Head of RevOps"'],
    async run(ctx) {
      const company = requireArg(ctx, 'company domain, e.g. acme.com');
      const { data } = await ctx.api.post('/api/v2/companies/buying-committee', { company, personas: personas(ctx) });
      if (data?.crm_note) ctx.log(data.crm_note);
      return data;
    },
  },
  {
    name: 'companies org',
    args: '<domain>',
    summary: 'A company\'s org structure: departments, leaders and headcount. Free.',
    examples: ['cleanlist companies org acme.com'],
    async run(ctx) {
      const company = requireArg(ctx, 'company domain, e.g. acme.com');
      return (await ctx.api.get('/api/v2/companies/org-structure', { company })).data;
    },
  },
  {
    name: 'meetings list',
    summary: 'Meetings and calls from your connected Gong, Fireflies and calendars. Free.',
    examples: ['cleanlist meetings list --account acme.com --since 2026-10-01'],
    options: {
      since: { type: 'string', desc: 'Only meetings after this ISO date.' },
      account: { type: 'string', desc: 'Only meetings with this company domain.' },
      person: { type: 'string', desc: 'Only meetings with this attendee email.' },
      ...limitOpt(25, 100),
    },
    view: view(MEETING_COLUMNS),
    async run(ctx) {
      const query = { since: ctx.opts.since, account_domain: ctx.opts.account, person_email: ctx.opts.person, limit: limitOf(ctx, 25, 100) };
      return (await ctx.api.get('/api/v2/meetings', query)).data;
    },
  },
  {
    name: 'meetings read',
    args: '<meeting_id>',
    summary: 'One meeting: summary, action items and attendees; --transcript adds the transcript when the connector has one. Free.',
    examples: ['cleanlist meetings read <meeting_id> --transcript'],
    options: { transcript: { type: 'boolean', desc: 'Include the transcript (Fireflies and Fathom).' } },
    async run(ctx) {
      const id = requireArg(ctx, 'meeting_id', 'meetings list');
      return (await ctx.api.get(`/api/v2/meetings/${enc(id)}`, { transcript: ctx.opts.transcript ? true : undefined })).data;
    },
  },
];
