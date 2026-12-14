// Types shared by the page scripts. The pages load plain scripts (no ES modules), so these live in the global scope.
type ChatEvent = import('../shared/api').ChatEvent;
type GhostApi = import('../shared/api').GhostApi;
type OverlayApi = import('../shared/api').OverlayApi;
type OverlayOpen = import('../shared/api').OverlayOpen;
type Visual = import('../shared/visuals').Visual;
type Tone = import('../shared/visuals').Tone;
type MapsApi = import('../shared/api').MapsApi;
type ProjectsApi = import('../shared/api').ProjectsApi;
type WsApi = import('../shared/api').WsApi;
type ModsApi = import('../shared/api').ModsApi;
type HomeApi = import('../shared/api').HomeApi;
type HomeData = import('../shared/api').HomeData;
type MindNode = import('../shared/api').MindNode;
type MindMap = import('../shared/api').MindMap;
type MindMapInfo = import('../shared/api').MindMapInfo;

interface Window {
  ghost: GhostApi;
  overlay: OverlayApi;
  maps: MapsApi;
  projects: ProjectsApi;
  ws: WsApi;
  mods: ModsApi;
  katex: { render(tex: string, el: HTMLElement, opts?: Record<string, unknown>): void };
  math: { compile(expr: string): { evaluate(scope?: Record<string, unknown>): unknown }; parse(expr: string): unknown };
  home: HomeApi;
  GL: GLRegistry;
}

/** Draws one visual into `host`. May return a cleanup function (e.g. to stop an animation). */
type Renderer = (host: HTMLElement, v: any, width: number) => void | (() => void);

interface GLRegistry {
  render: Partial<Record<Visual['kind'], Renderer>>;
  /** Wrap text to lines no wider than maxWidth pixels in the given CSS font. */
  wrap(text: string, maxWidth: number, font: string): string[];
  /** A theme colour (CSS variable value) for a tone. */
  toneColor(t: Tone | undefined, fallback?: Tone): string;
}
