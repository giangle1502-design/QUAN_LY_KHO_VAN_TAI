// ❓ Trợ giúp: kho hướng dẫn (có sẵn + quản trị tự thêm / sửa) và bộ tìm câu trả lời cho câu hỏi gõ tự do.
// Tìm không dấu, gần đúng (gõ sai 1 chữ, gõ thiếu đuôi), hiểu từ đồng nghĩa (vay = mượn, PX = phiếu xuất…),
// bỏ qua từ đệm (tôi, cần, làm, bước nào…). Không cần máy chủ / AI: chạy ngay trên trình duyệt.
// Sau này muốn thêm trợ lý AI: lấy vài hướng dẫn điểm cao nhất của searchGuides() làm ngữ cảnh gửi cho AI.
import { useMemo } from 'react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { useShared } from './live';
import { TCODES } from './tcodes';
import { BUILTIN_GUIDES } from './helpGuides';

export const HELP_FIELDS = ['id', 'group', 'title', 'questions', 'keywords', 'summary', 'steps', 'notes', 'to'];

// ---------- Lưu trữ: settings/helpGuides { items: { [id]: guide | { id, deleted: true } } } ----------
// Hướng dẫn có sẵn bị sửa → bản sửa nằm trong items cùng mã (ghi đè); bị ẩn → { deleted: true }.
const REF = () => doc(db, 'settings', 'helpGuides');
export function useHelpGuides() {
  const st = useShared('doc|settings/helpGuides', REF);
  return useMemo(() => {
    const custom = st.snap?.exists() ? st.snap.data().items || {} : {};
    const out = [];
    const seen = new Set();
    for (const b of BUILTIN_GUIDES) {
      seen.add(b.id);
      const c = custom[b.id];
      if (c?.deleted) { out.push({ ...b, hidden: true, builtin: true, edited: true }); continue; }
      out.push(c ? { ...b, ...c, builtin: true, edited: true } : { ...b, builtin: true });
    }
    for (const [id, c] of Object.entries(custom)) if (!seen.has(id) && !c.deleted) out.push({ ...c, id });
    return { loading: st.loading, guides: out, custom };
  }, [st]);
}

export async function saveHelpItems(custom, user) {
  await setDoc(REF(), { items: custom, updatedBy: user.email || '', updatedAt: serverTimestamp() });
}
export const cleanGuide = (g) => Object.fromEntries(HELP_FIELDS.map((k) => [k, String(g[k] ?? '').trim()]));

