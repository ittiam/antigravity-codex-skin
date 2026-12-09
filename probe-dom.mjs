import fs from 'node:fs';
import path from 'node:path';
const devtoolsPath = path.join(process.env.APPDATA, 'Antigravity', 'DevToolsActivePort');
const [port] = fs.readFileSync(devtoolsPath, 'utf8').split('\n').map((s) => s.trim());
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
if (process.argv[2] === '--list') { console.log(JSON.stringify(list.map((t) => ({type: t.type, url: String(t.url).slice(0, 80), title: String(t.title).slice(0, 40)})), null, 1)); process.exit(0); }
const pick = process.argv[3]; // 0-based index into list
const target = pick !== undefined ? list[Number(pick)] : (list.find((t) => t.type === 'page' && !/plugin:\/\//.test(t.url)) || list[0]);
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
if (process.argv[2] === '--shot') {
  const res = await new Promise((resolve) => { id += 1; pending.set(id, resolve); ws.send(JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } })); });
  fs.writeFileSync(process.argv[4] || 'shot.png', Buffer.from(res.result?.data || '', 'base64'));
} else {
  async function evaluate(expr) { const res = await new Promise((resolve) => { id += 1; pending.set(id, resolve); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }); return res.result?.result?.value; }
  console.log(await evaluate(process.argv[2]));
}
ws.close(); process.exit(0);
