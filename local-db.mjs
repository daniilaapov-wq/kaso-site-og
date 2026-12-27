import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'

// Synchronous savepoints keep D1 batches atomic, including inside a test transaction.
function atomic(db, fn) {
  db.exec('SAVEPOINT kaso_batch')
  try {
    const result = fn()
    db.exec('RELEASE kaso_batch')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO kaso_batch; RELEASE kaso_batch')
    throw error
  }
}

export function openLocalDatabase(filename) {
  const db = new DatabaseSync(filename)
  const migrations = readdirSync('drizzle').filter(name => /^\d+_.*\.sql$/.test(name)).sort()
  atomic(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)')
    const applied = db.prepare('SELECT 1 FROM local_migrations WHERE name=?')
    const record = db.prepare('INSERT INTO local_migrations VALUES (?)')
    for (const name of migrations) {
      if (applied.get(name)) continue
      db.exec(readFileSync('drizzle/' + name, 'utf8'))
      record.run(name)
    }
  })

  // Only the subset of the D1 API used by this Worker.
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          const stmt = db.prepare(sql)
          return {
            first: () => stmt.get(...args) ?? null,
            all: () => ({ results: stmt.all(...args) }),
            run: () => ({ meta: stmt.run(...args) })
          }
        }
      }
    },
    batch: statements => atomic(db, () => statements.map(stmt => stmt.run()))
  }
  return { db, DB }
}
