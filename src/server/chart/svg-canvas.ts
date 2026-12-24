/**
 * Canvas 2D "ghi lại thành SVG" cho thư viện TradingView Lightweight Charts chạy không cần trình duyệt (ảnh chart vị thế, bản 0.1.7).
 *
 * Lightweight Charts vẽ bằng Canvas 2D. Trên VPS Windows Server 2012 R2 không có Chrome/Edge mới và không nên cài gói canvas native
 * (cần thư viện C++ của Windows). Thay vào đó mỗi lệnh vẽ (fillRect, lineTo, arc, fillText...) được ghi thành phần tử SVG tương đương,
 * rồi resvg (WebAssembly, đã đi kèm bộ cài cho ảnh tổng kết) đổi SVG thành PNG. Chỉ cài những gì Lightweight Charts dùng: đường, hình chữ nhật,
 * cung tròn, chữ, gradient tuyến tính, nét đứt, clip, phép biến đổi tỉ lệ/dời, drawImage giữa các canvas (takeScreenshot ghép các lớp).
 * Không đọc lại điểm ảnh (getImageData trả rỗng): Lightweight Charts không cần.
 */

const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const n2 = (v: number): string => (Math.round(v * 100) / 100).toString()

/** Độ rộng chữ ước lượng theo em của phông Be Vietnam Pro (đủ để Lightweight Charts tính bề rộng trục giá, nhãn). */
const W: Record<string, number> = { '.': 0.3, ',': 0.3, ':': 0.3, ' ': 0.27, '-': 0.4, '−': 0.6, '+': 0.62, '%': 0.86, '/': 0.4, '(': 0.36, ')': 0.36, '·': 0.3 }
export function textWidth(text: string, size: number, bold = false): number {
  let w = 0
  for (const ch of String(text)) {
    if (ch >= '0' && ch <= '9') w += 0.62
    else w += W[ch] ?? (/[A-ZĐ]/.test(ch) ? 0.7 : /[mwMW]/.test(ch) ? 0.88 : /[ilj|!]/.test(ch) ? 0.28 : /[ft]/.test(ch) ? 0.38 : 0.58)
  }
  return w * size * (bold ? 1.06 : 1)
}

type Grad = { __grad: true; addColorStop(o: number, c: string): void; ref(): string }
type State = {
  fillStyle: string | Grad
  strokeStyle: string | Grad
  lineWidth: number
  lineCap: string
  lineJoin: string
  font: string
  textAlign: string
  textBaseline: string
  globalAlpha: number
  t: [number, number, number, number, number, number]
  dash: number[]
  dashOffset: number
  clip: string | null
  gco: string
  imageSmoothingEnabled: boolean
}

let uid = 0
const fresh = (): State => ({
  fillStyle: '#000',
  strokeStyle: '#000',
  lineWidth: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  globalAlpha: 1,
  t: [1, 0, 0, 1, 0, 0],
  dash: [],
  dashOffset: 0,
  clip: null,
  gco: 'source-over',
  imageSmoothingEnabled: true,
})

/** Phần tử canvas giả mà SvgContext vẽ lên (kích thước bitmap như canvas thật). */
export type SvgCanvasLike = { width: number; height: number; __svg?: SvgContext | null }

export class SvgContext {
  out: string[] = []
  defs: string[] = []
  private stack: State[] = []
  private s: State = fresh()
  private path = ''
  private cx = 0
  private cy = 0
  private sx = 0
  private sy = 0
  /** Họ phông ghi vào SVG (phông đi kèm bộ cài). */
  family = 'Be Vietnam Pro'

  constructor(readonly canvas: SvgCanvasLike) {}

  save(): void {
    this.stack.push({ ...this.s, t: [...this.s.t] as State['t'], dash: [...this.s.dash] })
  }
  restore(): void {
    const p = this.stack.pop()
    if (p) this.s = p
  }
  reset(): void {
    this.out = []
    this.defs = []
    this.stack = []
    this.s = fresh()
    this.path = ''
  }

