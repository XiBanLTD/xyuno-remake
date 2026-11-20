// The isolated history preview runs analytics only. Its archived jobs must stay idle.
import { Database } from '../data/database.js';
import { startDashboardRefresh } from './dashboard-refresh.js';

const url = process.env.CLIENT_DATABASE_URL;
if (!url) throw new Error('Preview database is required');
const db = new Database(url, process.env.XINYUZHOU_SCHEMA || 'webapp2');
const stop = startDashboardRefresh(db);
const close = async () => { await stop(); await db.close(); };
process.once('SIGINT', close);
process.once('SIGTERM', close);
