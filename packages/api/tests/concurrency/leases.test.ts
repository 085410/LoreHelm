import path from 'node:path';
import { execFileSync } from 'node:child_process';

test.each(['memory', 'redis'])(
  '20 request burst respects a two-request limit with %s storage and releases tickets once',
  (storage) => {
    const output = execFileSync(process.execPath, [path.join(__dirname, 'leases.cjs'), storage], {
      encoding: 'utf8',
      timeout: 60000,
    });
    expect(output).toContain('VERIFIED');
  },
  65000,
);
