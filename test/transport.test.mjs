import assert from 'node:assert/strict'
import { createServer, createConnection } from 'node:net'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('本机通道完整送达资料字节',{timeout:3000},async t=>{
  const sample=await readFile(new URL('../data/inputs.json',import.meta.url))
  const server=createServer(socket=>{
    socket.write(sample.subarray(0,23))
    socket.end(sample.subarray(23))
  })
  t.after(()=>server.close())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const socket=createConnection(server.address().port,'127.0.0.1')
  t.after(()=>socket.destroy())
  const pieces=[]
  for await(const chunk of socket) pieces.push(chunk)
  assert.deepEqual(Buffer.concat(pieces),sample)
})
