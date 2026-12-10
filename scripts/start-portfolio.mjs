import { spawn } from 'node:child_process';

const {
  LEADFORGE_API_DATABASE_URL: apiDatabase,
  LEADFORGE_WORKER_DATABASE_URL: workerDatabase,
  DATABASE_URL: _database,
  ...shared
} = process.env;
if (shared.HOSTED_DEMO !== 'true' || shared.PUBLIC_DEMO !== 'true' || !shared.REDIS_URL ||
    !apiDatabase || !workerDatabase || apiDatabase === workerDatabase) {
  throw new Error('The portfolio runtime requires public demo mode, private Redis, and separate API and worker database URLs.');
}

const services = [
  { name: 'api', file: 'dist/portfolio/api.mjs', database: apiDatabase },
  { name: 'worker', file: 'dist/portfolio/worker.mjs', database: workerDatabase },
];
const running = new Set();
let stopping = false;
let deadline;

function shutdown(failed) {
  if (failed) process.exitCode = 1;
  if (stopping) return;
  stopping = true;
  for (const child of running) child.kill('SIGTERM');
  deadline = setTimeout(() => {
    for (const child of running) child.kill('SIGKILL');
  }, 27_000).unref();
}

process.once('SIGTERM', () => shutdown(false));
process.once('SIGINT', () => shutdown(false));
for (const service of services) {
  const child = spawn(process.execPath, ['--max-old-space-size=160', '--enable-source-maps', service.file], {
    stdio: 'inherit',
    env: { ...shared, DATABASE_URL: service.database, PORTFOLIO_COLOCATED: 'true' },
  });
  running.add(child);
  child.once('error', () => {
    console.error(JSON.stringify({ event: 'portfolio_child_spawn_failed', service: service.name }));
    shutdown(true);
  });
  child.once('close', (code, signal) => {
    running.delete(child);
    if (!stopping) {
      console.error(JSON.stringify({ event: 'portfolio_child_exited', service: service.name, code, signal }));
      shutdown(true);
    }
    if (!running.size) clearTimeout(deadline);
  });
}