  get fillStyle(): string | Grad {
    return this.s.fillStyle
  }
  set fillStyle(v: string | Grad) {
    this.s.fillStyle = v
  }
  get strokeStyle(): string | Grad {
    return this.s.strokeStyle
  }
  set strokeStyle(v: string | Grad) {
    this.s.strokeStyle = v
  }
  get lineWidth(): number {
    return this.s.lineWidth
  }
  set lineWidth(v: number) {
    if (Number.isFinite(v) && v > 0) this.s.lineWidth = v
  }
  get lineCap(): string {
    return this.s.lineCap
  }
  set lineCap(v: string) {
    this.s.lineCap = v
  }
  get lineJoin(): string {
    return this.s.lineJoin
  }
  set lineJoin(v: string) {
    this.s.lineJoin = v
  }
  get font(): string {
    return this.s.font
  }
  set font(v: string) {
    this.s.font = v
  }
  get textAlign(): string {
    return this.s.textAlign
  }
  set textAlign(v: string) {
    this.s.textAlign = v
  }
  get textBaseline(): string {
    return this.s.textBaseline
  }
  set textBaseline(v: string) {
    this.s.textBaseline = v
  }
  get globalAlpha(): number {
    return this.s.globalAlpha
  }
  set globalAlpha(v: number) {
    if (Number.isFinite(v)) this.s.globalAlpha = Math.min(1, Math.max(0, v))
  }
  get globalCompositeOperation(): string {
    return this.s.gco
  }
  set globalCompositeOperation(v: string) {
    this.s.gco = v
  }
  get lineDashOffset(): number {
    return this.s.dashOffset
  }
  set lineDashOffset(v: number) {
    this.s.dashOffset = v
  }
  get imageSmoothingEnabled(): boolean {
    return this.s.imageSmoothingEnabled
  }
  set imageSmoothingEnabled(v: boolean) {
    this.s.imageSmoothingEnabled = v
  }
  setLineDash(d: number[]): void {
    this.s.dash = Array.isArray(d) ? d.filter((x) => Number.isFinite(x) && x >= 0) : []
  }
  getLineDash(): number[] {
    return [...this.s.dash]
  }

