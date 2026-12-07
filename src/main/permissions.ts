// Which tools from connected services (MCP) need asking.

/**
 * How MCP tools are allowed: reading your calendar and mail never asks (that's what the schedule, briefing and
 * inbox triage need); anything that sends or deletes asks every time; the rest asks once per conversation.
 */
export function mcpRule(server: string, tool: string): 'allow' | 'every-time' | 'once' {
  if (/(^|_)(send|forward|reply|trash|delete|remove|spam|unsubscribe|respond|pay|purchase|post|publish)(_|$)/i.test(tool)) return 'every-time';
  if (/calendar|gmail|mail|outlook/i.test(server) && /^(list|get|search|read|suggest_time|download)/i.test(tool)) return 'allow';
  return 'once';
}
