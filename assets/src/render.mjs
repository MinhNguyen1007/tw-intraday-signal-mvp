// Takes the pictures of README.md from the .svg files in this folder, at double size:
//   node assets/src/render.mjs "path of Chrome, Edge or Brave"
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const here = import.meta.dirname
const profile = mkdtempSync(join(tmpdir(), 'render-')) // not the profile of the reader
const pause = () => new Promise((done) => setTimeout(done, 100))
const browser = spawn(process.argv[2], ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run'])
const stopped = new Promise((done) => browser.once('exit', done))
setTimeout(() => browser.kill(), 60_000).unref()

const portFile = join(profile, 'DevToolsActivePort')
while (!existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n')) await pause()
const [port] = readFileSync(portFile, 'utf8').split('\n')

for (const name of readdirSync(here).filter((file) => file.endsWith('.svg'))) {
  const svg = readFileSync(join(here, name), 'utf8')
  const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg).map(Number)
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((done) => (socket.onopen = done))
  let id = 0
  const send = (method, params) =>
    new Promise((done) => {
      const mine = ++id
      socket.addEventListener('message', ({ data }) => JSON.parse(data).id === mine && done(JSON.parse(data).result))
      socket.send(JSON.stringify({ id: mine, method, params }))
    })
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }) // around the corners
  await send('Runtime.evaluate', { expression: `document.body.style.margin = 0; document.body.innerHTML = ${JSON.stringify(svg)}` })
  await pause()
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(here, '..', name.replace('.svg', '.png')), Buffer.from(data, 'base64'))
  console.log(`${name}: ${width * 2} x ${height * 2}`)
}

browser.kill()
await stopped
rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
