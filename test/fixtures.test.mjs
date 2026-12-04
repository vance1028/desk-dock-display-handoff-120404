import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bytes = name => readFile(new URL('../assets/' + name, import.meta.url))
test('资料包含相应设备状态与组合边界',async () => {
  const d=JSON.parse(await readFile(new URL('../data/inputs.json',import.meta.url),'utf8'))
  const l=await bytes(d.displays[0].edid), r=await bytes(d.displays[1].edid)
  for(const a of [l,r]){
   assert.equal(a.length,128)
   assert.equal(a.reduce((n,x)=>n+x,0)%256,0)
   assert.equal(a.readUInt32LE(12),0)
  }
  assert.equal(l.readUInt16LE(10),r.readUInt16LE(10))
  assert.notEqual(l.readUInt16LE(54),r.readUInt16LE(54))
  assert(d.modeCost[1].cost*2>d.docks[1].limit)
  assert(d.events[2].at>d.events[1].at)
})