// ---------- Chữ → từ khóa ----------
const deaccent = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
const lower = (s) => String(s ?? '').normalize('NFC').toLowerCase();
const split = (s) => lower(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const hasMark = (w) => deaccent(w) !== w;

// Từ đệm có dấu (gõ có dấu mới bỏ): "muốn" bỏ, "mượn" giữ — 2 từ này không dấu đều là "muon"
const STOP_ACC = new Set(('tôi mình em anh chị bạn ta chúng cần muốn phải nên làm thế nào sao gì bước các những một hai và với thì là mà '
  + 'của cho để được bị có không chưa đã sẽ đang rồi sau trước khi nếu này kia đó ấy ở tại trong ngoài lên xuống ra vào '
  + 'như hay hoặc nữa lại cũng vậy giúp hướng dẫn xin hỏi ơi ạ nhé nha vui lòng cách tấn kg cái chiếc người hàng').split(' '));
// Từ đệm không dấu (chỉ những từ không trùng nghĩa với từ quan trọng khi bỏ dấu)
const STOP_RAW = new Set(('toi minh em ban chung can phai nen lam the nao sao gi buoc cac nhung mot va voi thi la ma cua cho de duoc '
  + 'bi co khong chua da se dang roi sau truoc khi neu nay kia do ay o tai trong nhu hay hoac nua cung vay giup huong dan xin hoi oi a nhe nha '
  + 'vui long cach tan kg nguoi').split(' '));

// Từ / cụm đồng nghĩa (viết có dấu; so khớp không dấu). Cụm đầu tiên là "gốc".
const SYN = [
  ['mượn', 'vay', 'mượn tạm', 'pom'],
  ['trả', 'hoàn trả', 'trả lại', 'hoàn lại', 'tmk'],
  ['khách hàng', 'khách', 'kh', 'người mua'],
  ['nhà cung cấp', 'ncc', 'người bán', 'supplier', 'vendor'],
  ['phiếu xuất', 'px', 'xuất kho', 'xuất hàng'],
  ['phiếu nhập', 'pn', 'nhập kho', 'nhập hàng'],
  ['đơn bán', 'so', 'đơn hàng bán', 'bán hàng', 'bán'],
  ['đơn mua', 'po', 'mua hàng', 'mua'],
  ['chuyển kho', 'sto', 'điều chuyển'],
  ['chuyển pháp nhân', 'cpn', 'đổi chủ hàng', 'bán nội bộ'],
  ['giải chấp', 'gc', 'giải thế chấp', 'rút hàng ngân hàng'],
  ['thế chấp', 'cầm hàng', 'htc', 'cầm cố'],
  ['tồn', 'tồn kho', 'còn bao nhiêu', 'tồn hàng'],
  ['đổi mã', 'thay mã', 'đổi hàng', 'thay hàng'],
  ['giao', 'giao hàng', 'chuyển hàng cho'],
  ['xe', 'nhà xe', 'vận tải', 'tài xế', 'chuyến'],
  ['giá mua', 'giá vốn', 'giá nhập'],
  ['kiểm kê', 'đếm hàng', 'cycle count', 'kk'],
  ['sửa', 'chỉnh', 'điều chỉnh', 'thay đổi'],
  ['hủy', 'xóa', 'bỏ'],
  ['vị trí', 'ô kệ', 'ô hàng', 'location'],
];
const SYN_MAP = new Map();
SYN.forEach((grp) => grp.forEach((p) => SYN_MAP.set(deaccent(lower(p)), grp.map((x) => deaccent(lower(x))))));

// Khoảng cách sửa chữ ≤ 1 (gõ sai / thiếu / thừa 1 ký tự)
function near1(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (la > lb) i++; else if (lb > la) j++; else { i++; j++; }
  }
  return diff + (la - i) + (lb - j) <= 1;
}

// Chỉ mục 1 hướng dẫn: từ (có dấu + không dấu) theo từng phần, trọng số phần
const PARTS = [['title', 3], ['questions', 2.5], ['keywords', 2.5], ['summary', 1.5], ['group', 1], ['steps', 1], ['notes', 0.6]];
function indexGuide(gd) {
  const parts = PARTS.map(([k, w]) => {
    const words = split(gd[k]);
    return { w, acc: new Set(words), raw: new Set(words.map(deaccent)), text: ' ' + words.map(deaccent).join(' ') + ' ' };
  });
  return { gd, parts };
}

// Câu hỏi → các "khái niệm": mỗi khái niệm là 1 nhóm cách viết (không dấu) + bản có dấu gốc (nếu gõ có dấu)
function concepts(q) {
  const words = split(q).filter((w) => !/^\d+([.,]\d+)?$/.test(w));
  const out = [];
  for (let i = 0; i < words.length; i++) {
    // Cụm 2–3 từ có trong bảng đồng nghĩa (VD "khách hàng", "phiếu xuất", "chuyển pháp nhân")
    let took = false;
    for (const n of [3, 2]) {
      if (i + n > words.length) continue;
      const ph = words.slice(i, i + n).map(deaccent).join(' ');
      if (SYN_MAP.has(ph)) { out.push({ forms: SYN_MAP.get(ph), acc: null, phrase: true }); i += n - 1; took = true; break; }
    }
    if (took) continue;
    const w = words[i], r = deaccent(w);
    if (hasMark(w) ? STOP_ACC.has(w) : STOP_RAW.has(r)) continue;
    if (r.length < 2 && !SYN_MAP.has(r)) continue;
    out.push({ forms: SYN_MAP.get(r) || [r], acc: hasMark(w) ? w : null, phrase: false });
  }
  return out;
}

