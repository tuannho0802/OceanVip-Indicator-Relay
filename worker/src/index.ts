// Điểm vào của Worker. Chỉ được `export default`: Cloudflare coi mọi export có tên là một entrypoint, nên
// logic (và các hằng số) nằm ở handler.ts / retention.ts / deliver.ts.
import { flushPending } from './deliver'
import { cronHealth } from './health'
import { type Ctx, type Env, handle } from './handler'
import { runSteps } from './diag'
import { RETENTION_CRON, runRetention } from './retention'
import { cleanupTelegram, cronTelegram, planMissed } from './telegram-push'
import { defaultTgResolver } from './telegram-routes'

export default {
  fetch: (req: Request, env: Env, ctx: Ctx): Promise<Response> => handle(req, env, ctx),
  /**
   * Cron Trigger (wrangler.jsonc → triggers.crons):
   *  - `0 20 * * *`: mỗi ngày dọn tín hiệu cũ theo cấu hình retention.
   *  - `* * * * *` : mỗi phút Worker chủ động đẩy lại các tín hiệu chưa giao được cho VPS (không đợi VPS kéo bù),
   *                  gửi Telegram thay VPS cho các lượt VPS không nhận gửi, và kiểm sức khỏe để cảnh báo qua Telegram (health.ts).
   */
  scheduled: async (event: { scheduledTime?: number; cron?: string }, env: Env): Promise<void> => {
    const now = Math.floor((event.scheduledTime ?? Date.now()) / 1000)
    // Mỗi bước chạy riêng (diag.ts runSteps): một bước lỗi không chặn các bước sau, lỗi được ghi log JSON và lưu cho tab chẩn đoán.
    if (event.cron !== RETENTION_CRON) {
      await runSteps(env, event.cron ?? '* * * * *', now, [
        ['flush', () => flushPending(env, fetch, now)],
        // Lưới an toàn của đường nóng: tín hiệu trẻ chưa được lập lượt Telegram (waitUntil lỗi) thì lập ngay, trước lượt gửi dự phòng.
        ['plan_missed', () => planMissed(env, defaultTgResolver, now)],
        // Telegram dự phòng: gửi các lượt mà VPS không giữ chỗ / bỏ dở (sau TG_CRON_GRACE_SEC giây).
        ['telegram', () => cronTelegram(env, defaultTgResolver, fetch, now)],
        // Cảnh báo sức khỏe qua Telegram (VPS mất liên lạc, gửi Telegram lỗi/ứ): cùng nhịp Cron, không tốn thêm request.
        ['health', () => cronHealth(env, fetch, now)],
      ])
    }
    if (event.cron === undefined || event.cron === RETENTION_CRON) {
      await runSteps(env, RETENTION_CRON, now, [
        ['retention', () => runRetention(env, now)],
        ['cleanup_telegram', () => cleanupTelegram(env, now)],
      ])
    }
  },
}
