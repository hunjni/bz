/**
 * 记账截图识别（ADR-0305）：账单截图 → AI vision 提取多笔交易 → 确认卡入账。
 *
 * 图片链路走 knowledge 图版范式（全内存 File → arrayBuffer → data URL，无 fs，
 * 移动端可用）；发送前 canvas 缩边（长边 1280，people 派生图同参）控上行与费用。
 * 提取契约防幻觉（issues/366 拍板继承）：看不见的字段填 null、数组按截图实际笔数；
 * 真实账单适配（2026-11-28 用户实测反馈）：日期多为 MM-DD 无年份（补当前年，跨年
 * 减一）、金额常带负号（取绝对值）、收款/退款 direction=income 记收入。
 */
import { createAI, imageDataUrl } from '../core/ai';

/** 提取契约的单笔形状（AI 返回；字段可缺/null——解析时丢弃坏笔） */
export interface VisionPayment {
  /** 消费发生日 YYYY-MM-DD（截图可见则填） */
  date: string | null;
  /** 金额（数字；截图带负号由解析取绝对值） */
  amount: number | null;
  /** 商户/对方名称（预填物品名） */
  merchant: string | null;
  /** 支付方式推断：支付宝/微信/花呗/先用后付/分期付款/京东白条/银行卡名… */
  payMethod: string | null;
  /** 分类推断（从用户支出分类清单里选；清单外/看不出填 null） */
  category: string | null;
  /** 方向：expense=扣款（默认）/ income=收款退款；截图可见才填 */
  direction?: 'expense' | 'income' | null;
}

/** 解析后的干净笔（进确认卡） */
export interface ParsedPayment {
  date: string;
  amount: number;
  merchant: string;
  payMethod: string | null;
  /** 分类（确认卡下拉预填；AI 推断不出 → null 由 UI 兜底） */
  category: string | null;
  /** 子分类（确认卡编辑；入账拼「主 - 子」） */
  subCategory?: string;
  /** 资金账户（确认卡可改；AI 支付方式映射预填） */
  channel?: string;
  /** 方向：expense（默认）/ income（收款退款，入账记收入） */
  direction: 'expense' | 'income';
  /** 疑似重复（当日已有同金额+同物品名）→ 默认不勾选 */
  dup: boolean;
}

const LONG_EDGE = 1280;

/** 图片缩边：长边压到 1280（people 派生图同参），返回 JPEG data URL。
 *  解码失败（非图片/损坏）抛人话错误。 */
export async function shrinkImage(dataUrl: string): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('这张图片打不开（可能不是截图或已损坏）'));
    el.src = dataUrl;
  });
  const scale = Math.min(1, LONG_EDGE / Math.max(img.width, img.height));
  if (scale >= 1 && dataUrl.length < 512 * 1024) return dataUrl; // 小图不压
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

