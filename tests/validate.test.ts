import { describe, it, expect } from 'vitest';
import { isValidCommand, isAllowedTarget } from '../src/security/validate';

describe('IPC validation', () => {
  it('rejects empty / too-long / control-char commands', () => {
    expect(isValidCommand('')).toBe(false);
    expect(isValidCommand('ab')).toBe(false);
    expect(isValidCommand('x'.repeat(2001))).toBe(false);
    expect(isValidCommand('scan\x00localhost')).toBe(false);
    expect(isValidCommand('Pindai localhost')).toBe(true);
  });

  it('allows localhost and private targets', () => {
    expect(isAllowedTarget('localhost')).toBe(true);
    expect(isAllowedTarget('192.168.1.10')).toBe(true);
    expect(isAllowedTarget('')).toBe(false);
  });
});
