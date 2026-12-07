import { type Command, confirmAction, type Ctx, requireArg } from '../context.js';
import { CliError, EXIT } from '../errors.js';

const enc = encodeURIComponent;

/** A folder id, or the id of the one folder with this exact name. Folders are few, so one call lists them all. */
export async function resolveFolder(ctx: Ctx, ref: string): Promise<string> {
  const { data } = await ctx.api.get('/api/v2/folders');
  const folders: { folder_id: string; name: string }[] = data.folders ?? [];
  if (folders.some((f) => f.folder_id === ref)) return ref;
  const matches = folders.filter((f) => f.name === ref);
  if (matches.length === 1) return matches[0].folder_id;
  if (!matches.length) throw new CliError(EXIT.NOT_FOUND, `No folder named "${ref}".`, 'See `cleanlist folders`.');
  throw new CliError(EXIT.USAGE, `More than one folder is named "${ref}". Use its id.`, undefined, { candidates: matches });
}

export const folderCommands: Command[] = [
  {
    name: 'folders',
    summary: 'List the folders lead lists are filed in, with how many lists each holds.',
    view: { rows: (d) => d.folders, columns: ['name', 'list_count', 'folder_id', 'parent_id', 'owned', 'created_at'] },
    examples: ['cleanlist folders', 'cleanlist lists --folder ABM'],
    async run(ctx) {
      return (await ctx.api.get('/api/v2/folders')).data;
    },
  },
  {
    name: 'folders create',
    args: '<name>',
    summary: 'Create a folder. Returns your existing folder if one has this name (reused: true).',
    examples: ['cleanlist folders create ABM', 'cleanlist lists move "Q4 ABM" ABM'],
    async run(ctx) {
      return (await ctx.api.post('/api/v2/folders', { name: requireArg(ctx, 'folder name') })).data;
    },
  },
  {
    name: 'folders rename',
    args: '<folder> <new-name>',
    summary: 'Rename a folder (by id or exact name).',
    examples: ['cleanlist folders rename ABM "ABM 2027"'],
    async run(ctx) {
      if (!ctx.args[1]) throw new CliError(EXIT.USAGE, 'Pass the folder and its new name.');
      const id = await resolveFolder(ctx, ctx.args[0]);
      return (await ctx.api.request('PATCH', `/api/v2/folders/${enc(id)}`, { body: { name: ctx.args[1] } })).data;
    },
  },
  {
    name: 'folders delete',
    args: '<folder>',
    summary: 'Delete a folder. Its lists are unfiled, never deleted. Asks first; needs --force when it holds lists.',
    options: { force: { type: 'boolean', desc: "Delete it even with lists in it (they're unfiled for everyone)." } },
    examples: ['cleanlist folders delete ABM --yes', 'cleanlist folders delete ABM --force --yes'],
    async run(ctx) {
      const id = await resolveFolder(ctx, requireArg(ctx, 'folder', 'folders'));
      await confirmAction(ctx, `Delete folder ${ctx.args[0]}?`);
      return (await ctx.api.request('DELETE', `/api/v2/folders/${enc(id)}`, { query: { force: ctx.opts.force || undefined } })).data;
    },
  },
];
