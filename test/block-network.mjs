import { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'

Socket.prototype.connect = function () {
  throw new Error('Offline test attempted a socket connection')
}
globalThis.fetch = async () => {
  throw new Error('Offline test attempted fetch')
}
// Apply the same guard before modules load in CLI subprocesses.
process.env.NODE_OPTIONS = [
  process.env.NODE_OPTIONS,
  '--import',
  JSON.stringify(fileURLToPath(import.meta.url)),
]
  .filter(Boolean)
  .join(' ')
