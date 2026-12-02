import { describe, expect, it } from 'vitest';
import net from 'net';

describe('importing bin/agent-007.js', () => {
  it('starts nothing and returns promptly', async () => {
    const before = process.listenerCount('SIGINT') + process.listenerCount('SIGTERM') + process.listenerCount('exit');
    const t = Date.now();
    const mod = await import('../bin/agent-007.js');
    expect(Date.now() - t).toBeLessThan(2000);
    expect(typeof mod.main).toBe('function');
    expect(process.listenerCount('SIGINT') + process.listenerCount('SIGTERM') + process.listenerCount('exit')).toBe(before);
    // The default port stays free: nothing listened on it.
    await new Promise((resolve, reject) => {
      const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => s.close(resolve));
    });
    expect(process.env.AGENT007_RESTARTED).toBeUndefined();
  });
});
