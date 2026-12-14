// The Mods window: the list of mods, the editor (form or raw file), and the run panel with its live log.
(() => {
  const api = window.mods;
  type View = import('../shared/api').ModView;
  type Data = import('../shared/api').ModData;
  type Step = Record<string, unknown>;
  type Trig = Record<string, unknown>;

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };

  let views: View[] = [];
  let cur: Data | null = null; // the mod being edited (a copy)
  let curId: string | null = null; // its saved id (null: new, not saved yet)
  let dirty = false;
  let raw = false;
  let tools: string[] = [];
  let mac = false;
  let running: string | null = null;

  $('w-close').addEventListener('click', () => api.close());
  $('w-min').addEventListener('click', () => api.minimize());
  $('w-max').addEventListener('click', () => api.toggleMaximize());

  // ---- step and trigger kinds ----------------------------------------------------------------------------------------
  const KINDS: [string, string][] = [
    ['open', 'Open a site, app or file'], ['wait', 'Wait'], ['focus', 'Switch to a window'], ['key', 'Press keys'], ['type', 'Type text'],
    ['click', 'Click on words'], ['scroll', 'Scroll'], ['ask', 'Ask Claude'], ['tool', "Use one of Ava's tools"], ['set', 'Set a value'],
    ['confirm', 'Ask me yes / no'], ['show', 'Show a card'], ['notify', 'Send a notification'], ['copy', 'Copy to clipboard'],
    ['read_clipboard', 'Read the clipboard'], ['if', 'If / else'], ['script', 'Run a script ⚠'], ['stop', 'Stop here'],
  ];
  type Field = [key: string, kind: 'text' | 'long' | 'code' | 'number' | 'bool' | 'select' | 'var' | 'json' | 'tool', label: string, extra?: string[] | string];
  const FIELDS: Record<string, Field[]> = {
    open: [['target', 'text', 'What', 'https://…, an app name, or a file or folder path']],
    wait: [['ms', 'number', 'Milliseconds', '2000']],
    focus: [['window', 'text', 'Window', 'App name or window title']],
    key: [['keys', 'text', 'Keys', 'ctrl+t, enter, alt+tab…'], ['window', 'text', 'In window', 'front window']],
    type: [['text', 'long', 'Text', 'Hello {{name}}'], ['window', 'text', 'In window', 'front window']],
    click: [['text', 'text', 'Words to click', 'Compose'], ['nth', 'number', 'Which one', '1'], ['button', 'select', 'Button', ['left', 'right']], ['clicks', 'select', 'Clicks', ['1', '2']], ['window', 'text', 'In window', 'front window']],
    scroll: [['dir', 'select', 'Direction', ['down', 'up']], ['amount', 'number', 'Amount', '5'], ['window', 'text', 'In window', 'front window']],
    ask: [['prompt', 'long', 'Ask', 'Summarize {{clip}} in three bullets'], ['screen', 'bool', 'With a screenshot of my screen'], ['save', 'var', 'Save the reply as', 'reply']],
    tool: [['name', 'tool', 'Tool'], ['input', 'json', 'Its input (JSON)', '{"minutes": 50}'], ['save', 'var', 'Save the result as', 'result']],
    set: [['var', 'var', 'Name', 'greeting'], ['value', 'text', 'Value', 'Hi {{name}}']],
    confirm: [['text', 'text', 'Question', 'Send it?'], ['save', 'var', 'Save the answer as (else No stops the mod)', 'ok']],
    show: [['title', 'text', 'Title', 'mod name'], ['text', 'long', 'Text', '{{reply}}']],
    notify: [['title', 'text', 'Title', 'mod name'], ['text', 'long', 'Text'], ['phone', 'bool', 'Also on my phone']],
    copy: [['text', 'long', 'Text', '{{reply}}']],
    read_clipboard: [['save', 'var', 'Save it as', 'clip']],
    script: [['shell', 'select', 'Shell', ['auto', 'powershell', 'cmd', 'zsh', 'bash']], ['code', 'code', 'Code (values arrive as AVA_<NAME> environment variables)'], ['save', 'var', 'Save the output as', 'out'], ['timeout', 'number', 'Time limit (s)', '60']],
    stop: [['text', 'text', 'Message', 'optional']],
    if: [],
  };
  const OPS: [string, string][] = [['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'], ['empty', 'is empty'], ['not_empty', 'is not empty'], ['yes', 'is yes'], ['no', 'is no']];
  const EVENTS: [string, string][] = [['ava_start', 'Ava starts'], ['study_start', 'study mode starts'], ['study_end', 'study mode ends'], ['break_start', 'a study break starts'], ['app_open', 'an app opens']];
  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const DEFAULTS: Record<string, Step> = {
    open: { do: 'open', target: '' }, wait: { do: 'wait', ms: 2000 }, focus: { do: 'focus', window: '' }, key: { do: 'key', keys: '' },
    type: { do: 'type', text: '' }, click: { do: 'click', text: '' }, scroll: { do: 'scroll', dir: 'down' }, ask: { do: 'ask', prompt: '', save: 'reply' },
    tool: { do: 'tool', name: '', input: {} }, set: { do: 'set', var: '', value: '' }, confirm: { do: 'confirm', text: '' }, show: { do: 'show', text: '{{reply}}' },
    notify: { do: 'notify', text: '' }, copy: { do: 'copy', text: '{{reply}}' }, read_clipboard: { do: 'read_clipboard', save: 'clip' },
    if: { do: 'if', when: { var: '', op: 'not_empty' }, then: [] }, script: { do: 'script', shell: 'auto', code: '' }, stop: { do: 'stop' },
  };
  const TRIGGERS: Record<string, Trig> = {
    button: { on: 'button' }, hotkey: { on: 'hotkey', keys: 'Control+Alt+M' }, phrase: { on: 'phrase', text: '' },
    schedule: { on: 'schedule', days: [1, 2, 3, 4, 5], time: '08:30' }, event: { on: 'event', event: 'study_start' },
  };
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

  // ---- the list ------------------------------------------------------------------------------------------------------
  async function load() {
    views = await api.list();
    drawList();
  }
  function drawList() {
    const ul = $('list');
    ul.replaceChildren();
    for (const v of views) {
      const li = el('li', v.mod.id === curId ? 'on' : '', undefined, ul);
      if (!v.mod.enabled) li.classList.add('off');
      el('span', 'ic', v.mod.icon, li);
      const t = el('div', 't', undefined, li);
      el('b', '', v.mod.name, t);
      el('small', '', v.triggers.join(' · ') || 'run from here', t);
      if (v.scripts) el('span', 'flag', '⚠', li).title = v.approved ? 'Runs scripts (approved)' : 'Runs scripts (asks before the first run)';
      if (v.hotkeyProblem) el('span', 'flag warn', '!', li).title = v.hotkeyProblem;
      if (running === v.mod.id) el('span', 'flag run', '●', li).title = 'Running';
      const tog = el('label', 'tog small', undefined, li);
      const cb = el('input', undefined, undefined, tog); cb.type = 'checkbox'; cb.checked = v.mod.enabled; el('i', undefined, undefined, tog);
      tog.title = v.mod.enabled ? 'On' : 'Off';
      tog.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', async () => { await api.enable(v.mod.id, cb.checked); if (cur && curId === v.mod.id) cur.enabled = cb.checked; await load(); if (curId === v.mod.id) drawHead(); });
      li.addEventListener('click', () => void select(v.mod.id));
    }
    if (!views.length) el('li', 'none', 'No mods yet.', ul);
    $('empty').hidden = !!cur;
  }

  async function select(id: string | null, fresh?: Data) {
    if (dirty && cur && !(await ask('Leave without saving?', `Your changes to "${cur.name || 'this mod'}" aren't saved.`))) return;
    const v = id ? views.find((x) => x.mod.id === id) : null;
    cur = fresh ? fresh : v ? clone(v.mod) : null;
    curId = v ? v.mod.id : null;
    dirty = !!fresh;
    raw = false;
    drawList();
    drawEditor();
    drawRun();
  }

  // ---- the editor ----------------------------------------------------------------------------------------------------
  function touch(structural = false) {
    dirty = true;
    $('dirty').hidden = false;
    if (structural) drawForm();
    scheduleCheck();
  }

  function drawHead() {
    if (!cur) return;
    $<HTMLInputElement>('f-icon').value = cur.icon;
    $<HTMLInputElement>('f-name').value = cur.name;
    $<HTMLInputElement>('f-desc').value = cur.description;
    $<HTMLInputElement>('f-on').checked = cur.enabled;
    $('dirty').hidden = !dirty;
    $('crumb').textContent = cur.name ? `${cur.icon} ${cur.name}` : 'NEW MOD';
    $<HTMLButtonElement>('export').disabled = !curId;
    $<HTMLButtonElement>('delete').textContent = curId ? 'DELETE' : 'DISCARD';
    const v = views.find((x) => x.mod.id === curId);
    const p = $('problem');
    p.hidden = !v?.hotkeyProblem;
    p.textContent = v?.hotkeyProblem ? `Hotkey: ${v.hotkeyProblem}` : '';
  }

  function drawEditor() {
    $('editor').hidden = !cur;
    $('empty').hidden = !!cur;
    $('right').hidden = !cur;
    if (!cur) { $('crumb').textContent = ''; return; }
    drawHead();
    $('view').textContent = raw ? 'FORM' : 'FILE';
    $('form').hidden = raw;
    $('raw').hidden = !raw;
    if (raw) $<HTMLTextAreaElement>('raw-text').value = JSON.stringify(cur, null, 2);
    else drawForm();
    scheduleCheck(0);
  }

  function drawForm() {
    if (!cur) return;
    drawTriggers();
    drawInputs();
    const host = $('steps');
    host.replaceChildren(stepList(cur.steps, '', 0));
  }

  // Triggers
  function drawTriggers() {
    const ul = $('triggers');
    ul.replaceChildren();
    cur!.triggers.forEach((t, i) => {
      const li = el('li', 'trig', undefined, ul);
      const x = el('button', 'x', '✕', li); x.title = 'Remove'; x.addEventListener('click', () => { cur!.triggers.splice(i, 1); touch(true); });
      switch (t.on) {
        case 'button': el('span', 'what', 'A BUTTON', li); el('span', 'hint', 'on Home, in the tray menu and here', li); break;
        case 'hotkey': {
          el('span', 'what', 'HOTKEY', li);
          const inp = input(li, String(t.keys ?? ''), (v) => { t.keys = v; }, 'Control+Alt+M');
          inp.classList.add('keys');
          inp.addEventListener('keydown', (e) => {
            // Press the keys to record them.
            if (['Tab', 'Escape'].includes(e.key) || (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d+$/.test(e.key))) return;
            e.preventDefault();
            if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
            const parts = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && (mac ? 'Command' : 'Super')].filter(Boolean) as string[];
            const k = e.key.length === 1 ? e.key.toUpperCase() : e.key.replace(/^Arrow/, '');
            inp.value = t.keys = [...parts, k === ' ' ? 'Space' : k].join('+');
            touch();
          });
          el('span', 'hint', 'press the keys here', li);
          break;
        }
        case 'phrase': el('span', 'what', 'WHEN I SAY OR TYPE', li); input(li, String(t.text ?? ''), (v) => { t.text = v; }, 'start study prep').classList.add('wide'); break;
        case 'schedule': {
          el('span', 'what', 'EVERY', li);
          const days = new Set((t.days as number[]) ?? []);
          const box = el('span', 'days', undefined, li);
          DAYS.forEach((d, n) => {
            const b = el('button', days.has(n) ? 'day on' : 'day', d, box);
            b.title = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][n];
            b.addEventListener('click', () => { if (days.has(n)) days.delete(n); else days.add(n); t.days = [...days].sort(); b.classList.toggle('on'); touch(); });
          });
          el('span', 'what', 'AT', li);
          const tm = input(li, String(t.time ?? '08:30'), (v) => { t.time = v; });
          tm.type = 'time';
          break;
        }
        case 'event': {
          el('span', 'what', 'WHEN', li);
          select2(li, EVENTS, String(t.event), (v) => { t.event = v; if (v !== 'app_open') delete t.app; touch(true); });
          if (t.event === 'app_open') input(li, String(t.app ?? ''), (v) => { t.app = v; }, mac ? 'Spotify' : 'spotify.exe');
          break;
        }
      }
    });
    const adds = $('trigger-adds');
    adds.replaceChildren();
    for (const [k, label] of [['button', '+ BUTTON'], ['hotkey', '+ HOTKEY'], ['phrase', '+ PHRASE'], ['schedule', '+ SCHEDULE'], ['event', '+ EVENT']]) {
      const b = el('button', 'btn', label, adds);
      b.addEventListener('click', () => { cur!.triggers.push(clone(TRIGGERS[k])); touch(true); });
    }
  }

  // Inputs
  function drawInputs() {
    const ul = $('inputs');
    ul.replaceChildren();
    cur!.inputs.forEach((inp, i) => {
      const li = el('li', 'inp', undefined, ul);
      const x = el('button', 'x', '✕', li); x.title = 'Remove'; x.addEventListener('click', () => { cur!.inputs.splice(i, 1); touch(true); });
      labelled(li, 'Name', input(null, inp.id, (v) => { inp.id = v.toLowerCase(); }, 'course'));
      labelled(li, 'Question', input(null, inp.label, (v) => { inp.label = v; }, 'Which course?')).classList.add('wide');
      labelled(li, 'Kind', select2(null, [['text', 'short text'], ['long', 'long text'], ['choice', 'choice']], inp.kind, (v) => { inp.kind = v as typeof inp.kind; if (v === 'choice') inp.choices ??= []; else delete inp.choices; touch(true); }));
      if (inp.kind === 'choice') labelled(li, 'Choices (comma-separated)', input(null, (inp.choices ?? []).join(', '), (v) => { inp.choices = v.split(',').map((s) => s.trim()).filter(Boolean); }, 'Calc, Physics')).classList.add('wide');
      labelled(li, 'Default', input(null, inp.default ?? '', (v) => { if (v) inp.default = v; else delete inp.default; }));
    });
  }
  $('add-input').addEventListener('click', () => {
    if (!cur) return;
    let n = cur.inputs.length + 1;
    while (cur.inputs.some((i) => i.id === `input${n}`)) n++;
    cur.inputs.push({ id: `input${n}`, label: '', kind: 'text' });
    touch(true);
  });

  // Steps (an if holds two more lists)
  function stepList(list: Step[], prefix: string, depth: number): HTMLElement {
    const wrap = el('div', 'list');
    list.forEach((s, i) => wrap.append(stepCard(list, s, i, `${prefix}${i + 1}`, depth)));
    const add = el('div', 'add-step', undefined, wrap);
    const sel = el('select', undefined, undefined, add);
    el('option', undefined, '+ ADD A STEP…', sel).value = '';
    for (const [k, label] of KINDS) { if (k === 'if' && depth >= 3) continue; el('option', undefined, label, sel).value = k; }
    sel.addEventListener('change', () => { if (!sel.value) return; list.push(clone(DEFAULTS[sel.value])); touch(true); });
    return wrap;
  }

  function stepCard(list: Step[], s: Step, i: number, at: string, depth: number): HTMLElement {
    const card = el('div', `step k-${String(s.do)}`);
    card.dataset.at = at;
    const head = el('div', 'shead', undefined, card);
    el('span', 'num', at, head);
    select2(head, KINDS, String(s.do), (v) => { list[i] = { ...clone(DEFAULTS[v]), ...(('save' in s) && 'save' in DEFAULTS[v] ? { save: s.save } : {}) }; touch(true); });
    el('span', 'grow', undefined, head);
    const up = el('button', 'mv', '↑', head); up.title = 'Move up'; up.disabled = i === 0;
    up.addEventListener('click', () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; touch(true); });
    const dn = el('button', 'mv', '↓', head); dn.title = 'Move down'; dn.disabled = i === list.length - 1;
    dn.addEventListener('click', () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; touch(true); });
    const cp = el('button', 'mv', '⧉', head); cp.title = 'Duplicate';
    cp.addEventListener('click', () => { list.splice(i + 1, 0, clone(s)); touch(true); });
    const x = el('button', 'x', '✕', head); x.title = 'Remove';
    x.addEventListener('click', () => { list.splice(i, 1); touch(true); });

    const body = el('div', 'sbody', undefined, card);
    if (s.do === 'if') {
      const when = (s.when ??= { var: '', op: 'not_empty' }) as Record<string, string>;
      const row = el('div', 'cond', undefined, body);
      el('span', 'what', 'IF', row);
      input(row, when.var ?? '', (v) => { when.var = v.toLowerCase(); }, 'name');
      select2(row, OPS, when.op, (v) => { when.op = v; if (!['is', 'is_not', 'contains'].includes(v)) delete when.value; else when.value ??= ''; touch(true); });
      if (['is', 'is_not', 'contains'].includes(when.op)) input(row, when.value ?? '', (v) => { when.value = v; }, 'value');
      const t = el('div', 'branch', undefined, body);
      el('div', 'blabel', 'THEN', t);
      t.append(stepList((s.then ??= []) as Step[], `${at}.`, depth + 1));
      const e = el('div', 'branch', undefined, body);
      el('div', 'blabel', 'ELSE', e);
      if (!Array.isArray(s.else)) s.else = [];
      e.append(stepList(s.else as Step[], `${at}.else.`, depth + 1));
      return card;
    }
    for (const f of FIELDS[String(s.do)] ?? []) body.append(field(s, f));
    if (s.do === 'script') el('p', 'warn-line', '⚠ Runs on your computer with your permissions. Ava asks you to approve this exact script before it first runs, and again whenever it changes.', body);
    if (s.do === 'tool') {
      const name = String(s.name ?? '');
      const note = el('p', 'hint', name && tools.length && !tools.includes(name) ? `Ava has no tool called ${name}.` : 'Same input Ava would send. Ask Ava which input a tool takes.', body);
      if (name && !tools.includes(name)) note.classList.add('bad');
    }
    return card;
  }

  function field(s: Step, [key, kind, label, extra]: Field): HTMLElement {
    const box = el('label', `fld f-${kind}`);
    if (kind === 'bool') {
      const cb = el('input', undefined, undefined, box); cb.type = 'checkbox'; cb.checked = s[key] === true;
      cb.addEventListener('change', () => { if (cb.checked) s[key] = true; else delete s[key]; touch(); });
      el('span', undefined, label, box);
      return box;
    }
    el('span', 'l', label, box);
    const ph = typeof extra === 'string' ? extra : '';
    const optional = ['window', 'title', 'save', 'nth', 'amount', 'timeout'].includes(key) || (s.do === 'stop' && key === 'text');
    const set = (v: string) => {
      if (kind === 'number') { if (v.trim() === '') delete s[key]; else s[key] = Number(v); }
      else if (kind === 'var') { if (v.trim()) s[key] = v.trim().toLowerCase(); else delete s[key]; }
      else if (v === '' && optional) delete s[key];
      else s[key] = v;
    };
    if (kind === 'select') {
      const opts = (extra as string[]).map((o) => [o, o] as [string, string]);
      const cur0 = s[key] === undefined ? opts[0][0] : String(s[key]);
      box.append(select2(null, opts, cur0, (v) => { if (key === 'clicks') { if (v === '2') s.clicks = 2; else delete s.clicks; } else if (v === opts[0][0] && key !== 'dir' && key !== 'shell') delete s[key]; else s[key] = v; touch(); }));
      return box;
    }
    if (kind === 'tool') {
      const inp = input(box, String(s[key] ?? ''), (v) => { s[key] = v.trim(); }, 'study_start');
      inp.setAttribute('list', 'tool-names');
      inp.addEventListener('change', () => drawForm());
      return box;
    }
    if (kind === 'json') {
      const ta = el('textarea', 'json', undefined, box) as HTMLTextAreaElement;
      ta.rows = 2; ta.spellcheck = false; ta.placeholder = ph;
      ta.value = JSON.stringify(s[key] ?? {}, null, 0);
      const err = el('span', 'err', '', box);
      ta.addEventListener('input', () => {
        try { const v = JSON.parse(ta.value || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('an object: { … }'); s[key] = v; err.textContent = ''; touch(); }
        catch (e) { err.textContent = `Not valid JSON yet${e instanceof Error && e.message.startsWith('an object') ? ` (needs ${e.message})` : ''}.`; }
      });
      return box;
    }
    if (kind === 'long' || kind === 'code') {
      const ta = el('textarea', kind, undefined, box) as HTMLTextAreaElement;
      ta.rows = kind === 'code' ? 6 : 2; ta.placeholder = ph; ta.value = String(s[key] ?? '');
      if (kind === 'code') ta.spellcheck = false;
      ta.addEventListener('input', () => { set(ta.value); touch(); });
      if (kind === 'code') ta.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); set(ta.value); touch(); } });
      return box;
    }
    const inp = input(box, s[key] === undefined ? '' : String(s[key]), set, ph);
    if (kind === 'number') inp.type = 'number';
    return box;
  }

  function input(parent: HTMLElement | null, value: string, set: (v: string) => void, ph = ''): HTMLInputElement {
    const i = document.createElement('input');
    i.value = value; i.placeholder = ph;
    i.addEventListener('input', () => { set(i.value); touch(); });
    parent?.append(i);
    return i;
  }
  function select2(parent: HTMLElement | null, opts: [string, string][], value: string, set: (v: string) => void): HTMLSelectElement {
    const s = document.createElement('select');
    for (const [v, label] of opts) { const o = el('option', undefined, label, s); o.value = v; if (v === value) o.selected = true; }
    s.addEventListener('change', () => set(s.value));
    parent?.append(s);
    return s;
  }
  function labelled(parent: HTMLElement, label: string, ctl: HTMLElement): HTMLElement {
    const b = el('label', 'fld', undefined, parent);
    el('span', 'l', label, b);
    b.append(ctl);
    return b;
  }

  // Header fields
  $('f-icon').addEventListener('input', () => { if (cur) { cur.icon = $<HTMLInputElement>('f-icon').value; touch(); drawHeadCrumb(); } });
  $('f-name').addEventListener('input', () => { if (cur) { cur.name = $<HTMLInputElement>('f-name').value; touch(); drawHeadCrumb(); } });
  $('f-desc').addEventListener('input', () => { if (cur) { cur.description = $<HTMLInputElement>('f-desc').value; touch(); } });
  $('f-on').addEventListener('change', () => { if (cur) { cur.enabled = $<HTMLInputElement>('f-on').checked; touch(); } });
  const drawHeadCrumb = () => { if (cur) $('crumb').textContent = cur.name ? `${cur.icon} ${cur.name}` : 'NEW MOD'; };

  // Live check: what the mod can do, or what's wrong with it.
  let checkTimer: number | undefined;
  function scheduleCheck(ms = 500) {
    clearTimeout(checkTimer);
    checkTimer = window.setTimeout(async () => {
      if (!cur || raw) return;
      const r = await api.check({ ...cur, id: curId ?? undefined });
      const ul = $('needs');
      ul.replaceChildren();
      if (!r.ok) { const li = el('li', 'bad', r.error ?? 'Something is wrong.', ul); li.title = 'Fix this before saving'; return; }
      for (const n of r.needs ?? []) el('li', n.level, n.text, ul);
      const v = views.find((x) => x.mod.id === curId);
      if (v?.scripts) el('li', 'info', v.approved && !dirty ? 'Its scripts are approved on this computer.' : 'Ava will ask you to approve its scripts before they run.', ul);
    }, ms);
  }

  // Buttons
  async function save(): Promise<boolean> {
    if (!cur) return false;
    if (raw && !applyRaw()) return false;
    const r = await api.save({ ...cur, id: curId ?? undefined });
    if (!r.ok || !r.view) { const ul = $('needs'); ul.replaceChildren(); el('li', 'bad', r.error ?? "Couldn't save.", ul); return false; }
    dirty = false;
    curId = r.view.mod.id;
    cur = clone(r.view.mod);
    await load();
    drawEditor();
    drawRun();
    return true;
  }
  $('save').addEventListener('click', () => void save());
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); } });
  $('delete').addEventListener('click', async () => {
    if (!cur) return;
    if (!curId) { dirty = false; await select(null); return; }
    if (!(await ask(`Delete "${cur.name}"?`, "Its file is removed. Export it first if you might want it back."))) return;
    await api.remove(curId);
    dirty = false;
    await select(null);
    await load();
  });
  $('export').addEventListener('click', async () => {
    if (!curId) return;
    if (dirty && !(await save())) return;
    const r = await api.exportFile(curId);
    if (r.error) void ask("Couldn't export", r.error, true);
  });
  const newMod = () => void select(null, { name: '', icon: '⚡', description: '', enabled: true, triggers: [{ on: 'button' }], inputs: [], steps: [] }).then(() => $('f-name').focus());
  $('new').addEventListener('click', newMod);
  $('empty-new').addEventListener('click', newMod);
  const doImport = async () => {
    const r = await api.importFile();
    if (r.error) { void ask("Couldn't import", r.error, true); return; }
    if (!r.view) return;
    await load();
    dirty = false;
    await select(r.view.mod.id);
    void ask(`Imported "${r.view.mod.name}"`, `It's turned off until you switch it on. What it can do:\n${r.view.needs.map((n) => `${n.level === 'danger' ? '⚠' : '•'} ${n.text}`).join('\n') || '• Nothing risky.'}\n\nRead its steps before you turn it on.`, true);
  };
  $('import').addEventListener('click', () => void doImport());
  $('empty-import').addEventListener('click', () => void doImport());

  // Raw file view
  function applyRaw(): boolean {
    try {
      const v = JSON.parse($<HTMLTextAreaElement>('raw-text').value);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('A mod is one JSON object { … }.');
      cur = { name: '', icon: '▶', description: '', enabled: true, triggers: [], inputs: [], steps: [], ...v };
      dirty = true;
      return true;
    } catch (e) {
      const ul = $('needs'); ul.replaceChildren(); el('li', 'bad', `The file isn't valid JSON: ${e instanceof Error ? e.message : String(e)}`, ul);
      return false;
    }
  }
  $('view').addEventListener('click', () => {
    if (raw && !applyRaw()) return;
    raw = !raw;
    drawEditor();
  });
  $('raw-apply').addEventListener('click', () => { if (applyRaw()) { raw = false; drawEditor(); } });
  $('raw-text').addEventListener('input', () => { dirty = true; $('dirty').hidden = false; });

  // Ask Ava to make one
  $('make').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $<HTMLTextAreaElement>('make-text');
    if (!t.value.trim()) return;
    void api.ask(t.value.trim());
    t.value = '';
  });

  // ---- running -------------------------------------------------------------------------------------------------------
  function drawRun() {
    const f = $('run-form');
    f.replaceChildren();
    if (!cur) return;
    for (const i of cur.inputs) {
      const b = el('label', 'fld', undefined, f);
      el('span', 'l', i.label || i.id, b);
      let c: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      if (i.kind === 'choice') c = select2(b, (i.choices ?? []).map((x) => [x, x] as [string, string]), i.default ?? '', () => {});
      else if (i.kind === 'long') { c = el('textarea', undefined, undefined, b) as HTMLTextAreaElement; c.rows = 3; c.value = i.default ?? ''; }
      else { c = input(b, i.default ?? '', () => {}); }
      c.name = i.id;
    }
    const busy = !!running;
    $<HTMLButtonElement>('run').disabled = busy;
    $('stop').hidden = running !== curId || !curId;
    $('run-hint').textContent = running && running !== curId ? 'Another mod is running.' : cur.inputs.length ? '' : 'Esc stops a run.';
  }
  $('run').addEventListener('click', async () => {
    if (!cur) return;
    if ((dirty || !curId) && !(await save())) return;
    const vals: Record<string, string> = {};
    for (const c of Array.from($('run-form').querySelectorAll<HTMLInputElement>('input, textarea, select'))) vals[c.name] = c.value;
    $('log').replaceChildren();
    $('result').hidden = true;
    const r = await api.run(curId!, vals);
    showResult(r, !/stopped|didn't run|turn on|turned off|still running|only run/i.test(r));
  });
  $('stop').addEventListener('click', () => void api.stop());
  $('dry').addEventListener('click', async () => {
    if (!cur) return;
    if (raw && !applyRaw()) return;
    const r = await api.check({ ...cur, id: curId ?? undefined });
    const log = $('log');
    log.replaceChildren();
    if (!r.ok) { showResult(r.error ?? 'Something is wrong.', false); return; }
    for (const line of r.lines ?? []) el('li', 'dry', line.trim(), log).style.paddingLeft = `${(line.length - line.trimStart().length) * 4 + 6}px`;
    showResult('Dry run: nothing was done.', true);
  });
  function showResult(text: string, ok: boolean) {
    const p = $('result');
    p.hidden = false;
    p.textContent = text;
    p.className = `result ${ok ? 'ok' : 'bad'}`;
  }
  api.onRun((e) => {
    if (e.state === 'start') { running = e.id; if (e.id === curId) { $('log').replaceChildren(); $('result').hidden = true; } }
    if (e.state === 'end') { running = null; if (e.id === curId && e.text) showResult(e.text, !!e.ok); }
    if (e.state === 'log' && e.log && e.id === curId) {
      const log = $('log');
      const same = Array.from(log.children).find((c) => (c as HTMLElement).dataset.at === e.log!.at && c.classList.contains('run')) as HTMLElement | undefined;
      const li = same ?? el('li', '', undefined, log);
      li.className = e.log.state;
      li.dataset.at = e.log.at;
      li.textContent = `${e.log.at}. ${e.log.text}`;
      li.scrollIntoView({ block: 'nearest' });
      // The step being run lights up in the form too.
      for (const c of Array.from(document.querySelectorAll('.step.now'))) c.classList.remove('now');
      if (e.log.state === 'run') document.querySelector(`.step[data-at="${CSS.escape(e.log.at.replace(/\.then\./g, '.'))}"]`)?.classList.add('now');
    }
    if (e.state !== 'log') { drawList(); drawRun(); for (const c of Array.from(document.querySelectorAll('.step.now'))) c.classList.remove('now'); }
  });

  // ---- questions (Yes / No) ------------------------------------------------------------------------------------------
  let answer: ((yes: boolean) => void) | null = null;
  function ask(title: string, detail: string, okOnly = false): Promise<boolean> {
    answer?.(false);
    $('modal-title').textContent = title;
    $('modal-detail').textContent = detail;
    $('modal-no').hidden = okOnly;
    $('modal-yes').textContent = okOnly ? 'OK' : 'YES';
    $('modal').hidden = false;
    $('modal-yes').focus();
    return new Promise((resolve) => { answer = (y) => { answer = null; $('modal').hidden = true; resolve(y); }; });
  }
  $('modal-yes').addEventListener('click', () => answer?.(true));
  $('modal-no').addEventListener('click', () => answer?.(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && answer) answer(false); });
  api.onConfirm((c) => { void ask(c.title, c.detail).then((yes) => api.confirm(c.id, yes)); });

  // ---- outside changes -----------------------------------------------------------------------------------------------
  api.onChanged(async () => {
    await load();
    // Saved elsewhere (Ava wrote it) while open here without changes: show the new version.
    if (curId && !dirty) { const v = views.find((x) => x.mod.id === curId); if (v) { cur = clone(v.mod); drawEditor(); } else { cur = null; curId = null; drawEditor(); } }
    else if (curId) drawHead();
  });
  api.onShow(async (s) => {
    await load();
    const id = s.run ?? s.show;
    if (id && id !== curId) await select(id);
    if (s.run) { const first = $('run-form').querySelector<HTMLElement>('input, textarea, select'); (first ?? $('run')).focus(); }
  });

  void (async () => {
    const info = await api.info();
    mac = info.mac; running = info.running;
    tools = await api.tools();
    const dl = el('datalist', undefined, undefined, document.body); dl.id = 'tool-names';
    for (const t of tools) el('option', undefined, undefined, dl).value = t;
    await load();
    drawEditor();
  })();
})();
