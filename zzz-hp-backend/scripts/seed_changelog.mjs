import pool from '../src/config/db.js'
import { getSeedRows } from './changelog-rows.mjs'

const entries = getSeedRows()
if (new Set(entries.map(row => row.version)).size !== entries.length) throw new Error('重复的更新日志版本')
if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify({ dryRun: true, entries }, null, 2))
} else {
  const conn = await pool.getConnection()
  try {
    await conn.query(`
CREATE TABLE IF NOT EXISTS changelog (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  version VARCHAR(32) NOT NULL,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_changelog_published (published_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
`)
    await conn.beginTransaction()
    let changed = 0
    for (const row of entries) {
      const [existing] = await conn.query(
        'SELECT id, title, content, CAST(published_at AS CHAR) AS published_at FROM changelog WHERE version = ? FOR UPDATE',
        [row.version],
      )
      if (existing.length === 1 && ['title', 'content', 'published_at'].every(k => existing[0][k] === row[k])) continue
      if (existing.length) await conn.query('DELETE FROM changelog WHERE version = ?', [row.version])
      await conn.query('INSERT INTO changelog SET ?', [row])
      changed++
    }
    await conn.commit()
    console.log({ total: entries.length, changed })
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
    await pool.end()
  }
}
