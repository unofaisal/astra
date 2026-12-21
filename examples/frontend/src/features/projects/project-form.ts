/** Same limits as the backend (astra/projects.py), so errors appear as you type. */
export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 500;
export const MAX_INSTRUCTIONS = 8000;

export type ProjectDraft = { name: string; description: string; instructions: string };

export type ProjectProblems = Partial<Record<keyof ProjectDraft, string>>;

export function validateProject(d: ProjectDraft): ProjectProblems {
  const problems: ProjectProblems = {};
  const name = d.name.trim();
  if (!name) problems.name = "A project needs a name.";
  else if (name.length > MAX_NAME) problems.name = `Keep the name under ${MAX_NAME} characters.`;
  if (d.description.trim().length > MAX_DESCRIPTION)
    problems.description = `Keep it under ${MAX_DESCRIPTION} characters.`;
  if (d.instructions.trim().length > MAX_INSTRUCTIONS)
    problems.instructions = `Keep it under ${MAX_INSTRUCTIONS} characters.`;
  return problems;
}

/** Only what changed, so an edit never overwrites fields someone else just edited. */
export function diffProject(original: ProjectDraft, next: ProjectDraft): Partial<ProjectDraft> {
  const out: Partial<ProjectDraft> = {};
  (Object.keys(next) as (keyof ProjectDraft)[]).forEach((k) => {
    if (next[k].trim() !== original[k].trim()) out[k] = next[k].trim();
  });
  return out;
}
