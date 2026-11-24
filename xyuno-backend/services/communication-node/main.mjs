import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { Channel, Controller } from './controller.mjs'
import { Transport } from './transport.mjs'
import { requireValue } from './config.mjs'

const config = JSON.parse(fs.readFileSync(process.argv[2],'utf8'))
requireValue(['client','business'].includes(config.service) && Object.keys(config.listeners).length,'unenrolled service or no listeners')
const channel = new Channel(config)
const transport = new Transport(config)
await transport.start()
try {
  const controller = new Controller(config,transport)
  let stopping = false
  process.once('SIGTERM',()=>{ stopping = true })
  process.once('SIGINT',()=>{ stopping = true })
  while(!stopping) {
    await channel.poll(controller)
    if(!stopping) await wait(2000)
  }
} finally { await transport.close() }
