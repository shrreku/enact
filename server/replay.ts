// Replaying a saved fan-out the way it ran: a few workers at a time, each handing back its people's answers a couple
// at a time, instead of every district landing at once.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function trickle<T>(
  batches: { group: string; items: T[] }[],
  opts: { active: number; chunk: number; gapMs: number },
  on: { start(group: string): void; items(group: string, items: T[]): void; done(group: string, all: T[]): void },
): Promise<void> {
  const queue = batches.filter((b) => b.items.length);
  const live: { group: string; items: T[]; at: number }[] = [];
  const fill = () => { while (live.length < opts.active && queue.length) { const b = queue.shift()!; live.push({ ...b, at: 0 }); on.start(b.group); } };
  fill();
  let turn = 0;
  while (live.length) {
    await sleep(opts.gapMs);
    const w = live[turn % live.length];
    const part = w.items.slice(w.at, w.at + opts.chunk);
    w.at += part.length;
    on.items(w.group, part);
    if (w.at >= w.items.length) { live.splice(live.indexOf(w), 1); on.done(w.group, w.items); fill(); } else turn++;
  }
}
