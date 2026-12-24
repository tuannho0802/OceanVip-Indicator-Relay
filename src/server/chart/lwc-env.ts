import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { SvgContext, type SvgCanvasLike } from './svg-canvas'

/**
 * Môi trường "trình duyệt tối thiểu" để chạy TradingView Lightweight Charts™ (Apache-2.0) trong Node, không cần Chrome/Edge.
 *
 * - Thư viện chạy trong một `vm` context riêng (window/document giả chỉ sống trong context đó, không lộ ra biến toàn cục của Server).
 * - DOM giả chỉ có những gì Lightweight Charts gọi: tạo phần tử, gắn con, style, thuộc tính, sự kiện (không bao giờ bắn), kích thước
 *   tính từ tùy chọn width/height của chart (không cần bố cục).
 * - canvas.getContext('2d') trả SvgContext: mọi nét vẽ thành SVG; chart.takeScreenshot() ghép các lớp thành một SVG.
 * - requestAnimationFrame chỉ xếp hàng; flush() chạy hàng đợi (vẽ đồng bộ, xác định, không phụ thuộc đồng hồ).
 *
 * Tệp thư viện: dist/assets/lightweight-charts.js (scripts/build.mjs chép từ node_modules) hoặc node_modules khi chạy từ mã nguồn.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
/** Bản standalone (IIFE gắn window.LightweightCharts) trong gói npm; gói chỉ xuất package.json nên tìm theo thư mục gói. */
export const LWC_FILE = path.join('dist', 'lightweight-charts.standalone.production.js')

export function lwcPath(): string | null {
  for (const p of [path.join(here, 'assets', 'lightweight-charts.js'), path.join(here, '..', 'assets', 'lightweight-charts.js')]) if (existsSync(p)) return p
  try {
    const p = path.join(path.dirname(createRequire(import.meta.url).resolve('lightweight-charts/package.json')), LWC_FILE)
    return existsSync(p) ? p : null
  } catch {
    return null
  }
}

let lwcSource: string | null = null
function source(): string {
  if (lwcSource === null) {
    const p = lwcPath()
    if (!p) throw new Error('thiếu thư viện lightweight-charts.js (bộ cài hỏng: cài lại bản mới)')
    lwcSource = readFileSync(p, 'utf8')
  }
  return lwcSource
}
let script: vm.Script | null = null

const NAMED: Record<string, string> = { white: 'rgb(255, 255, 255)', black: 'rgb(0, 0, 0)', transparent: 'rgba(0, 0, 0, 0)', red: 'rgb(255, 0, 0)', green: 'rgb(0, 128, 0)', blue: 'rgb(0, 0, 255)' }

/** Đổi màu CSS (#hex, rgb(), rgba(), vài tên) thành dạng getComputedStyle trả (Lightweight Charts đọc màu theo cách này). */
export function cssColor(input: string): string {
  const c = String(input).trim().toLowerCase()
  let m = /^#([0-9a-f]{3,8})$/.exec(c)
  if (m) {
    let h = m[1] as string
    if (h.length <= 4) h = [...h].map((x) => x + x).join('')
    const v = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    return a < 1 ? `rgba(${v.join(', ')}, ${Math.round(a * 1000) / 1000})` : `rgb(${v.join(', ')})`
  }
  m = /^rgba?\(([^)]+)\)$/.exec(c)
  if (m) {
    const p = (m[1] as string).split(/[\s,/]+/).filter(Boolean).map(Number)
    return p.length > 3 && (p[3] as number) < 1 ? `rgba(${p[0]}, ${p[1]}, ${p[2]}, ${p[3]})` : `rgb(${p[0]}, ${p[1]}, ${p[2]})`
  }
  return NAMED[c] ?? ''
}

type Props = Record<string, unknown>

function styleObj(): Props {
  const p: Record<string, string> = {}
  const api = {
    setProperty: (k: string, v: string) => {
      p[k] = String(v)
    },
    removeProperty: (k: string) => {
      delete p[k]
    },
    getPropertyValue: (k: string) => p[k] ?? '',
  }
  return new Proxy(api as Props, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === 'string' ? (p[k] ?? '') : undefined),
    set: (_t, k, v) => {
      if (typeof k === 'string') p[k] = String(v)
      return true
    },
  })
}

