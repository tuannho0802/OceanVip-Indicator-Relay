/**
 * Mở/đóng trang jsdom an toàn cho test giao diện.
 *
 * Vấn đề: trang (ui/app.js, giao diện Worker) gọi fetch rồi xử lý kết quả bằng .then(...). Nếu test kết thúc và
 * afterEach đóng cửa sổ (window.close()) trong lúc một yêu cầu còn đang chạy, khi yêu cầu xong thì callback của trang
 * chạy trên cửa sổ đã đóng (document không còn) và ném lỗi "Cannot read properties of undefined (reading
 * 'getElementById')" thành unhandled rejection. Vitest đếm lỗi đó và cho cả lượt chạy thất bại (exit code 1),
 * dù mọi test đều qua.
 *
 * Cách xử lý: trackPage() bọc fetch của cửa sổ để biết yêu cầu nào đang chạy; closePage() chờ các yêu cầu đó (và các
 * yêu cầu mà trang gọi tiếp ngay sau) xong hẳn rồi mới đóng. Sau khi đã đóng, kết quả của yêu cầu nào về muộn cũng
 * không được giao cho trang nữa, nên không còn callback nào chạy trên cửa sổ đã đóng.
 */

type PageWindow = { fetch: typeof fetch; close: () => void }

type Tracker = { inflight: Set<Promise<unknown>>; closed: boolean }
const trackers = new WeakMap<object, Tracker>()

/** Đọc hết thân phản hồi ngay trong lúc yêu cầu còn được theo dõi, để r.json()/r.text() của trang xong ngay sau đó. */
async function buffered(r: Response): Promise<Response> {
  const nullBody = r.status === 101 || r.status === 204 || r.status === 205 || r.status === 304
  const body = nullBody ? null : await r.arrayBuffer()
  return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers })
}

/**
 * Gọi ngay sau `const w = dom.window as ...`, trước khi gán w.fetch và trước w.eval(script).
 * Gán w.fetch sau đó vẫn được bọc (thuộc tính có setter).
 */
export function trackPage<W extends PageWindow>(w: W): W {
  const t: Tracker = { inflight: new Set(), closed: false }
  trackers.set(w, t)
  let inner: typeof fetch | undefined = w.fetch
  const wrapped = ((...args: Parameters<typeof fetch>) => {
    if (t.closed) return new Promise<Response>(() => {}) // trang đã đóng: không bao giờ trả kết quả cho trang
    if (!inner) return Promise.reject(new TypeError('fetch chưa được gán cho trang thử'))
    const run = inner(...args).then(buffered)
    t.inflight.add(run)
    const done = () => void t.inflight.delete(run)
    run.then(done, done)
    return new Promise<Response>((resolve, reject) => {
      run.then(
        (r) => { if (!t.closed) resolve(r) },
        (e) => { if (!t.closed) reject(e) },
      )
    })
  }) as typeof fetch
  Object.defineProperty(w, 'fetch', {
    configurable: true,
    enumerable: true,
    get: () => wrapped,
    set: (f: typeof fetch) => { inner = f },
  })
  return w
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

/** Chờ trang hết yêu cầu đang chạy (tối đa ~3 giây), rồi đóng cửa sổ. Dùng được cho cửa sổ chưa trackPage (đóng luôn). */
export async function closePage(w: { close: () => void }): Promise<void> {
  const t = trackers.get(w)
  if (t && !t.closed) {
    const deadline = Date.now() + 3000
    let quiet = 0
    // Cần 3 nhịp liên tiếp không có yêu cầu nào: trang hay gọi tiếp (ví dụ lưu xong thì tải lại) trong .then của yêu cầu trước.
    while (quiet < 3 && Date.now() < deadline) {
      if (t.inflight.size > 0) {
        quiet = 0
        await Promise.race([Promise.allSettled([...t.inflight]), new Promise((r) => setTimeout(r, 50))])
      } else quiet++
      await tick()
    }
    t.closed = true
  }
  w.close()
}

/** Đóng mọi cửa sổ trong danh sách (và xóa danh sách). Gọi trong afterEach, TRƯỚC khi đóng Server/app. */
export async function closePages(windows: { close: () => void }[]): Promise<void> {
  await Promise.all(windows.splice(0).map((w) => closePage(w)))
}
