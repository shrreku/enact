// The server modules read process.env when they load; give them one before anything else is imported.
const g = globalThis as unknown as { process?: { env: Record<string, string | undefined> } };
g.process ??= { env: {} };
g.process.env ??= {};
export {};
