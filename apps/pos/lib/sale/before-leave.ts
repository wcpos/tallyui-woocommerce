// Work that must finish before the app leaves the page for a sign-in redirect: the sale screen
// parks its open cart here. A handler resolves null when the page may go, or the reason it may not.
// One tab, one database (single instance), so a module-level handler is enough.
export type BeforeLeave = () => Promise<string | null>;
let handler: BeforeLeave | null = null;
export function setBeforeLeave(next: BeforeLeave | null): void { handler = next; }
// Clears the handler only while it is still this one, so a screen unmounting late never removes a newer screen's handler.
export function clearBeforeLeave(mine: BeforeLeave): void { if (handler === mine) handler = null; }
// The run under way. Two asks to leave share it, so the open sale is parked once; a run is never shared with another handler.
let running: { handler: BeforeLeave; answer: Promise<string | null> } | null = null;
export async function runBeforeLeave(): Promise<string | null> {
  if (!handler) return null;
  if (running?.handler === handler) return running.answer;
  const run = { handler, answer: handler() };
  running = run;
  const ended = () => { if (running === run) running = null; };
  run.answer.then(ended, ended);
  return run.answer;
}
