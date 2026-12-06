/**
 * Input validation for everything arriving from the renderer over IPC.
 * The renderer is untrusted by design (it renders web content) — every
 * value is re-checked here in the main process before use.
 */

export function isValidCommand(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    input.trim().length >= 3 &&
    input.trim().length <= 2000 &&
    // No control characters (except normal whitespace).
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input)
  );
}

/** Phase 1 scope guard: only targets the Boss explicitly owns / is testing. */
export function isAllowedTarget(target: string): boolean {
  const t = target.trim().toLowerCase();
  if (!t) return false;
  // localhost / private ranges + explicit domains only. Public scanning
  // without a bug-bounty scope is out of scope for this tool.
  if (t === 'localhost' || t.startsWith('127.') || t.startsWith('192.168.') || t.startsWith('10.') || t.startsWith('172.16.')) return true;
  // A bare hostname the Boss typed — full scope checking (bug-bounty
  // program scope file) lands in Phase 3 with the MCP tools.
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(t);
}