class FakeNode {
  tagName: string
  nodeName: string
  nodeType = 1
  childNodes: FakeNode[] = []
  parentNode: FakeNode | null = null
  style = styleObj()
  attributes: Record<string, string> = {}
  classList = { add() {}, remove() {}, contains: () => false, toggle() {} }
  dataset: Record<string, string> = {}
  private html = ''
  private text = ''
  constructor(
    tag: string,
    readonly ownerDocument: unknown,
  ) {
    this.tagName = tag.toUpperCase()
    this.nodeName = this.tagName
  }
  get children(): FakeNode[] {
    return this.childNodes
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }
  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }
  get parentElement(): FakeNode | null {
    return this.parentNode
  }
  appendChild<T extends FakeNode>(c: T): T {
    c.parentNode?.removeChild(c)
    this.childNodes.push(c)
    c.parentNode = this
    return c
  }
  insertBefore<T extends FakeNode>(c: T, ref: FakeNode | null): T {
    c.parentNode?.removeChild(c)
    const i = ref ? this.childNodes.indexOf(ref) : -1
    if (i < 0) this.childNodes.push(c)
    else this.childNodes.splice(i, 0, c)
    c.parentNode = this
    return c
  }
  removeChild<T extends FakeNode>(c: T): T {
    const i = this.childNodes.indexOf(c)
    if (i >= 0) this.childNodes.splice(i, 1)
    c.parentNode = null
    return c
  }
  remove(): void {
    this.parentNode?.removeChild(this)
  }
  replaceChildren(...c: FakeNode[]): void {
    for (const x of this.childNodes) x.parentNode = null
    this.childNodes = []
    for (const x of c) this.appendChild(x)
  }
  setAttribute(k: string, v: unknown): void {
    this.attributes[k] = String(v)
  }
  getAttribute(k: string): string | null {
    return this.attributes[k] ?? null
  }
  removeAttribute(k: string): void {
    delete this.attributes[k]
  }
  hasAttribute(k: string): boolean {
    return k in this.attributes
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  dispatchEvent(): boolean {
    return true
  }
  getClientRects(): unknown[] {
    return []
  }
  getBoundingClientRect(): Record<string, number> {
    return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }
  get clientWidth(): number {
    return 0
  }
  get clientHeight(): number {
    return 0
  }
  set innerHTML(v: string) {
    this.html = String(v)
    this.childNodes = []
  }
  get innerHTML(): string {
    return this.html
  }
  set textContent(v: string) {
    this.text = String(v)
  }
  get textContent(): string {
    return this.text
  }
  contains(n: FakeNode | null): boolean {
    for (let x = n; x; x = x.parentNode) if (x === this) return true
    return false
  }
  focus(): void {}
  blur(): void {}
}

class FakeCanvas extends FakeNode implements SvgCanvasLike {
  width = 300
  height = 150
  __svg: SvgContext | null = null
  getContext(kind: string): SvgContext | null {
    if (kind !== '2d') return null
    if (!this.__svg) this.__svg = new SvgContext(this)
    return this.__svg
  }
}

/** Kiểu tối thiểu của thư viện Lightweight Charts mà mã vẽ dùng (tránh kéo cả typings vào bản gom). */
export type Lwc = {
  createChart(el: unknown, opts: Props): LwcChart
  CandlestickSeries: unknown
  LineSeries: unknown
}
export type LwcSeries = {
  setData(d: unknown[]): void
  createPriceLine(o: Props): unknown
  attachPrimitive(p: unknown): void
  priceToCoordinate(p: number): number | null
  coordinateToPrice(y: number): number | null
  applyOptions(o: Props): void
}
export type LwcChart = {
  addSeries(kind: unknown, o?: Props): LwcSeries
  timeScale(): { timeToCoordinate(t: number): number | null; logicalToCoordinate(l: number): number | null; setVisibleLogicalRange(r: { from: number; to: number }): void; fitContent(): void; width(): number; height(): number }
  priceScale(id: string): { width(): number }
  takeScreenshot(): FakeCanvas
  remove(): void
}

/** Một phiên vẽ: context riêng + thư viện đã nạp. Dùng xong gọi chart.remove(). */
export function lwcSession(dpr = 1): { L: Lwc; container: unknown; flush: () => void } {
  const raf: ((t: number) => void)[] = []
  const doc: Props = {}
  const make = (tag: string): FakeNode => (tag.toLowerCase() === 'canvas' ? new FakeCanvas('canvas', doc) : new FakeNode(tag, doc))
  Object.assign(doc, {
    createElement: make,
    createElementNS: (_ns: string, tag: string) => make(tag),
    createTextNode: () => make('#text'),
    addEventListener() {},
    removeEventListener() {},
    hasFocus: () => false,
  })
  doc.body = make('body')
  doc.documentElement = make('html')
  const mq = { matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }
  const win: Props = {
    devicePixelRatio: dpr,
    document: doc,
    navigator: { userAgent: 'OceanRelay', platform: '', maxTouchPoints: 0, language: 'en', userAgentData: undefined },
    matchMedia: () => mq,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (cb: (t: number) => void) => raf.push(cb),
    cancelAnimationFrame() {},
    getComputedStyle: (el: FakeNode) => ({ color: cssColor(String((el?.style as Props)?.color ?? '')), getPropertyValue: (k: string) => String((el?.style as Props)?.[k] ?? '') }),
    performance: { now: () => performance.now() },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    HTMLElement: FakeNode,
    HTMLCanvasElement: FakeCanvas,
    location: { href: '' },
  }
  win.window = win
  win.self = win
  doc.defaultView = win
  const ctx = vm.createContext(win)
  if (!script) script = new vm.Script(source(), { filename: 'lightweight-charts.js' })
  script.runInContext(ctx)
  const L = (win as { LightweightCharts?: Lwc }).LightweightCharts
  if (!L) throw new Error('không nạp được Lightweight Charts')
  const container = make('div')
  ;(doc.body as FakeNode).appendChild(container)
  const flush = () => {
    for (let n = 0; raf.length > 0 && n < 50; n++) for (const cb of raf.splice(0)) cb(performance.now())
  }
  return { L, container, flush }
}
