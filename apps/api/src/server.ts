import { buildApp } from './app.ts';
import { config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { startWorker } from './automation/engine.ts';
import { startMonitor } from './lib/monitor.ts';

const app = await buildApp();
const log = {
  info: (m: string) => app.log.info(m),
  error: (e: unknown, m: string) => app.log.error({ err: e }, m),
  fatal: (m: string) => app.log.fatal(m),
};
// The process ends after this (and Docker or systemd starts it again); without it the reason would not be in the log's format.
process.on('uncaughtExceptionMonitor', (err) => app.log.fatal({ err }, 'crashed'));
await migrate(log.info);
await app.listen({ port: config.port, host: config.host });
// Background jobs run inline by default (single-process deploys). Set INLINE_WORKER=false and run `npm run worker` to split them out.
const stopWorker = process.env.INLINE_WORKER === 'false' ? async () => {} : startWorker(log);
const stopMonitor = startMonitor(log);
const shutdown = async () => { stopMonitor(); await Promise.all([stopWorker(), app.close()]); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
