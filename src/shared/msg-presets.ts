import type { TgKind } from './tg-format'

/**
 * 10 mẫu tin Signal có sẵn (v0.2.2, msg-editor), mỗi mẫu có bản tiếng Việt và tiếng Anh, đủ 6 loại thông báo
 * (Entry, Bảo vệ 30%, TP1, TP2, TP3, Stop Loss). Bấm một lần trong trình soạn khối để nạp (docs/MSG-EDITOR.md).
 *
 * Mẫu viết bằng đúng cú pháp mẫu hiện có (HTML đơn giản của Telegram + chỗ trống {…}), nên đi qua cùng đường gửi, cùng kiểm tra
 * (cleanTemplate) như mẫu người dùng tự gõ. Zalo hiện được in đậm/nghiêng/gạch chân/gạch ngang; <code> và <blockquote> hiện như chữ thường.
 * Bố cục lấy theo kiểu tin phổ biến của các kênh tín hiệu Forex/vàng trên Telegram: dòng tiêu đề lệnh, giá Entry/SL/TP từng dòng
 * (giá trong <code> để bấm là chép trên Telegram), đường kẻ, R:R, hashtag, lời nhắc quản lý vốn, và một mẫu chữ trơn
 * cho các phần mềm chép lệnh từ Telegram sang MT4/MT5 (chúng đọc từ khóa BUY/SELL, Entry, SL, TP1… chứ không đọc biểu tượng).
 */

export type PresetLang = 'vi' | 'en'
export type MsgPreset = {
  id: string
  name: Record<PresetLang, string>
  desc: Record<PresetLang, string>
  tpl: Record<PresetLang, Record<TgKind, string>>
}

type Upd = Exclude<TgKind, 'entry'>
const UPD_KINDS: readonly Upd[] = ['protect', 'tp1', 'tp2', 'tp3', 'sl']

/** Tên ngắn của tin cập nhật theo từng ngôn ngữ. */
const LABEL: Record<PresetLang, Record<Upd, string>> = {
  vi: { protect: 'Bảo vệ 30% lợi nhuận', tp1: 'Chạm TP1', tp2: 'Chạm TP2', tp3: 'Chạm TP3 · Chốt toàn bộ', sl: 'Chạm Stop Loss' },
  en: { protect: '30% profit protected', tp1: 'TP1 hit', tp2: 'TP2 hit', tp3: 'TP3 hit · Full target', sl: 'Stop Loss hit' },
}
/** Tin 30% và Stop Loss không có giá TP (docs/ALERT-FORMAT.md): mẫu của hai loại này bỏ dòng TP. */
const hasTp = (k: Upd) => k === 'tp1' || k === 'tp2' || k === 'tp3'

type Def = {
  id: string
  name: Record<PresetLang, string>
  desc: Record<PresetLang, string>
  entry: Record<PresetLang, string[]>
  upd: (lang: PresetLang, k: Upd, label: string) => string[]
}

const W = {
  vi: { entry: 'Giá vào', sl: 'Cắt lỗ (SL)', tp: 'Chốt lời' },
  en: { entry: 'Entry', sl: 'Stop Loss', tp: 'Take Profit' },
}

