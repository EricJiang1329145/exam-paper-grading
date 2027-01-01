-- 为每份复盘增加批改图片画廊。
-- 图片文件放在 public/uploads/ 下，images 中保存 JSON 数组：
-- [{"src":"/uploads/review-1/01-exam-page-1.jpg","caption":"试卷第 1 页 · 批注"}]
ALTER TABLE reviews ADD COLUMN images TEXT NOT NULL DEFAULT '[]';
