import { pool } from '../apps/api/src/db';
import { migrate } from './migrations';

try { await migrate(pool); }
finally { await pool.end(); }