const DEFS: Def[] = [
  {
    id: 'classic',
    name: { vi: 'Cổ điển', en: 'Classic' },
    desc: { vi: 'Gọn, rõ từng giá, giá bấm là chép', en: 'Clean lines, tap a price to copy' },
    entry: {
      vi: ['{icon} <b>{side} {symbol}</b> · {tf}', 'Entry: <code>{entry}</code>', 'SL: <code>{sl}</code>', 'TP1: <code>{tp1}</code>', 'TP2: <code>{tp2}</code>', 'TP3: <code>{tp3}</code>', 'R:R 1:{rr}', '<i>{indicator}</i>'],
      en: ['{icon} <b>{side} {symbol}</b> · {tf}', 'Entry: <code>{entry}</code>', 'SL: <code>{sl}</code>', 'TP1: <code>{tp1}</code>', 'TP2: <code>{tp2}</code>', 'TP3: <code>{tp3}</code>', 'R:R 1:{rr}', '<i>{indicator}</i>'],
    },
    upd: (_l, k, label) => ['{icon} <b>' + label + '</b> · {side} {symbol}', 'Entry: <code>{entry}</code>', 'SL: <code>{sl}</code>', ...(hasTp(k) ? ['TP: <code>{tp}</code>'] : []), '<i>{indicator}</i>'],
  },
  {
    id: 'vip',
    name: { vi: 'VIP Gold', en: 'VIP Gold' },
    desc: { vi: 'Tiêu đề nổi bật, đường kẻ, biểu tượng', en: 'Bold header, dividers, icons' },
    entry: {
      vi: ['🔥 <b>{indicator} SIGNAL</b> 🔥', '━━━━━━━━━━━━━━', '{icon} <b>{side_vn} {symbol}</b> ({tf})', '📍 Giá vào: <code>{entry}</code>', '🛑 Cắt lỗ: <code>{sl}</code>', '🎯 TP1: <code>{tp1}</code>', '🎯 TP2: <code>{tp2}</code>', '🎯 TP3: <code>{tp3}</code>', '━━━━━━━━━━━━━━', '⚖️ R:R 1:{rr}'],
      en: ['🔥 <b>{indicator} SIGNAL</b> 🔥', '━━━━━━━━━━━━━━', '{icon} <b>{side} {symbol}</b> ({tf})', '📍 Entry: <code>{entry}</code>', '🛑 Stop Loss: <code>{sl}</code>', '🎯 TP1: <code>{tp1}</code>', '🎯 TP2: <code>{tp2}</code>', '🎯 TP3: <code>{tp3}</code>', '━━━━━━━━━━━━━━', '⚖️ R:R 1:{rr}'],
    },
    upd: (l, k, label) => [
      '{icon} <b>' + label + '</b> {icon}',
      '━━━━━━━━━━━━━━',
      '<b>{symbol}</b> · ' + (l === 'vi' ? '{side_vn}' : '{side}'),
      (l === 'vi' ? '📍 Giá vào: ' : '📍 Entry: ') + '<code>{entry}</code>',
      (l === 'vi' ? '🛑 Cắt lỗ: ' : '🛑 Stop Loss: ') + '<code>{sl}</code>',
      ...(hasTp(k) ? ['🎯 TP: <code>{tp}</code>'] : []),
      '<i>{indicator}</i>',
    ],
  },
  {
    id: 'minimal',
    name: { vi: 'Tối giản', en: 'Minimal' },
    desc: { vi: 'Hai dòng, đọc nhanh trên điện thoại', en: 'Two lines, quick to read on a phone' },
    entry: {
      vi: ['{icon} <b>{side_vn} {symbol}</b> @ <code>{entry}</code>', 'SL <code>{sl}</code> | TP <code>{tp1}</code> / <code>{tp2}</code> / <code>{tp3}</code>'],
      en: ['{icon} <b>{side} {symbol}</b> @ <code>{entry}</code>', 'SL <code>{sl}</code> | TP <code>{tp1}</code> / <code>{tp2}</code> / <code>{tp3}</code>'],
    },
    upd: (l, k, label) => ['{icon} <b>' + label + '</b> · {symbol} ' + (l === 'vi' ? '{side_vn}' : '{side}'), 'Entry <code>{entry}</code> | SL <code>{sl}</code>' + (hasTp(k) ? ' | TP <code>{tp}</code>' : '')],
  },
  {
    id: 'copier',
    name: { vi: 'Chép lệnh (chữ trơn)', en: 'Copier friendly' },
    desc: { vi: 'Không biểu tượng, cho phần mềm chép lệnh đọc', en: 'Plain text that signal copiers can read' },
    entry: {
      vi: ['{side} {symbol}', 'Entry {entry}', 'SL {sl}', 'TP1 {tp1}', 'TP2 {tp2}', 'TP3 {tp3}', '(Lệnh {side_vn} · khung {tf})'],
      en: ['{side} {symbol}', 'Entry {entry}', 'SL {sl}', 'TP1 {tp1}', 'TP2 {tp2}', 'TP3 {tp3}', '(Timeframe {tf})'],
    },
    upd: (l, k) => {
      const head: Record<Upd, string> = { protect: '{symbol} SL TO ENTRY', tp1: '{symbol} TP1 HIT', tp2: '{symbol} TP2 HIT', tp3: '{symbol} TP3 HIT', sl: '{symbol} SL HIT' }
      const note: Record<Upd, string> =
        l === 'vi'
          ? { protect: '(Bảo vệ 30%: dời SL về giá vào)', tp1: '(Chạm TP1)', tp2: '(Chạm TP2)', tp3: '(Chạm TP3, đóng lệnh)', sl: '(Chạm Stop Loss, đóng lệnh)' }
          : { protect: '(30% protected: move SL to entry)', tp1: '(TP1 reached)', tp2: '(TP2 reached)', tp3: '(TP3 reached, trade closed)', sl: '(Stop Loss reached, trade closed)' }
      return [head[k], 'Entry {entry}', 'SL {sl}', note[k]]
    },
  },
  {
    id: 'box',
    name: { vi: 'Khung thẻ', en: 'Card box' },
    desc: { vi: 'Đóng khung như một thẻ lệnh', en: 'Framed like a trade card' },
    entry: {
      vi: ['┏━━━━━━━━━━━━━━┓', '{icon} <b>{side_vn} {symbol}</b> · {tf}', '┣━━━━━━━━━━━━━━┫', '┃ ' + W.vi.entry + ': <code>{entry}</code>', '┃ SL: <code>{sl}</code>', '┃ TP1: <code>{tp1}</code>', '┃ TP2: <code>{tp2}</code>', '┃ TP3: <code>{tp3}</code>', '┃ R:R 1:{rr}', '┗━━━━━━━━━━━━━━┛'],
      en: ['┏━━━━━━━━━━━━━━┓', '{icon} <b>{side} {symbol}</b> · {tf}', '┣━━━━━━━━━━━━━━┫', '┃ Entry: <code>{entry}</code>', '┃ SL: <code>{sl}</code>', '┃ TP1: <code>{tp1}</code>', '┃ TP2: <code>{tp2}</code>', '┃ TP3: <code>{tp3}</code>', '┃ R:R 1:{rr}', '┗━━━━━━━━━━━━━━┛'],
    },
    upd: (l, k, label) => [
      '┏━━━━━━━━━━━━━━┓',
      '{icon} <b>' + label + '</b>',
      '┣━━━━━━━━━━━━━━┫',
      '┃ {symbol} · ' + (l === 'vi' ? '{side_vn}' : '{side}'),
      '┃ ' + (l === 'vi' ? W.vi.entry : 'Entry') + ': <code>{entry}</code>',
      '┃ SL: <code>{sl}</code>',
      ...(hasTp(k) ? ['┃ TP: <code>{tp}</code>'] : []),
      '┗━━━━━━━━━━━━━━┛',
    ],
  },
  {
    id: 'emoji',
    name: { vi: 'Nhiều biểu tượng', en: 'Emoji rich' },
    desc: { vi: 'Mỗi dòng một biểu tượng, có giờ', en: 'One icon per line, with time' },
    entry: {
      vi: ['📊 <b>{symbol}</b> | {tf}', '{icon} Lệnh: <b>{side_vn}</b>', '📍 ' + W.vi.entry + ': <code>{entry}</code>', '🛑 ' + W.vi.sl + ': <code>{sl}</code>', '🎯 ' + W.vi.tp + ' 1: <code>{tp1}</code>', '🎯 ' + W.vi.tp + ' 2: <code>{tp2}</code>', '🎯 ' + W.vi.tp + ' 3: <code>{tp3}</code>', '⚖️ R:R 1:{rr}', '⏰ {time} · {date}'],
      en: ['📊 <b>{symbol}</b> | {tf}', '{icon} Direction: <b>{side}</b>', '📍 ' + W.en.entry + ': <code>{entry}</code>', '🛑 ' + W.en.sl + ': <code>{sl}</code>', '🎯 ' + W.en.tp + ' 1: <code>{tp1}</code>', '🎯 ' + W.en.tp + ' 2: <code>{tp2}</code>', '🎯 ' + W.en.tp + ' 3: <code>{tp3}</code>', '⚖️ R:R 1:{rr}', '⏰ {time} · {date}'],
    },
    upd: (l, k, label) => [
      '{icon} <b>' + label + '</b>',
      '📊 <b>{symbol}</b> | ' + (l === 'vi' ? '{side_vn}' : '{side}'),
      '📍 ' + W[l].entry + ': <code>{entry}</code>',
      '🛑 ' + W[l].sl + ': <code>{sl}</code>',
      ...(hasTp(k) ? ['🎯 TP: <code>{tp}</code>'] : []),
      '⏰ {time} · {date}',
    ],
  },
  {
    id: 'quote',
    name: { vi: 'Khối trích dẫn', en: 'Quote block' },
    desc: { vi: 'Giá nằm trong khung trích dẫn của Telegram', en: 'Prices inside a Telegram quote box' },
    entry: {
      vi: ['{icon} <b>{side_vn} {symbol}</b> · {tf}', '<blockquote>' + W.vi.entry + ': {entry}', 'SL: {sl}', 'TP1: {tp1}', 'TP2: {tp2}', 'TP3: {tp3}</blockquote>', '<i>{indicator}</i>'],
      en: ['{icon} <b>{side} {symbol}</b> · {tf}', '<blockquote>Entry: {entry}', 'SL: {sl}', 'TP1: {tp1}', 'TP2: {tp2}', 'TP3: {tp3}</blockquote>', '<i>{indicator}</i>'],
    },
    upd: (l, k, label) => [
      '{icon} <b>' + label + '</b> · {symbol}',
      '<blockquote>' + (l === 'vi' ? W.vi.entry : 'Entry') + ': {entry}',
      hasTp(k) ? 'SL: {sl}' : 'SL: {sl}</blockquote>',
      ...(hasTp(k) ? ['TP: {tp}</blockquote>'] : []),
      '<i>{indicator}</i>',
    ],
  },
  {
    id: 'hashtag',
    name: { vi: 'Hashtag', en: 'Hashtag' },
    desc: { vi: 'Có #mã để tìm lại tin trong nhóm', en: '#tags so members can search old signals' },
    entry: {
      vi: ['#{symbol} #{side} #{tf}', '{icon} <b>{side_vn} {symbol}</b> @ <code>{entry}</code>', 'SL: <code>{sl}</code>', 'TP: <code>{tp1}</code> · <code>{tp2}</code> · <code>{tp3}</code>', '🕒 {time} {date}'],
      en: ['#{symbol} #{side} #{tf}', '{icon} <b>{side} {symbol}</b> @ <code>{entry}</code>', 'SL: <code>{sl}</code>', 'TP: <code>{tp1}</code> · <code>{tp2}</code> · <code>{tp3}</code>', '🕒 {time} {date}'],
    },
    upd: (_l, k, label) => {
      const tag: Record<Upd, string> = { protect: '#protect', tp1: '#TP1', tp2: '#TP2', tp3: '#TP3', sl: '#SL' }
      return ['#{symbol} ' + tag[k], '{icon} <b>' + label + '</b>', 'Entry: <code>{entry}</code> · SL: <code>{sl}</code>', ...(hasTp(k) ? ['TP: <code>{tp}</code>'] : []), '🕒 {time} {date}']
    },
  },
  {
    id: 'risk',
    name: { vi: 'Kèm nhắc quản lý vốn', en: 'With risk note' },
    desc: { vi: 'Thêm dòng nhắc rủi ro 1–2% mỗi lệnh', en: 'Adds a 1–2% risk reminder' },
    entry: {
      vi: ['{icon} <b>{side_vn} {symbol}</b> · {tf}', W.vi.entry + ': <code>{entry}</code>', W.vi.sl + ': <code>{sl}</code>', 'TP1: <code>{tp1}</code>', 'TP2: <code>{tp2}</code>', 'TP3: <code>{tp3}</code>', '──────────────', '⚠️ <i>Quản lý vốn: rủi ro tối đa 1–2% tài khoản mỗi lệnh.</i>'],
      en: ['{icon} <b>{side} {symbol}</b> · {tf}', 'Entry: <code>{entry}</code>', 'Stop Loss: <code>{sl}</code>', 'TP1: <code>{tp1}</code>', 'TP2: <code>{tp2}</code>', 'TP3: <code>{tp3}</code>', '──────────────', '⚠️ <i>Risk management: max 1–2% of your balance per trade.</i>'],
    },
    upd: (l, k, label) => {
      const note: Record<Upd, string> =
        l === 'vi'
          ? { protect: 'Cân nhắc dời SL về giá vào để bảo vệ lệnh.', tp1: 'Có thể chốt một phần lợi nhuận.', tp2: 'Tiếp tục giữ phần còn lại tới TP3.', tp3: 'Lệnh đạt mục tiêu cuối.', sl: 'Giữ kỷ luật, chờ cơ hội tiếp theo.' }
          : { protect: 'Consider moving SL to entry to protect the trade.', tp1: 'You may take partial profit.', tp2: 'Hold the rest for TP3.', tp3: 'Final target reached.', sl: 'Stay disciplined, wait for the next setup.' }
      return ['{icon} <b>' + label + '</b> · {symbol}', 'Entry: <code>{entry}</code>', 'SL: <code>{sl}</code>', ...(hasTp(k) ? ['TP: <code>{tp}</code>'] : []), '──────────────', '<i>' + note[k] + '</i>']
    },
  },
  {
    id: 'arrow',
    name: { vi: 'Mũi tên gọn', en: 'Compact arrows' },
    desc: { vi: 'Dòng ngắn có mũi tên, hợp màn hình nhỏ', en: 'Short arrow lines for small screens' },
    entry: {
      vi: ['{icon} <b>{side_vn} {symbol}</b> {tf}', '➜ Entry <code>{entry}</code>', '➜ SL <code>{sl}</code>', '➜ TP <code>{tp1}</code> | <code>{tp2}</code> | <code>{tp3}</code>', '<i>{indicator}</i>'],
      en: ['{icon} <b>{side} {symbol}</b> {tf}', '➜ Entry <code>{entry}</code>', '➜ SL <code>{sl}</code>', '➜ TP <code>{tp1}</code> | <code>{tp2}</code> | <code>{tp3}</code>', '<i>{indicator}</i>'],
    },
    upd: (l, k, label) => ['{icon} <b>' + label + '</b> ➜ {symbol} ' + (l === 'vi' ? '{side_vn}' : '{side}'), '➜ Entry <code>{entry}</code>', '➜ SL <code>{sl}</code>', ...(hasTp(k) ? ['➜ TP <code>{tp}</code>'] : []), '<i>{indicator}</i>'],
  },
]

function build(d: Def): MsgPreset {
  const tpl = {} as Record<PresetLang, Record<TgKind, string>>
  for (const lang of ['vi', 'en'] as const) {
    const m = { entry: d.entry[lang].join('\n') } as Record<TgKind, string>
    for (const k of UPD_KINDS) m[k] = d.upd(lang, k, LABEL[lang][k]).join('\n')
    tpl[lang] = m
  }
  return { id: d.id, name: d.name, desc: d.desc, tpl }
}

export const MSG_PRESETS: readonly MsgPreset[] = DEFS.map(build)
