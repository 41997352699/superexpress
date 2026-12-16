import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      allowExitOnIdle: true,
    });

    global._postgresPool.on('error', (err: NodeJS.ErrnoException & { code?: string }) => {
      const msg = String(err?.message || err || 'Unknown pool error');
      const code = String(err?.code || '');
      const isTransientIdleDisconnect =
        msg.includes('Connection terminated') ||
        msg.includes('terminating connection') ||
        code === 'ECONNRESET' ||
        code === 'EPIPE' ||
        code === 'ETIMEDOUT' ||
        code === '57P01' ||
        code === '57P02' ||
        code === '57P03' ||
        code === '08006' ||
        code === '08003';

      if (isTransientIdleDisconnect) {
        console.warn(`[SQL Pool] Idle client recycled after disconnect (${code || msg})`);
        return;
      }
      console.error(`[SQL Pool] Client error (${code || 'unknown'}): ${msg}`);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
