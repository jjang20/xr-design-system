import { execFileSync } from 'node:child_process';
export function appHost() {
  let host = process.env.CONTOUR_APP_HOST;
  if (!host) {
    try { host = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim() + '.local'; }
    catch { host = 'localhost'; }
  }
  host = host.toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host)) throw new Error('CONTOUR_APP_HOST must be a hostname, without protocol or port');
  return host;
}
