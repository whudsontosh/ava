// Running a mod: one step after another, with its values ({{name}}), ifs, and a log the Mods window shows live.
// Everything that touches the computer goes through a ModHost (overlay.ts gives the real one), so the runner itself
// can be tested with a pretend host.
import { builtins, describeModStep, fill, fillJson, holds, type Mod, type ModStep, type Shell } from './mods';

export interface ModHost {
  /** Open a URL, app, file or folder; an error message or null. */
  open(target: string): Promise<string | null>;
  /** focus/key/type/scroll in a window ('front' = the top window on the screen under the mouse). */
  act(where: string, step: { do: 'focus' } | { do: 'key'; keys: string } | { do: 'type'; text: string } | { do: 'scroll'; dir: 'up' | 'down'; amount?: number }): Promise<void>;
  /** Click on visible words (looks a few times while a page loads). */
  click(where: string, text: string, nth: number, button: 'left' | 'right', clicks: number): Promise<void>;
  /** Ask Claude; resolves with the reply text. */
  ask(prompt: string, screen: boolean): Promise<string>;
  /** One of Ava's tools by name. */
  tool(name: string, input: Record<string, unknown>): Promise<{ text: string; isError?: boolean }>;
  confirm(title: string, detail: string): Promise<boolean>;
  show(title: string, text: string): void;
  notify(title: string, text: string, phone: boolean): void;
  copy(text: string): void | Promise<void>;
  paste(): string | Promise<string>;
  /** Run a script; vars become environment variables. */
  script(code: string, shell: Shell, env: Record<string, string>, timeoutMs: number): Promise<{ code: number; out: string }>;
  stopped(): boolean;
  sleep(ms: number): Promise<void>;
}

export interface RunLog { at: string; text: string; state: 'run' | 'ok' | 'skip' | 'fail' | 'note' }
export interface RunResult { ok: boolean; text: string; vars: Record<string, string>; log: RunLog[] }

class Stop extends Error {}

