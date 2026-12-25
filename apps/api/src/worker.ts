import { startWorker } from './automation/engine.ts';
import { migrate } from './db/migrate.ts';
import { startMonitor } from './lib/monitor.ts';

const line = (level: string, m: string) => console.log(new Date().toISOString(), level, m);
const log = {
  info: (m: string) => line('info', m),
  error: (e: unknown, m: string) => line('error', `${m}: ${e instanceof Error ? e.stack : String(e)}`),
  fatal: (m: string) => line('fatal', m),
};
await migrate(log.info);
const stopWorker = startWorker(log), stopMonitor = startMonitor(log);
log.info('worker started');
const shutdown = async () => { stopMonitor(); await stopWorker(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
