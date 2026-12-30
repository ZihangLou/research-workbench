import { createReader } from '../obsidian/shared/core/reader.ts'
import { buildSnapshot } from '../obsidian/shared/core/project.ts'
import { exportHTML } from '../obsidian/shared/export.ts'
import assert from 'node:assert/strict'
const reader = createReader(process.argv[2])
const snapshot = buildSnapshot(reader)
const html = exportHTML(snapshot)
const data = JSON.parse(html.match(/<script id="snapshot" type="application\/json">([\s\S]+?)<\/script>/)[1])
assert.deepEqual(data,JSON.parse(JSON.stringify(snapshot)))
reader.verify()
process.stdout.write(JSON.stringify(data))
