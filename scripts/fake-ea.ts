// Giả lập EA khi chưa có MT5: gửi ping tới Gateway và in tín hiệu nhận được. Chạy: pnpm fake-ea
// OCEAN_FAKE_FAST_MS=250 (mặc định) = hỏi nhanh /v1/poll như EA mới (0 = tắt, chỉ ping đầy đủ như EA cũ).
import { DEFAULT_GW_PORT } from '../src/shared/defaults'
const gw = process.env.OCEAN_GATEWAY ?? `http://127.0.0.1:${DEFAULT_GW_PORT}`
const fastMs = Number(process.env.OCEAN_FAKE_FAST_MS ?? 250)
const acks: string[] = []
const seen = new Set<string>()
const ident = ['login=900001', 'server=Demo-Server']

const handle = (text: string, via: string) => {
  for (const line of text.split('\n').slice(1)) {
    if (line.startsWith('F|')) continue
    const id = line.split('|')[1]
    if (id && /^\d+$/.test(id)) {
      if (!seen.has(id)) console.log(`nhận (${via}):`, line)
      seen.add(id)
      acks.push(`${id}:received`)
    }
  }
}

const full = async () => {
  const body = [
    ...ident, 'bal=10000', 'eq=10012.5', 'mg=120', 'fm=9892.5', 'ver=0.7.0-fake',
    'pos=555001,XAUUSD,buy,0.10,4100.00,4092.00,4116.00,12.50',
    `acks=${acks.splice(0).join(',')}`,
  ].join('\n')
  try {
    const r = await fetch(`${gw}/v1/ping`, { method: 'POST', body })
    handle(await r.text(), 'ping')
  } catch (e) {
    console.log('Gateway chưa chạy:', (e as Error).message)
  }
}

let polling = false
const poll = async () => {
  if (polling) return
  polling = true
  const sent = acks.splice(0)
  try {
    const r = await fetch(`${gw}/v1/poll`, { method: 'POST', body: [...ident, `acks=${sent.join(',')}`].join('\n'), signal: AbortSignal.timeout(500) })
    if (r.status === 404) console.log('Gateway chưa hỗ trợ /v1/poll (bản cũ)')
    const text = await r.text()
    if (text.startsWith('OK\nF|1')) handle(text, 'poll')
    if (!r.ok) acks.unshift(...sent)
  } catch {
    acks.unshift(...sent)
  } finally {
    polling = false
  }
}

setInterval(full, 5000)
void full()
if (fastMs > 0) setInterval(poll, Math.max(50, fastMs))
