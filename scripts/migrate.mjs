import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import mysql from 'mysql2/promise';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required to run database migrations`);
  return value;
}

const database = required('DB_NAME');
const connection = await mysql.createConnection({
  host: required('DB_HOST'),
  port: Number(process.env.DB_PORT ?? 3306),
  user: required('DB_USER'),
  password: required('DB_PASSWORD'),
  database,
  multipleStatements: true, // Trusted, checked-in SQL only.
});

const lock = 'orderflow:' + createHash('sha256').update(database).digest('hex').slice(0, 48);
let locked = false;
try {
  const [[result]] = await connection.execute('SELECT GET_LOCK(?, 30) AS acquired', [lock]);
  if (result.acquired !== 1) throw new Error('Could not acquire migration lock');
  locked = true;
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(255) NOT NULL PRIMARY KEY,
    checksum CHAR(64) NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);

  const folder = new URL('../database/', import.meta.url);
  const files = (await readdir(folder)).filter(name => /^\d{3,}_.*\.sql$/.test(name)).sort();
  const [applied] = await connection.query('SELECT version, checksum FROM schema_migrations');
  const known = new Map(applied.map(row => [row.version, row.checksum]));
  const migrations = [];
  const prefixes = new Set();
  for (const name of files) {
    const prefix = name.split('_')[0];
    if (prefixes.has(prefix)) throw new Error('Duplicate migration number: ' + prefix);
    prefixes.add(prefix);
    const sql = await readFile(new URL(name, folder), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (known.has(name) && known.get(name) !== checksum) {
      throw new Error('Applied migration was edited: ' + name);
    }
    migrations.push({ name, sql, checksum });
  }
  for (const name of known.keys()) {
    if (!files.includes(name)) throw new Error('Applied migration missing: ' + name);
  }
  const lastApplied = [...known.keys()].sort().at(-1);
  for (const migration of migrations) {
    if (known.has(migration.name)) continue;
    if (lastApplied && migration.name < lastApplied) {
      throw new Error('Out-of-order migration: ' + migration.name);
    }
  }
  for (const { name, sql, checksum } of migrations) {
    if (known.has(name)) continue;
    // MySQL DDL commits implicitly. SQL migrations must be restart-safe.
    await connection.query(sql);
    await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)',
      [name, checksum]);
    console.log('Applied migration ' + name);
  }
  console.log('Database schema ready');
} finally {
  try {
    if (locked) await connection.execute('SELECT RELEASE_LOCK(?)', [lock]);
  } finally {
    await connection.end();
  }
}
