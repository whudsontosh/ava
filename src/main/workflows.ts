// Workflows are now mods (mods.ts): a workflow is a mod with a button. These names stay so the panel, Home, the
// phone and the tray keep working; they all see the enabled mods that have a button.
import { cleanModStep, deleteMod, describeModStep, findMod, listMods, modFromPrompt, onModsChange, saveMod, type Mod, type ModStep } from './mods';

export type Workflow = Mod;
export type WorkflowStep = ModStep;

export const cleanStep = (raw: unknown) => cleanModStep(raw, 'Step');
export const describeStep = describeModStep;
export const onWorkflowsChange = onModsChange;
export const findWorkflow = findMod;
export const workflowFromPrompt = modFromPrompt;
export const deleteWorkflow = deleteMod;

/** The mods you can run with one click (enabled, with a button). */
export const listWorkflows = (): Mod[] => listMods().filter((m) => m.enabled && m.triggers.some((t) => t.on === 'button'));

/** The old way to save one: a mod with a button. */
export function saveWorkflow(name: unknown, description: unknown, steps: unknown): Mod | string {
  const old = typeof name === 'string' ? findMod(name) : null;
  const same = old && old.name.toLowerCase() === String(name).trim().toLowerCase() ? old : null;
  return saveMod({ ...(same ? { id: same.id, icon: same.icon, triggers: same.triggers, inputs: same.inputs } : { triggers: [{ on: 'button' }] }), name, description, steps });
}