  setTransform(a: number | { a: number; b: number; c: number; d: number; e: number; f: number }, b = 0, c = 0, d = 1, e = 0, f = 0): void {
    if (typeof a === 'object') this.s.t = [a.a, a.b, a.c, a.d, a.e, a.f]
    else this.s.t = [a, b, c, d, e, f]
  }
  resetTransform(): void {
    this.s.t = [1, 0, 0, 1, 0, 0]
  }
  getTransform(): { a: number; b: number; c: number; d: number; e: number; f: number } {
    const [a, b, c, d, e, f] = this.s.t
    return { a, b, c, d, e, f }
  }
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const [A, B, C, D, E, F] = this.s.t
    this.s.t = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F]
  }
  translate(x: number, y: number): void {
    this.transform(1, 0, 0, 1, x, y)
  }
  scale(x: number, y: number): void {
    this.transform(x, 0, 0, y, 0, 0)
  }
  rotate(r: number): void {
    const c = Math.cos(r)
    const s = Math.sin(r)
    this.transform(c, s, -s, c, 0, 0)
  }
  private P(x: number, y: number): [number, number] {
    const [a, b, c, d, e, f] = this.s.t
    return [a * x + c * y + e, b * x + d * y + f]
  }
  private sc(): number {
    const [a, b] = this.s.t
    return Math.hypot(a, b) || 1
  }

  beginPath(): void {
    this.path = ''
  }
  moveTo(x: number, y: number): void {
    const [X, Y] = this.P(x, y)
    this.path += `M${n2(X)} ${n2(Y)}`
    this.cx = this.sx = x
    this.cy = this.sy = y
  }
  lineTo(x: number, y: number): void {
    if (!this.path) return this.moveTo(x, y)
    const [X, Y] = this.P(x, y)
    this.path += `L${n2(X)} ${n2(Y)}`
    this.cx = x
    this.cy = y
  }
  closePath(): void {
    if (this.path) this.path += 'Z'
    this.cx = this.sx
    this.cy = this.sy
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y)
    this.lineTo(x + w, y)
    this.lineTo(x + w, y + h)
    this.lineTo(x, y + h)
    this.closePath()
  }
  quadraticCurveTo(qx: number, qy: number, x: number, y: number): void {
    const [A, B] = this.P(qx, qy)
    const [X, Y] = this.P(x, y)
    this.path += `Q${n2(A)} ${n2(B)} ${n2(X)} ${n2(Y)}`
    this.cx = x
    this.cy = y
  }
  bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number): void {
    const [A, B] = this.P(ax, ay)
    const [C, D] = this.P(bx, by)
    const [X, Y] = this.P(x, y)
    this.path += `C${n2(A)} ${n2(B)} ${n2(C)} ${n2(D)} ${n2(X)} ${n2(Y)}`
    this.cx = x
    this.cy = y
  }
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw = false): void {
    if (!(r > 0)) return
    let sweep = ccw ? a0 - a1 : a1 - a0
    const full = Math.abs(sweep) >= Math.PI * 2 - 1e-9
    if (!full) sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    const sx = x + r * Math.cos(a0)
    const sy = y + r * Math.sin(a0)
    if (this.path) this.lineTo(sx, sy)
    else this.moveTo(sx, sy)
    const R = n2(r * this.sc())
    const sf = ccw ? 0 : 1
    const at = (ang: number): [number, number, number, number] => {
      const ex = x + r * Math.cos(ang)
      const ey = y + r * Math.sin(ang)
      const [X, Y] = this.P(ex, ey)
      return [X, Y, ex, ey]
    }
    if (full) {
      const mid = at(a0 + (ccw ? -Math.PI : Math.PI))
      const back = at(a0)
      this.path += `A${R} ${R} 0 0 ${sf} ${n2(mid[0])} ${n2(mid[1])}A${R} ${R} 0 0 ${sf} ${n2(back[0])} ${n2(back[1])}`
      this.cx = sx
      this.cy = sy
      return
    }
    const [X, Y, ex, ey] = at(a0 + (ccw ? -sweep : sweep))
    this.path += `A${R} ${R} 0 ${sweep > Math.PI ? 1 : 0} ${sf} ${n2(X)} ${n2(Y)}`
    this.cx = ex
    this.cy = ey
  }
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    const x0 = this.cx
    const y0 = this.cy
    const v1x = x0 - x1
    const v1y = y0 - y1
    const v2x = x2 - x1
    const v2y = y2 - y1
    const l1 = Math.hypot(v1x, v1y)
    const l2 = Math.hypot(v2x, v2y)
    const cos = (v1x * v2x + v1y * v2y) / (l1 * l2 || 1)
    const ang = Math.acos(Math.max(-1, Math.min(1, cos)))
    if (!(r > 0) || l1 === 0 || l2 === 0 || ang < 1e-6 || Math.abs(ang - Math.PI) < 1e-6) {
      this.lineTo(x1, y1)
      return
    }
    const d = r / Math.tan(ang / 2)
    this.lineTo(x1 + (v1x / l1) * d, y1 + (v1y / l1) * d)
    const t2x = x1 + (v2x / l2) * d
    const t2y = y1 + (v2y / l2) * d
    const cross = v1x * v2y - v1y * v2x
    const [X, Y] = this.P(t2x, t2y)
    const R = n2(r * this.sc())
    this.path += `A${R} ${R} 0 0 ${cross < 0 ? 1 : 0} ${n2(X)} ${n2(Y)}`
    this.cx = t2x
    this.cy = t2y
  }
  roundRect(x: number, y: number, w: number, h: number, radii: number | number[] | { x: number }[] = 0): void {
    const raw = (Array.isArray(radii) ? radii : [radii]).map((v) => (typeof v === 'number' ? v : (v?.x ?? 0)))
    const lim = Math.max(0, Math.min(Math.abs(w), Math.abs(h)) / 2)
    const r = raw.map((v) => Math.min(Math.max(0, v), lim))
    const [tl, tr, br, bl] = r.length <= 1 ? [r[0] ?? 0, r[0] ?? 0, r[0] ?? 0, r[0] ?? 0] : r.length === 2 ? [r[0], r[1], r[0], r[1]] : r.length === 3 ? [r[0], r[1], r[2], r[1]] : r
    this.moveTo(x + (tl as number), y)
    this.lineTo(x + w - (tr as number), y)
    if (tr) this.arcTo(x + w, y, x + w, y + (tr as number), tr as number)
    this.lineTo(x + w, y + h - (br as number))
    if (br) this.arcTo(x + w, y + h, x + w - (br as number), y + h, br as number)
    this.lineTo(x + (bl as number), y + h)
    if (bl) this.arcTo(x, y + h, x, y + h - (bl as number), bl as number)
    this.lineTo(x, y + (tl as number))
    if (tl) this.arcTo(x, y, x + (tl as number), y, tl as number)
    this.closePath()
  }

  private paint(style: string | Grad): string {
    if (typeof style === 'string') return style
    if (style && style.__grad) return `url(#${style.ref()})`
    return '#000'
  }
  private attrs(): string {
    const a = this.s.globalAlpha < 1 ? ` opacity="${n2(this.s.globalAlpha)}"` : ''
    const c = this.s.clip ? ` clip-path="url(#${this.s.clip})"` : ''
    return a + c
  }
  private covers(x: number, y: number, w: number, h: number): boolean {
    const [X, Y] = this.P(x, y)
    const [X2, Y2] = this.P(x + w, y + h)
    return Math.min(X, X2) <= 0.5 && Math.min(Y, Y2) <= 0.5 && Math.max(X, X2) >= this.canvas.width - 0.5 && Math.max(Y, Y2) >= this.canvas.height - 0.5
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    // 'copy' phủ kín canvas = xóa sạch rồi tô nền (Lightweight Charts dùng để xóa lớp trước khi vẽ lại).
    if (this.s.gco === 'copy' && this.covers(x, y, w, h)) this.out = []
    const keep = this.path
    this.beginPath()
    this.rect(x, y, w, h)
    this.fill()
    this.path = keep
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    const keep = this.path
    this.beginPath()
    this.rect(x, y, w, h)
    this.stroke()
    this.path = keep
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    if (this.covers(x, y, w, h)) this.out = []
  }
  fill(rule?: string): void {
    if (!this.path) return
    this.out.push(`<path d="${this.path}" fill="${esc(this.paint(this.s.fillStyle))}"${rule === 'evenodd' ? ' fill-rule="evenodd"' : ''}${this.attrs()}/>`)
  }
  stroke(): void {
    if (!this.path) return
    const k = this.sc()
    const dash = this.s.dash.length > 0 ? ` stroke-dasharray="${this.s.dash.map((d) => n2(d * k)).join(' ')}"` : ''
    this.out.push(
      `<path d="${this.path}" fill="none" stroke="${esc(this.paint(this.s.strokeStyle))}" stroke-width="${n2(this.s.lineWidth * k)}" stroke-linecap="${esc(this.s.lineCap)}" stroke-linejoin="${esc(this.s.lineJoin)}"${dash}${this.attrs()}/>`,
    )
  }
  clip(): void {
    const id = `oc${++uid}`
    this.defs.push(`<clipPath id="${id}"${this.s.clip ? ` clip-path="url(#${this.s.clip})"` : ''}><path d="${this.path || 'M0 0'}"/></clipPath>`)
    this.s.clip = id
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): Grad {
    const [A, B] = this.P(x0, y0)
    const [C, D] = this.P(x1, y1)
    const stops: [number, string][] = []
    let id: string | null = null
    return {
      __grad: true,
      addColorStop: (o: number, c: string) => {
        stops.push([o, c])
      },
      ref: () => {
        if (id) return id
        id = `og${++uid}`
        this.defs.push(
          `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n2(A)}" y1="${n2(B)}" x2="${n2(C)}" y2="${n2(D)}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${esc(c)}"/>`).join('')}</linearGradient>`,
        )
        return id
      },
    }
  }
  private fontSize(): number {
    const m = /(\d+(?:\.\d+)?)px/.exec(this.s.font)
    return m ? Number(m[1]) : 10
  }
  private bold(): boolean {
    return /\bbold\b|\b[6-9]00\b/.test(this.s.font)
  }
  measureText(t: string): Record<string, number> {
    const size = this.fontSize()
    const w = textWidth(t, size, this.bold())
    return { width: w, actualBoundingBoxAscent: size * 0.72, actualBoundingBoxDescent: size * 0.2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, fontBoundingBoxAscent: size * 0.92, fontBoundingBoxDescent: size * 0.26 }
  }
  fillText(text: string, x: number, y: number): void {
    const size = this.fontSize()
    const k = this.sc()
    const [X, Y] = this.P(x, y)
    const dy = ({ top: 0.78, hanging: 0.7, middle: 0.36, alphabetic: 0, ideographic: -0.2, bottom: -0.22 } as Record<string, number>)[this.s.textBaseline] ?? 0
    const anchor = ({ center: 'middle', right: 'end', end: 'end' } as Record<string, string>)[this.s.textAlign] ?? 'start'
    this.out.push(
      `<text x="${n2(X)}" y="${n2(Y + dy * size * k)}" font-family="${esc(this.family)}" font-size="${n2(size * k)}" font-weight="${this.bold() ? 700 : 400}" text-anchor="${anchor}" fill="${esc(this.paint(this.s.fillStyle))}"${this.attrs()}>${esc(text)}</text>`,
    )
  }
  strokeText(): void {}
  drawImage(img: unknown, x = 0, y = 0): void {
    const src = (img as SvgCanvasLike | null)?.__svg
    if (!src) return
    const [X, Y] = this.P(x, y)
    this.defs.push(...src.defs)
    this.out.push(`<g transform="translate(${n2(X)} ${n2(Y)})"${this.attrs()}>${src.out.join('')}</g>`)
  }
  getImageData(): { data: Uint8ClampedArray; width: number; height: number } {
    return { data: new Uint8ClampedArray(4), width: 1, height: 1 }
  }
  putImageData(): void {}
  isPointInPath(): boolean {
    return false
  }
  isPointInStroke(): boolean {
    return false
  }

  /** Phần thân (defs + các phần tử) để nhúng vào một SVG lớn hơn. */
  body(): { defs: string; content: string } {
    return { defs: this.defs.join(''), content: this.out.join('') }
  }
  toSvg(): string {
    const { defs, content } = this.body()
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.canvas.width}" height="${this.canvas.height}" viewBox="0 0 ${this.canvas.width} ${this.canvas.height}"><defs>${defs}</defs>${content}</svg>`
  }
}
