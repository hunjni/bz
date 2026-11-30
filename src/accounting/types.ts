/**
 * 记账域数据形状（ADR-0305，自 QuickAdd 宏「消费记录」的 记账总账.json 照搬迁移）。
 *
 * 字段名与旧总账逐字对齐（含中文值「支出」/「收入」、账户名做键），导入才能无损；
 * 两个时间口径（ADR-0292 立口径）：`timestamp` = 记账动作时刻，`date` = 消费发生日。
 * `cancelled` = 已撤销，任何统计口径都不计。
 *
 * 唯一写者是本域（storage/accounting.json）；旧总账冻结，只在导入时只读一次。
 */

/** 一笔流水（宏 schema 全字段，缺省容忍——导入按 id 去重，不补齐缺字段） */
export interface AccountingRecord {
  id: string;
  /** 记账动作时刻（ISO 串；动作日口径） */
  timestamp?: string;
  /** 消费发生日 'YYYY-MM-DD'（可补记；金额口径） */
  date?: string;
  /** '支出' | '收入' */
  category?: string;
  itemName?: string;
  /** '主分类 - 子分类'；收入/股票类直接是分类名 */
  subCategory?: string;
  unitPrice?: number;
  totalPrice?: number;
  /** 实付金额（收入可为负 = 投资亏损） */
  amount?: number;
  /** 使用场所（支出）；收入记录这里放的是入账账户名（宏的既成事实，保留） */
  place?: string;
  paymentPlatform?: string;
  /** 支付方式：花呗/先用后付/分期付款/京东白条 → 延迟扣款；否则即资金账户名 */
  paymentMethod?: string;
  /** 实际资金账户（即时扣款就扣它；本月消费按账户分组的分组键） */
  paymentChannel?: string;
  /** 支出区分：生活支出/工作支出/关系支出 */
  spendingType?: string;
  notes?: string;
  isDelayedPayment?: boolean;
  deducted?: boolean;
  deductedDate?: string | null;
  deductedAccount?: string | null;
  cancelled?: boolean;
  cancelledDate?: string | null;
  cancelReason?: string | null;
  installmentInfo?: InstallmentInfo | null;
  stockTransaction?: StockTransaction | null;
}

/** 免息分期信息（录入按期数拆成多条待扣款） */
export interface InstallmentInfo {
  type?: string;
  period?: number;
  /** 拆条后的待扣款上带：第几期 / 共几期 / 分期总额 */
  current?: number;
  total?: number;
  totalAmount?: number;
  /** 录入时算好的每期金额 */
  amountPerPeriod?: number;
}

/** 股票买卖交易（挂在流水上；P0 只读展示，买卖 UI 归 P1） */
export interface StockTransaction {
  type: 'buy' | 'sell';
  stockCode: string;
  stockName: string;
  quantity: number;
  price?: number;
  totalAmount?: number;
  costAmount?: number;
  buyMode?: string;
}

/** 一条待扣款：挂在支付方式上的延迟扣款，status 三态 */
export interface PendingDeduction {
  id: string;
  /** 关联的流水 id */
  recordId: string;
  /** 原消费发生日（扣款时可改实际扣款日期，此字段不动） */
  date: string;
  itemName: string;
  amount: number;
  /** 分组键：花呗/先用后付/分期付款/京东白条 */
  paymentMethod: string;
  category?: string;
  subCategory?: string;
  place?: string;
  notes?: string;
  spendingType?: string;
  createdAt: string;
  status: 'pending' | 'deducted' | 'cancelled';
  deductedDate?: string | null;
  deductedAccount?: string | null;
  cancelledDate?: string | null;
  cancelReason?: string | null;
  installmentInfo?: InstallmentInfo | null;
}

/** 一条资金变动。`外部` 是虚拟对手方：支出的钱去向、收入的钱来向。 */
export interface TransferRecord {
  id: string;
  timestamp: string;
  date: string;
  fromAccount: string;
  toAccount: string;
  amount: number;
  notes?: string;
  /** 余额快照（宏既成事实，可能为数字或 '外部'；bz 只写不读它做统计） */
  fromAccountBalance?: number | string;
  toAccountBalance?: number | string;
  type:
    | 'record'
    | 'transfer'
    | 'quick_adjust'
    | 'delayed_deduction'
    | 'batch_delayed_deduction'
    | 'undo_deduction'
    | 'stock_buy'
    | 'stock_sell';
  /** 关联流水 id（记账/扣款引起的变动都带） */
  recordId?: string;
  /** 仅股票买卖划转（stock_buy / stock_sell）：持仓侧真正变动的数——持仓余量不足时卖出减掉的
   *  会小于 amount。撤销划转按它还原持仓；缺失（早期条目）按 amount 认。 */
  holdingDelta?: number;
}

/** 一只股票的持仓（成本计价；键 = `${code}-${name}`） */
export interface StockPosition {
  stockCode: string;
  stockName: string;
  totalQuantity: number;
  totalCost: number;
  averageCost: number;
  purchaseHistory?: unknown[];
}

/** 账户表：名字 → 余额（与旧总账 currentAssets 同形；股票账户也是其中一键） */
export type AccountMap = Record<string, number>;

/** 录入弹窗的智能默认（上次用的值） */
export interface LastUsedDefaults {
  subCategory?: string;
  paymentMethod?: string;
  paymentChannel?: string;
  spendingType?: string;
}

/** 延迟扣款的四种支付方式（与宏逐字对齐——别改字面） */
export const DELAYED_PAYMENT_METHODS = ['花呗', '先用后付', '分期付款', '京东白条'] as const;

/** 域数据文件（storage/accounting.json）的顶层形状。
 *  stockPositions 的 totalValue/cashBalance 缓存**不进 bz**——永远由余额+持仓现算（ADR-0305）。 */
export interface AccountingData {
  records: AccountingRecord[];
  transferRecords: TransferRecord[];
  pendingDeductions: PendingDeduction[];
  accounts: AccountMap;
  /** 持仓表，键 = `${code}-${name}`（旧总账 stockPositions.stocks 原样） */
  stocks: Record<string, StockPosition>;
  /** 分类：收入/支出两级 + 子分类表（旧 categories + shoppingSubcategories 合并存放） */
  categories: { 收入: string[]; 支出: string[] };
  subcategories: Record<string, string[]>;
  spendingTypes: string[];
  /** 用户自定义支付方式（录入「＋ 自定义…」新增；永久保留，下次下拉即见；2026-11-28） */
  customMethods?: string[];
  /** 智能默认（bz 新增，宏时代没有）：上次用的分类/支付方式/账户，录入弹窗按收入/支出分册预填 */
  lastUsed?: {
    expense?: LastUsedDefaults;
    income?: LastUsedDefaults;
  };
  /** 导入元信息（幂等重跑不改写已存在的数据，只刷新这个戳） */
  importedAt?: string;
}

/** 空数据（新库首次打开的域初始态） */
export function emptyAccountingData(): AccountingData {
  return {
    records: [],
    transferRecords: [],
    pendingDeductions: [],
    accounts: {},
    stocks: {},
    categories: {
      收入: ['工资', '奖金', '投资', '其他收入', '银行利息'],
      支出: ['餐饮', '交通', '生活缴费', '服饰', '日常用品', '数码产品', '娱乐', '学习', '医疗', '住房', '其他支出'],
    },
    subcategories: {},
    spendingTypes: ['生活支出', '工作支出', '关系支出'],
    customMethods: [],
  };
}
