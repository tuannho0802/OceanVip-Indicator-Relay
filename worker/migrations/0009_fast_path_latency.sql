-- Đường nóng webhook + đo độ trễ từng chặng (round 2). Chỉ thêm cột, chạy đúng một lần (wrangler d1 migrations apply theo dõi tệp đã áp).
-- Mã Worker vẫn chạy được trước khi áp migration này (tự quay về câu lệnh cũ khi gặp "no such column"), nên không mất webhook nào.
-- signals.recv_ms: ms Unix (đồng hồ Worker) lúc webhook tới Worker.
ALTER TABLE signals ADD COLUMN recv_ms INTEGER;
-- deliveries.at_ms: ms Unix (đồng hồ Worker) lúc VPS xác nhận đã nhận (đẩy trả 2xx hoặc /api/ack sau kéo bù). via: 'push' | 'pull'.
ALTER TABLE deliveries ADD COLUMN at_ms INTEGER;
ALTER TABLE deliveries ADD COLUMN via TEXT;
-- ea_ms / fill_ms: VPS báo ngược (đo trên đồng hồ VPS): từ lúc VPS nhận tới lúc terminal đầu tiên nhận tín hiệu / EA đầu tiên báo vào lệnh.
ALTER TABLE deliveries ADD COLUMN ea_ms INTEGER;
ALTER TABLE deliveries ADD COLUMN fill_ms INTEGER;
