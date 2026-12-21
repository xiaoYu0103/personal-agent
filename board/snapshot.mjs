// Runs as the memory owner. Only the curated read model crosses into the web service.
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync, renameSync } from 'node:fs'
import { Library } from '../dist/library.js'
import { facts } from '../dist/history.js'
import { Budget } from '../dist/reflection.js'
const db = new DatabaseSync('state/runtime.sqlite', { readOnly: true })
db.exec('PRAGMA busy_timeout=3000; BEGIN')
const lib = new Library('brain')
if (lib.errors.length) throw Error('Cannot read published memory')
const rows = db
  .prepare(
    'SELECT i.id,i.recorded,i.payload,h.id AS held,b.status FROM inbox i LEFT JOIN batches b ON b.id=i.batch LEFT JOIN held h ON h.id=i.id',
  )
  .all()
const pending = rows.filter((r) => !r.status || r.status === 'draft' || r.status === 'publishing')
const meta = new Map(rows.map((r) => [r.id, r]))
const events = facts(
  lib,
  pending.map((r) => JSON.parse(r.payload)),
  false,
)
  .filter((r) => r.position !== 'superseded')
  .map(({ id, title, tag, text, date, status }) => {
    const row = meta.get(id)
    return {
      title,
      tag,
      text,
      date,
      recorded: row?.recorded,
      state: status === 'pending' && (row?.held || row?.status === 'draft') ? 'review' : status,
    }
  })
  .sort((a, b) => (b.recorded || b.date).localeCompare(a.recorded || a.date))
const batches = db
  .prepare(
    'SELECT created,status,json_array_length(members) AS size FROM batches ORDER BY rowid DESC LIMIT 10',
  )
  .all()
const budget = new Budget(db).report()
db.close()
const output = '/run/brain-export/view.json'
writeFileSync(output + '.new', JSON.stringify({ at: Date.now(), events, batches, budget }), {
  mode: 0o640,
})
renameSync(output + '.new', output)
