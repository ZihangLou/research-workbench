import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import fixtures from './fixture.cjs'
import { buildSnapshot } from '../shared/core/project.ts'
import { createReader } from '../shared/core/reader.ts'
import { exportHTML,signature } from '../shared/export.ts'

test('local inputs read, export and round-trip with no profile',t=>{
  const io=createReader(fixtures.makeSnapshotFixture(t))
  const data=buildSnapshot(io)
  const html=exportHTML(data)
  assert.ok(html.startsWith(signature))
  assert.equal(io.verify(),8)
  assert.deepEqual(data.warnings,[])
  assert.equal(data.stats.experiments,2)
  assert.equal(data.stats.specs,2)
  assert.equal(data.stats.legacy,1)
  assert.equal(data.stats.events,4)
  assert.equal(data.stats.pass,0)
  assert.equal(data.stats.charts,0)
  assert.equal(data.stats.corrections,1)
  assert.deepEqual(JSON.parse(html.split('type="application/json">')[1].split('</script>')[0]),JSON.parse(JSON.stringify(data)))
  assert.doesNotMatch(html,/%%[a-z]+%%|<script[^>]+src=|<link[^>]+href=["']https?:/i)
  assert.match(html,/connect-src 'none'/)
  assert.doesNotThrow(()=>new Script(html.split('<script>')[1].split('</script>')[0]))
})
test('project-controlled strings cannot terminate the data script or add markup',t=>{
  const hostile='</script><script>alert(7)</script><img onerror=alert(8)> %%name%% $&'
  const io=createReader(fixtures.makeSnapshotFixture(t))
  const data=buildSnapshot(io,{name:hostile,subtitle:hostile})
  data.rows[0].title=hostile
  const html=exportHTML(data)
  assert.equal((html.match(/<script[ >]/g)||[]).length,2)
  assert.ok(!html.includes('<img onerror'))
  assert.equal(JSON.parse(html.split('type="application/json">')[1].split('</script>')[0]).rows[0].title,hostile)
})