/** Run a mod with these input values. `onLog` hears each line as it happens. */
export async function execMod(mod: Mod, inputs: Record<string, string>, host: ModHost, onLog?: (l: RunLog) => void): Promise<RunResult> {
  const vars: Record<string, string> = { ...builtins(mod) };
  for (const i of mod.inputs) vars[i.id] = (inputs[i.id] ?? i.default ?? '').toString().slice(0, 20_000);
  const log: RunLog[] = [];
  const note = (l: RunLog) => { log.push(l); onLog?.(l); };

  const run = async (steps: ModStep[], prefix: string): Promise<void> => {
    for (const [i, raw] of steps.entries()) {
      const at = `${prefix}${i + 1}`;
      if (host.stopped()) throw new Stop(`Stopped at step ${at} (Esc).`);
      const desc = describeModStep(raw);
      note({ at, text: desc, state: 'run' });
      try {
        const out = await one(raw, at);
        if (out !== undefined && 'save' in raw && raw.save) vars[raw.save] = out.slice(0, 50_000);
        note({ at, text: out !== undefined && out.trim() ? `${desc}: ${out.trim().slice(0, 200)}` : desc, state: 'ok' });
      } catch (e) {
        if (e instanceof Stop) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        note({ at, text: `${desc}: ${msg}`, state: 'fail' });
        throw new Stop(`"${mod.name}" stopped at step ${at} (${desc}): ${msg}`);
      }
    }
  };

  const one = async (s: ModStep, at: string): Promise<string | undefined> => {
    const f = (t: string) => fill(t, vars);
    const where = 'window' in s && s.window ? f(s.window) : 'front';
    switch (s.do) {
      case 'open': { const e = await host.open(f(s.target)); if (e) throw new Error(e); await host.sleep(600); return; }
      case 'wait': await host.sleep(s.ms); return;
      case 'focus': await host.act(f(s.window), { do: 'focus' }); return;
      case 'key': await host.act(where, { do: 'key', keys: s.keys }); return;
      case 'type': await host.act(where, { do: 'type', text: f(s.text) }); return;
      case 'scroll': await host.act(where, { do: 'scroll', dir: s.dir, amount: s.amount }); return;
      case 'click': await host.click(where, f(s.text), s.nth ?? 1, s.button ?? 'left', s.clicks ?? 1); return;
      case 'ask': return await host.ask(f(s.prompt), !!s.screen);
      case 'tool': {
        const r = await host.tool(s.name, fillJson(s.input, vars) as Record<string, unknown>);
        if (r.isError) throw new Error(r.text);
        return r.text;
      }
      case 'set': return (vars[s.var] = f(s.value)), undefined;
      case 'confirm': {
        const yes = await host.confirm(mod.name, f(s.text));
        if (s.save) return yes ? 'yes' : 'no';
        if (!yes) throw new Stop(`"${mod.name}": stopped (you said no).`);
        return;
      }
      case 'show': host.show(s.title ? f(s.title) : mod.name, f(s.text)); return;
      case 'notify': host.notify(s.title ? f(s.title) : mod.name, f(s.text), !!s.phone); return;
      case 'copy': await host.copy(f(s.text)); return;
      case 'read_clipboard': return await host.paste();
      case 'script': {
        // Values go in as environment variables, never into the code.
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(vars)) env[`AVA_${k.toUpperCase()}`] = v;
        const r = await host.script(s.code, s.shell ?? 'auto', env, (s.timeout ?? 60) * 1000);
        if (r.code !== 0) throw new Error(`the script ended with code ${r.code}${r.out.trim() ? `: ${r.out.trim().slice(-300)}` : ''}`);
        return r.out.replace(/\s+$/, '');
      }
      case 'if': {
        const yes = holds(s.when, vars);
        note({ at, text: `${s.when.var} ${s.when.op.replace('_', ' ')}${s.when.value !== undefined ? ` "${s.when.value}"` : ''}: ${yes ? 'yes' : 'no'}`, state: 'note' });
        await run(yes ? s.then : s.else ?? [], `${at}.${yes ? 'then' : 'else'}.`);
        return;
      }
      case 'stop': throw new Stop(s.text ? f(s.text) : `Done: ${mod.name}.`);
    }
  };

  try {
    await run(mod.steps, '');
    return { ok: true, text: `Done: ${mod.name}.`, vars, log };
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    // A stop step with a message is a normal ending, not a failure.
    const failed = log.some((l) => l.state === 'fail') || /stopped at step|\(Esc\)|you said no/.test(text);
    return { ok: !failed, text, vars, log };
  }
}

/** What a run would do, without doing it (the Mods window's DRY RUN, and Ava's check before saving). */
export function dryRun(mod: Mod, inputs: Record<string, string> = {}): string[] {
  const vars: Record<string, string> = { ...builtins(mod) };
  for (const i of mod.inputs) vars[i.id] = inputs[i.id] ?? i.default ?? `<${i.label}>`;
  const lines: string[] = [];
  const show = (steps: ModStep[], indent: string, prefix: string) => {
    for (const [i, s] of steps.entries()) {
      const at = `${prefix}${i + 1}`;
      if ('save' in s && s.save && !(s.save in vars)) vars[s.save] = `<${s.save}>`;
      if (s.do === 'set') vars[s.var] = fill(s.value, vars);
      const filled = (s.do === 'script' || s.do === 'if' ? s : fillJson(s, vars)) as ModStep;
      lines.push(`${indent}${at}. ${describeModStep(filled)}`);
      if (s.do === 'if') {
        show(s.then, indent + '   ', `${at}.then.`);
        if (s.else) { lines.push(`${indent}   else:`); show(s.else, indent + '   ', `${at}.else.`); }
      }
    }
  };
  show(mod.steps, '', '');
  return lines;
}
