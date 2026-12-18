// The bundle has no file path; the server modules only use theirs to find ../data, which the fs shim keeps at /app/data.
export const fileURLToPath = (_u: string | URL) => '/app/server/module.ts';
export default { fileURLToPath };
