import { execFileSync } from 'node:child_process';

// Opens `count` servers on port 0 at once, so the ports are distinct, prints them and closes them again.
const PICK = `
const net = require('node:net');
const count = Number(process.argv[1]);
const servers = [];
const next = () => {
  if (servers.length < count) return servers.push(net.createServer().listen(0, '127.0.0.1', next));
  process.stdout.write(servers.map((s) => s.address().port).join(' '));
  for (const s of servers) s.close();
};
next();`;

/**
 * Free loopback ports for a Playwright config, so several people can run suites at once.
 *
 * Playwright loads a config in the runner and again in each worker. The first load chooses the ports and
 * stores them in `process.env[name]`; the workers inherit that, so every process agrees on the same ports.
 * Setting the variable yourself ("<port> <port>") pins them.
 */
export function freePorts(name: string, count: number): number[] {
  process.env[name] ||= execFileSync(process.execPath, ['-e', PICK, String(count)]).toString().trim();
  const ports = process.env[name]!.trim().split(/\s+/).map(Number);
  if (ports.length !== count || ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
    throw new Error(`${name} must hold ${count} port number${count === 1 ? '' : 's'} separated by spaces.`);
  }
  return ports;
}
