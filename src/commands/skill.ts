import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Command } from '../context.js';
import { CliError, EXIT } from '../errors.js';

/** What a coding agent needs to drive the CLI well. Kept short: it is loaded into context. */
export const SKILL_BODY = `# Cleanlist CLI

Cleanlist finds B2B people and companies and enriches them with verified work
emails, phones and firmographics. Use the \`cleanlist\` CLI (\`npx @cleanlist-ai/cli\`)
from the shell. Check auth first: \`cleanlist whoami\` (exit 3 = not signed in:
ask the user to run \`cleanlist login\` or set CLEANLIST_API_KEY).

## Workflows
- Enrich a CSV: \`cleanlist enrich csv leads.csv --dry-run\` (shows cost), then after
  the user approves: \`cleanlist enrich csv leads.csv --yes -o leads.enriched.csv\`
- Find people at companies: \`cleanlist people search --company-domains-file domains.txt --title "VP Sales" --json\`
  then save: \`cleanlist lists add "<list>" --from-task <task_id>\`
- Export a list: \`cleanlist lists export "<list>" -o out.csv\`
- File lists: \`cleanlist folders\`, \`cleanlist folders create ABM\`, \`cleanlist lists move "<list>" ABM\`
- Read a list: \`cleanlist lists rows "<list>" --all --format jsonl\`
- AI column: \`cleanlist smart-agents run "<list>" --column Hook --prompt "..." --rows 10 --dry-run\`
- GTM agents: \`cleanlist agents list\`, \`cleanlist agents run <agent_id> --dry-run\`,
  \`cleanlist agents runs <agent_id>\`, \`cleanlist plays results <run_id>\`
- Play as a function: \`cleanlist plays list\`, then \`cleanlist plays run <playbook_id> --inputs '{...}' --dry-run\`
- Your day: \`cleanlist updates --json\` (replies, tasks due, finished runs, approvals;
  pass its \`until\` as the next \`--since\`), \`cleanlist tasks list --status due\`,
  \`cleanlist inbox list --status needs_reply\`, \`cleanlist inbox read <thread_id>\`
- Signals: \`cleanlist jobs search\`, \`cleanlist job-changes list\`, \`cleanlist companies signals\`,
  \`cleanlist meetings list\`
- Any Clu action: \`cleanlist actions list --json\`, then \`cleanlist actions run <name> --args '{...}'\`
- Credits: \`cleanlist credits --json\`

## Rules
- Paid commands print a quote. Exit 7 means confirmation is required: show the
  user the cost and any CRM note (enriched people may be pushed to their CRM),
  and only re-run with \`--yes\` after they approve. A quote is not approval.
  Use \`--max-credits N\` as a ceiling. Person enrichments take \`--records-only\`
  (monthly records, 0 credits; misses anyone Cleanlist's own data doesn't have).
- Search seniority values: Owner / Partner, CXO, Vice President, Director,
  Manager, Senior, Entry, Training. Industry labels: \`people filters company_industries <word>\`.
- Keep rows out of the conversation: write files with \`-o\`/\`--format csv\` and
  summarize, instead of printing hundreds of rows.
- Output is JSON when piped; errors are JSON on stderr with a \`fix\` hint.
- Exit codes: 0 ok, 2 bad input, 3 auth/plan, 4 not found, 5 credits,
  6 rate limited, 7 needs --yes, 8 still running (the error prints a resume command).
- People search has a daily cap per API key: don't loop \`--all\`.
- An action that spends, sends, deletes or writes to a CRM returns a card and
  exits 7: show the user the card, and confirm it only after they say yes.
- \`agents on\`, \`agents run\` and \`plays run\` quote what the run can spend and
  whether it can email people or write to a CRM; \`inbox reply\` and a task change
  that writes to a CRM print who they reach. All exit 7 without \`--yes\`: show it,
  and re-run with \`--yes\` only after the user approves.
- Exit 3 with \`opt_in_scope_required\`: the key needs the named scope ticked in
  Settings → API keys. With \`person_required\` (an agent's limits), only the
  person can do it, in the Cleanlist app. Don't work around either.
- \`--test\` (or a clapi_test_ key) runs in the sandbox workspace: nothing is sent or charged.
- Lists can be named by id or exact name.
- \`cleanlist <command> --help\` lists every flag.
`;

const TARGETS: Record<string, { path: string; wrap: (body: string) => string; append?: boolean }> = {
  claude: {
    path: '.claude/skills/cleanlist/SKILL.md',
    wrap: (b) => `---\nname: cleanlist\ndescription: Find B2B people and companies, enrich CSVs and lead lists with emails and phones, run AI columns, and export with the Cleanlist CLI.\n---\n\n${b}`,
  },
  cursor: {
    path: '.cursor/rules/cleanlist.mdc',
    wrap: (b) => `---\ndescription: Cleanlist CLI for B2B lead search, enrichment and export\nalwaysApply: false\n---\n\n${b}`,
  },
  agents: { path: 'AGENTS.md', wrap: (b) => `\n<!-- cleanlist-cli -->\n${b}<!-- /cleanlist-cli -->\n`, append: true },
};

export const skillCommands: Command[] = [
  {
    name: 'skill',
    summary: 'Print agent instructions for this CLI, or install them for Claude Code, Cursor or Codex (AGENTS.md).',
    noAuth: true,
    options: { target: { type: 'string', desc: 'claude | cursor | agents: write the file into the current project.' } },
    examples: ['cleanlist skill --target claude', 'cleanlist skill --target agents', 'cleanlist skill > CLEANLIST.md'],
    async run(ctx) {
      const t = ctx.opts.target;
      if (!t) {
        process.stdout.write(SKILL_BODY);
        return undefined;
      }
      const target = TARGETS[t];
      if (!target) throw new CliError(EXIT.USAGE, `--target must be one of ${Object.keys(TARGETS).join(', ')}.`);
      const existing = target.append && existsSync(target.path) ? readFileSync(target.path, 'utf8') : undefined;
      const section = /(?:\r?\n)?<!-- cleanlist-cli -->\r?\n[\s\S]*?<!-- \/cleanlist-cli -->(?:\r?\n)?/;
      if (existing !== undefined && section.test(existing)) {
        // An older CLI's section names old commands: replace it where it stands.
        const next = existing.replace(section, () => target.wrap(SKILL_BODY));
        if (next === existing) {
          ctx.log(`${target.path} already has the Cleanlist section.`);
          return { path: target.path, written: false };
        }
        writeFileSync(target.path, next);
        ctx.log(`Updated the Cleanlist section in ${target.path}.`);
        return { path: target.path, written: true };
      }
      mkdirSync(dirname(target.path), { recursive: true });
      (target.append ? appendFileSync : writeFileSync)(target.path, target.wrap(SKILL_BODY));
      ctx.log(`Wrote ${target.path}.`);
      return { path: target.path, written: true };
    },
  },
];
