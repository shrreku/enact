export interface SandboxProgram { code: string; name: string }

/** The body both sandboxes run: every program in its own function scope, then the driver; returns a JSON string. */
export function sandboxSource(programs: SandboxProgram[], driver: string): string {
  const loads = programs.map((p) => `__fns.push((function(){\n${p.code}\n;return typeof ${p.name} === 'function' ? ${p.name} : undefined;\n})());`).join('\n');
  return `const __fns = [];\n${loads}\nreturn JSON.stringify((${driver})(__args, __fns));`;
}
