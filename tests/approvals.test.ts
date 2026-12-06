import { describe, it, expect } from 'vitest';
import { ApprovalStore } from '../electron/mcp/approvals';

const ARGS = { target: 'localhost', ports: '1-1024', serviceScan: true };

describe('ApprovalStore — single-use bound tokens', () => {
  it('verifies a fresh token once, then refuses reuse', () => {
    const store = new ApprovalStore();
    const token = store.issue('run_nmap', 'localhost', ARGS);
    expect(store.verify(token, 'run_nmap', 'localhost', ARGS)).toBe(true);
    expect(store.verify(token, 'run_nmap', 'localhost', ARGS)).toBe(false);
  });

  it('refuses a token bound to a different target or args', () => {
    const store = new ApprovalStore();
    const token = store.issue('run_nmap', 'localhost', ARGS);
    expect(store.verify(token, 'run_nmap', 'example.com', ARGS)).toBe(false);
    expect(store.verify(token, 'run_nmap', 'localhost', { ...ARGS, ports: '80' })).toBe(false);
    expect(store.verify(token, 'run_nmap', 'localhost', ARGS)).toBe(true);
  });

  it('refuses unknown tokens and expired tokens', () => {
    const store = new ApprovalStore();
    expect(store.verify('tidak-ada-token', 'run_nmap', 'localhost', ARGS)).toBe(false);
    const expired = store.issue('run_nmap', 'localhost', ARGS, -1);
    expect(store.verify(expired, 'run_nmap', 'localhost', ARGS)).toBe(false);
  });

  it('issues distinct tokens', () => {
    const store = new ApprovalStore();
    expect(store.issue('run_nmap', 'localhost', ARGS)).not.toBe(store.issue('run_nmap', 'localhost', ARGS));
  });
});
