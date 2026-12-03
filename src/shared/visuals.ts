// The visual language Claude speaks to the overlay. Claude never writes code that runs: it fills in these
// structures (through the show_visuals tool), the app checks and clamps them (src/main/visuals.ts), and the overlay
// draws them. Same rule as Roamies' draw tool (sidecar/draw.mjs).

export type Tone = 'amber' | 'teal' | 'blue' | 'pink' | 'white' | 'rust';
export const TONES: Tone[] = ['amber', 'teal', 'blue', 'pink', 'white', 'rust'];
export type Size = 'small' | 'normal' | 'large';
export type Vec3 = [number, number, number];

interface Base { title?: string; size?: Size }

export interface CardV extends Base { kind: 'card'; text: string }
export interface MindmapV extends Base { kind: 'mindmap'; center: string; branches: { text: string; tone?: Tone; items: string[] }[] }
export interface FlowV extends Base {
  kind: 'flow'; dir: 'down' | 'right';
  nodes: { id: string; text: string; shape: 'box' | 'round' | 'diamond'; tone?: Tone }[];
  links: { from: string; to: string; label?: string }[];
}
export interface ChartV extends Base {
  kind: 'chart'; type: 'bar' | 'line'; unit?: string; x_label?: string; y_label?: string;
  bars: { label: string; value: number; tone?: Tone }[];
  series: { label?: string; tone?: Tone; points: [number, number][] }[];
}
export interface TimelineV extends Base { kind: 'timeline'; events: { when: string; text: string }[] }
export interface TableV extends Base { kind: 'table'; columns: string[]; rows: string[][] }
export interface StepsV extends Base { kind: 'steps'; steps: { title: string; text: string }[] }
export interface ModelPart {
  shape: 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus';
  at: Vec3; size: Vec3; rot: Vec3; tone?: Tone; label?: string;
  motion?: { do: 'spin' | 'orbit' | 'slide' | 'pulse'; axis: 'x' | 'y' | 'z'; around?: Vec3; to?: Vec3; secs: number };
}
export interface ModelV extends Base { kind: 'model'; parts: ModelPart[] }

export interface ScheduleEvent {
  title: string; start: string; end: string; allDay: boolean;
  location?: string; calendar?: string; color?: string;
}
/** A schedule for a range of days (YYYY-MM-DD, inclusive). Made by the show_schedule tool, not show_visuals. */
export interface ScheduleData {
  from: string; to: string; events: ScheduleEvent[];
  calendars: { name: string; color: string }[];
  problems: string[]; connected: boolean;
}
export interface ScheduleV extends Base, ScheduleData { kind: 'schedule' }

export type Visual = CardV | MindmapV | FlowV | ChartV | TimelineV | TableV | StepsV | ModelV | ScheduleV;
export type VisualKind = Visual['kind'];

export const LIMITS = {
  visuals: 6, text: 4000, short: 80, label: 40,
  branches: 8, branchItems: 6, nodes: 16, links: 24, bars: 12, series: 4, points: 200,
  events: 12, columns: 6, rows: 12, steps: 10, parts: 40,
};