// Điểm 1 khái niệm trong 1 phần của hướng dẫn
function hitPart(c, p) {
  let best = 0;
  for (const f of c.forms) {
    if (f.includes(' ')) { if (p.text.includes(` ${f} `)) best = Math.max(best, 1); continue; }
    if (p.raw.has(f)) {
      // Gõ có dấu mà hướng dẫn không có đúng chữ có dấu đó (VD "muốn" ≠ "mượn") → điểm thấp
      best = Math.max(best, c.acc && f === deaccent(c.acc) && !p.acc.has(c.acc) ? 0.35 : 1);
      continue;
    }
    if (f.length >= 4) for (const t of p.raw) {
      if (t.length >= 4 && (t.startsWith(f) || f.startsWith(t))) { best = Math.max(best, 0.6); break; }
      if (f.length >= 5 && near1(f, t)) { best = Math.max(best, 0.5); break; }
    }
  }
  return best;
}

// Tìm hướng dẫn hợp với câu hỏi. Trả về [{ guide, score, sure, matched }] điểm cao → thấp.
export function searchGuides(guides, q, limit = 8) {
  const cs = concepts(q);
  if (!cs.length) return [];
  const idx = guides.filter((x) => !x.hidden).map(indexGuide);
  const N = idx.length || 1;
  // Khái niệm ít hướng dẫn có → quan trọng hơn (IDF)
  const idf = cs.map((c) => {
    const df = idx.filter((ix) => ix.parts.some((p) => hitPart(c, p) >= 1)).length;
    return Math.log(1 + N / (1 + df));
  });
  const maxScore = cs.reduce((a, _, i) => a + idf[i] * 3.5, 0) || 1;
  // Cặp 2 từ liền nhau của câu hỏi (không dấu) có nguyên văn trong tiêu đề / câu hỏi mẫu → câu hỏi giống hơn
  const qw = split(q).map(deaccent);
  const bigrams = qw.slice(1).map((w, i) => ` ${qw[i]} ${w} `).filter((b) => !b.trim().split(' ').every((w) => STOP_RAW.has(w)));
  const res = idx.map((ix) => {
    let s = 0, matched = 0;
    cs.forEach((c, i) => {
      // Phần khớp tốt nhất + một ít cho các phần khác cũng khớp
      let best = 0, rest = 0;
      for (const p of ix.parts) { const v = hitPart(c, p) * p.w; if (v > best) { rest += best; best = v; } else rest += v; }
      if (best > 0) matched++;
      s += (best + Math.min(rest, 4) * 0.12) * idf[i];
    });
    // Thưởng khi nhiều khái niệm cùng khớp (câu hỏi nhiều ý)
    s *= 0.5 + 0.5 * (matched / cs.length);
    const head = ix.parts[0].text + ix.parts[1].text + ix.parts[2].text;
    const bi = bigrams.length ? bigrams.filter((b) => head.includes(b)).length / bigrams.length : 0;
    return { guide: ix.gd, score: Math.min(1, (s / maxScore) * 0.85 + bi * 0.25), matched };
  }).filter((r) => r.score > 0.15).sort((a, b) => b.score - a.score);
  const top = res[0];
  if (top) top.sure = top.score >= 0.3 && (!res[1] || top.score >= res[1].score * 1.1);
  return res.slice(0, limit);
}

// Bước có mã lệnh "/PON", "/SO"… → tách thành chữ + liên kết mở đúng chức năng
const PATH_OF = Object.fromEntries(Object.entries(TCODES).map(([to, c]) => [c, to]));
export function pathOfCode(code) { return PATH_OF[String(code || '').toUpperCase()] || ''; }
export function linkParts(text) {
  const out = [];
  const re = /\/([A-Z][A-Z0-9]{1,7})\b/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const to = PATH_OF[m[1]];
    if (!to) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ code: m[1], to });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
// Ô "Chức năng": đường dẫn (/don-hang?tab=PO) hoặc mã lệnh (/PO, PO)
export function guideTarget(to) {
  const s = String(to || '').trim();
  if (!s) return '';
  const code = s.replace(/^\//, '').toUpperCase();
  if (PATH_OF[code]) return PATH_OF[code];
  return s.startsWith('/') ? s : '';
}