function todayKey(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function buildPrompt(categories: string[]): string {
  return [
    '你是账单截图识别助手。从截图（支付宝/微信/银行 App 的账单或支付记录列表）中提取每一笔交易记录。',
    '严格规则：',
    '1. 只提取截图中真实可见的交易记录；看不见的字段填 null，绝不猜测或编造。',
    '2. 数组长度 = 截图中实际可见的交易笔数（0 笔则空数组）。',
    `3. 截图日期通常只有月-日（如「11-23 10:05」）没有年份——用今天的日期（${todayKey()}）补全年份；若月日在今天之后，说明是去年的，年份减一。`,
    '4. amount 是纯数字：截图带负号（如 -10.00）是扣款，去掉符号填 10；带 + 号或「收款/退款」是收入，填正数并用 direction 标 income。',
    '5. merchant 填交易对方/商户/摘要（如「杭州深度求索」「扫收钱码付款-给董瑶」「转账给张三」）。',
    '6. payMethod 从这些里推断：支付宝、微信、花呗、先用后付、分期付款、京东白条、余额宝，或截图中可见的银行卡名；看不出填 null。',
    '8. category 从下面的分类清单中选一个最贴切的（原文照抄清单里的词，不要自造）；都不合适填「其他支出」：' + JSON.stringify(categories),
    '输出 JSON：{"payments": [{"date": "YYYY-MM-DD", "amount": 0, "merchant": "...", "payMethod": "...", "category": "...", "direction": "expense"}]}',
    '输出 JSON：{"payments": [{"date": "YYYY-MM-DD", "amount": 0, "merchant": "...", "payMethod": "...", "direction": "expense"}]}',
  ].join('\n');
}

export class VisionError extends Error {}

/** 调 AI 提取多笔交易（严格校验：坏笔丢弃，有笔全坏报人话）。 */
export async function extractPaymentsFromImage(dataUrl: string, categories: string[]): Promise<ParsedPayment[]> {
  const shrunk = await shrinkImage(dataUrl);
  const ai = createAI();
  let raw: string;
  try {
    const out = await ai.json({ text: `${buildPrompt(categories)}\n\n[今天日期: ${todayKey()}]`, images: [shrunk] });
    raw = typeof out === 'string' ? out : JSON.stringify(out);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 视觉人话报错（ADR-0305 决策 6）：纯文本模型发图服务端会报 image/multimodal 类错误
    if (/image|multimodal|vision|图片|多模态|not support|unsupported/i.test(msg)) {
      throw new VisionError('当前 AI 模型不支持图片识别——请到 设置 → AI 换用支持视觉的模型（如豆包 doubao 系）后重试');
    }
    if (/quota|配额|余额|balance|欠费/i.test(msg)) throw new VisionError('AI 服务额度不足：' + msg);
    if (/timeout|超时/i.test(msg)) throw new VisionError('识别超时（截图较大或网络慢），请重试');
    throw new VisionError('识别失败：' + msg);
  }
  return parseVisionReply(raw, categories);
}

/** 解析 AI 回复（宽松抽 JSON → 逐笔校验：日期/金额齐才收，坏笔丢弃；有笔全坏报人话） */
export function parseVisionReply(raw: string, categories: string[] = []): ParsedPayment[] {
  const json = extractJsonLoose(raw);
  if (!json) throw new VisionError('AI 没有返回可解析的结果，请重试');
  let list: unknown;
  try {
    const obj = JSON.parse(json) as { payments?: unknown };
    list = obj.payments;
  } catch {
    throw new VisionError('AI 返回的格式不对，请重试');
  }
  if (!Array.isArray(list)) throw new VisionError('AI 返回的格式不对，请重试');
  if (list.length > 0) {
    // 防幻觉校验前置：列表非空但没有任何一笔带可解析的金额+日期（两种形态皆可）→ AI 没真的读到账
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const anyValid = list.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const o = item as Record<string, unknown>;
      const amount = Number(o.amount);
      return Number.isFinite(amount) && amount !== 0 && typeof o.date === 'string' && (dateRe.test(o.date) || /^\d{1,2}-\d{1,2}$/.test(o.date));
    });
    if (!anyValid) throw new VisionError('AI 没能从截图中读出有效的交易记录（金额/日期全缺失），请确认截图是账单页面后重试');
  }
  const out: ParsedPayment[] = [];
  const now = new Date();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    // 金额：负号 = 扣款取绝对值；0/非数字丢弃
    const rawAmount = Number(o.amount);
    if (!Number.isFinite(rawAmount) || rawAmount === 0) continue;
    // 方向：仅 AI 明确标 income（收款/退款/+号）才算收入；expense/null 一律扣款（负号只是截图显示形态）
    const direction: 'expense' | 'income' = o.direction === 'income' ? 'income' : 'expense';
    const amount = Math.abs(rawAmount);
    const merchant = typeof o.merchant === 'string' ? o.merchant.trim() : '';
    // 日期：YYYY-MM-DD 直接用；MM-DD（支付宝账单常态，无年份）补当前年，月日在今天之后减一年
    let date = typeof o.date === 'string' ? o.date.trim() : '';
    const md = /^(\d{1,2})-(\d{1,2})$/.exec(date);
    if (md) {
      const mm = String(Math.min(12, Math.max(1, Number(md[1])))).padStart(2, '0');
      const dd = String(Math.min(31, Math.max(1, Number(md[2])))).padStart(2, '0');
      date = `${now.getFullYear()}-${mm}-${dd}`;
      if (Number(`${now.getFullYear()}${mm}${dd}`) > Number(`${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`)) {
        date = `${now.getFullYear() - 1}-${mm}-${dd}`;
      }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue; // 补不出合法日期丢弃（宁缺勿假）
    out.push({
      date,
      amount,
      merchant: merchant || '截图付款',
      payMethod: typeof o.payMethod === 'string' && o.payMethod.trim() ? o.payMethod.trim() : null,
      category: typeof o.category === 'string' && categories.includes(o.category.trim()) ? o.category.trim() : null,
      direction,
      dup: false,
    });
  }
  return out;
}

/** 宽松抽 JSON 串（.people/digest.ts extractJsonLoose 同款：找首个 { 到末个 }） */
function extractJsonLoose(raw: string): string | null {
  const i = raw.indexOf('{');
  const j = raw.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  return raw.slice(i, j + 1);
}

/** 当日查重：同日期+同金额+同物品名（merchant 归一后）已存在 → 疑似重复 */
export function markDuplicates(payments: ParsedPayment[], data: import('./types').AccountingData): ParsedPayment[] {
  const keyOf = (date: string, amount: number, name: string): string => `${date}|${amount.toFixed(2)}|${name.trim()}`;
  const existing = new Set<string>();
  for (const r of data.records) {
    if (r.cancelled) continue;
    existing.add(keyOf(r.date ?? '', Number(r.amount) || 0, r.itemName ?? ''));
  }
  return payments.map((p) => ({ ...p, dup: existing.has(keyOf(p.date, p.amount, p.merchant)) }));
}

/** 支付方式 → 记账字段映射（ADR-0305：支付宝→余额宝，花呗系→延迟扣款；与手动记账智能默认同哲学） */
export function mapPayMethod(payMethod: string | null): { paymentMethod?: string; paymentChannel?: string; paymentPlatform?: string } {
  const m = (payMethod ?? '').trim();
  if (!m) return { paymentChannel: '余额宝' };
  if (m === '支付宝') return { paymentChannel: '余额宝', paymentPlatform: '支付宝' };
  if (m === '微信') return { paymentChannel: '微信余额', paymentPlatform: '微信' };
  if (m === '花呗' || m === '先用后付' || m === '分期付款' || m === '京东白条') return { paymentMethod: m, paymentChannel: '余额宝' };
  if (m.includes('银行')) return { paymentMethod: m, paymentChannel: m, paymentPlatform: '银行' };
  return { paymentMethod: m, paymentChannel: m };
}
