import { readFile, readdir } from 'node:fs/promises';
import type { Pool } from 'pg';

export async function migrate(pool: Pool) {
  await pool.query('create table if not exists public.leadforge_migrations (name text primary key, applied_at timestamptz default now())');
  for (const name of (await readdir('supabase/migrations')).filter(name => name.endsWith('.sql')).sort()) {
    const db = await pool.connect();
    try {
      await db.query('begin');
      await db.query('lock table public.leadforge_migrations in exclusive mode');
      if (!(await db.query('select 1 from public.leadforge_migrations where name=$1',[name])).rowCount) {
        await db.query(await readFile('supabase/migrations/'+name,'utf8'));
        await db.query('insert into public.leadforge_migrations(name) values($1)',[name]);
        console.log('Applied', name);
      }
      await db.query('commit');
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally { db.release(); }
  }
}
