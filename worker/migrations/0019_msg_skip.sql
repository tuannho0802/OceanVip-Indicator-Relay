-- Bản 0.1.7 (round 6, msg-skip): bỏ qua từng loại tin theo nhóm.
-- skip_json: JSON mảng các loại tin KHÔNG gửi vào nhóm (protect, tp1, tp2, tp3, sl, other, card_period, card_goal).
-- NULL = chưa từng đặt (không bỏ gì); '[]' = đã bật lại hết. Tin Entry không bao giờ bỏ. Xem docs/MSG-SKIP.md.
ALTER TABLE tg_chats ADD COLUMN skip_json TEXT;
ALTER TABLE zl_groups ADD COLUMN skip_json TEXT;
