// Ava's tools for study mode. She can start a session, ask to stop one (the user's delay still applies: she can't
// unlock anything sooner), add to the blocklist, and say how it's going.
import type { ToolHandler, ToolResult } from './agent';
import { active, phaseAt, requestStop, setStudySettings, startStudy, studyState } from './study';

const ok = (text: string): ToolResult => ({ text });
const clock = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function summary(): string {
  const s = studyState();
  const lines: string[] = [];
  if (s.session) {
    const ph = phaseAt(s.session, s.now);
    lines.push(`Study mode is ON until ${clock(Math.min(s.session.end, s.session.endAt ?? Infinity))}${s.session.endAt ? ' (stopping early: unlocks then)' : ''}.`);
    if (s.session.pomodoro) lines.push(`Pomodoro ${s.session.pomodoro.work}/${s.session.pomodoro.brk}: now ${ph.phase === 'break' ? 'on a break' : 'studying'} until ${clock(ph.until)}.`);
  } else lines.push('Study mode is off.' + (s.nextScheduled ? ` Next scheduled session: ${new Date(s.nextScheduled).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''));
  lines.push(`Blocked sites: ${s.settings.sites.join(', ') || 'none'}. Blocked PC apps: ${s.settings.apps.join(', ') || 'none'}. Blocked phone apps: ${s.settings.android.map((a) => a.label).join(', ') || 'none'}.`);
  lines.push(`Today: ${s.stats.today.minutes} min studied, ${s.stats.today.attempts} blocked tries. This week: ${s.stats.week.reduce((a, d) => a + d.minutes, 0)} min.`);
  return lines.join('\n');
}

export function makeStudyTools(): ToolHandler[] {
  return [
    {
      name: 'study_start',
      description: "Turn on study mode: blocked apps and sites are shut out on this PC and on the user's phone and tablet (Ava app) for `minutes`. Use when they ask to study, focus, lock in, or block distractions (\"study mode for 2 hours\"). pomodoro true adds breaks (their usual work/break lengths) when everything unlocks; leave it out to use their setting. If a session is on, a longer one extends it.",
      shape: (z) => ({ minutes: z.number().describe('Length in minutes, 5–600'), pomodoro: z.boolean().optional() }),
      async run(input) {
        const i = input as { minutes: number; pomodoro?: boolean };
        startStudy({ minutes: i.minutes, pomodoro: i.pomodoro, source: 'ava' });
        return ok(`${summary()}\nTell them in one sentence (until when, breaks if any).`);
      },
    },
    {
      name: 'study_stop',
      description: "Ask to end study mode early. The user chose a delay for this (to get past the impulse), so the lock ends after that delay, not at once; you can't make it sooner. Only when they ask to stop.",
      shape: () => ({}),
      async run() {
        if (!active()) return ok('Study mode is already off.');
        const s = requestStop();
        return ok(s.active ? `It unlocks at ${clock(s.session!.endAt!)} (their ${s.settings.delayMin}-minute delay). They can cancel stopping from the Study card.` : 'Study mode is off.');
      },
    },
    {
      name: 'study_status',
      description: 'Study mode: whether it is on, time left, breaks, what is blocked, and minutes studied today and this week.',
      shape: () => ({}),
      async run() { return ok(summary()); },
    },
    {
      name: 'study_block',
      description: 'Add sites (domains like youtube.com) or Windows programs (like steam.exe) to the study blocklist, or remove them. Removing is refused during a session.',
      shape: (z) => ({ add_sites: z.array(z.string()).optional(), add_apps: z.array(z.string()).optional(), remove_sites: z.array(z.string()).optional(), remove_apps: z.array(z.string()).optional() }),
      async run(input) {
        const i = input as { add_sites?: string[]; add_apps?: string[]; remove_sites?: string[]; remove_apps?: string[] };
        const cur = studyState().settings;
        const rs = new Set((i.remove_sites ?? []).map((x) => x.toLowerCase().replace(/^www\./, '')));
        const ra = new Set((i.remove_apps ?? []).map((x) => x.toLowerCase()));
        const r = setStudySettings({
          sites: [...cur.sites.filter((x) => !rs.has(x)), ...(i.add_sites ?? [])],
          apps: [...cur.apps.filter((x) => !ra.has(x) && !ra.has(x.replace(/\.exe$/, ''))), ...(i.add_apps ?? [])],
        });
        return ok(`${r.error ? `${r.error}\n` : ''}Blocked sites: ${r.state.settings.sites.join(', ')}. Blocked PC apps: ${r.state.settings.apps.join(', ') || 'none'}.`);
      },
    },
  ];
}
