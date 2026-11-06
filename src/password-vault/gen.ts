/**
 * 账号（用户名）随机生成器（QuickAdd 密码本融合 2026-11-07，纯函数 node 可测）。
 * 类型 7 档与汉字池原样搬 QuickAdd 密码本（CONFIG/SCRIPTS/文档处理/密码本.js）；
 * 随机源升一档：crypto.getRandomValues（对齐 core/utils secureRandomPassword 的
 * rejects sampling），不用 QuickAdd 的 Math.random。不碰 DOM/数据层。
 */

/** 类型档位（QuickAdd usernameTypes 值域；导入映射与弹窗胶囊共用同一份） */
export const ACCOUNT_GEN_TYPES = [
  '数字',
  '字母',
  '汉字',
  '数字+字母',
  '数字+汉字',
  '字母+汉字',
  '数字+字母+汉字',
] as const;

export type AccountGenType = (typeof ACCOUNT_GEN_TYPES)[number];

/** 手动输入标记（accountGen/passwordGen 字段的「非生成」值；undefined 同义） */
export const GEN_MANUAL = '手动输入';

/** 字符池：数字 / 字母 / 汉字（汉字池原样搬 QuickAdd——常用汉字表） */
const CHAR_POOLS: Record<string, string> = {
  数字: '0123456789',
  字母: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  汉字:
    '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞',
};

/** 账号生成长度边界（QuickAdd 同款：2-30，默认 8） */
export const ACCOUNT_GEN_MIN_LEN = 2;
export const ACCOUNT_GEN_MAX_LEN = 30;
export const ACCOUNT_GEN_DEFAULT_LEN = 8;

/** crypto 随机下标（rejects sampling：越过取舍线重摇，消模偏差；字符池量级下重摇概率可忽略） */
function randomIndex(poolLen: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / poolLen) * poolLen;
  let v = 0;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return v % poolLen;
}

/** 长度钳位：非法/缺省回落默认 8，区间钳 2-30 */
export function clampAccountGenLength(length: number | undefined | null): number {
  const n = Math.floor(Number(length));
  if (!Number.isFinite(n) || n <= 0) return ACCOUNT_GEN_DEFAULT_LEN;
  return Math.min(ACCOUNT_GEN_MAX_LEN, Math.max(ACCOUNT_GEN_MIN_LEN, n));
}

/**
 * 按类型生成随机账号串：类型串「数字+字母」按 + 拆段拼池（QuickAdd 同款拼法）；
 * 空池（未知类型串）回落数字池。
 */
export function generateAccountString(type: string, length: number): string {
  const pool =
    String(type || '')
      .split('+')
      .map((s) => s.trim())
      .map((t) => CHAR_POOLS[t] || '')
      .join('') || CHAR_POOLS['数字'];
  const len = clampAccountGenLength(length);
  let out = '';
  for (let i = 0; i < len; i++) out += pool[randomIndex(pool.length)];
  return out;
}

/* ---------- 会话记忆：上次账号生成类型/长度（不进设置面板，弹窗期间消费） ---------- */

let lastType: string = '数字+字母';
let lastLen: number = ACCOUNT_GEN_DEFAULT_LEN;

/** 读上次账号生成配置（弹窗展开内联选择条时初始化用） */
export function getLastAccountGen(): { type: string; length: number } {
  return { type: lastType, length: lastLen };
}

/** 记上次账号生成配置（胶囊点选 / 生成填入时写） */
export function setLastAccountGen(type: string, length: number): void {
  lastType = type || lastType;
  lastLen = clampAccountGenLength(length);
}
