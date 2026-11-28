/**
 * 记账域设置（ADR-0304）：设置面板「记账」页 = 导入对账面。
 * 无持久设置键（录入默认走数据里的 lastUsed，不挂 data.json）——本页只放
 * 「从 QuickAdd 总账导入」按钮行 + 状态说明。按钮行 = ButtonRow（clipbook 立即抓取同款）。
 */
import { getApp } from '../core/app';
import { notice } from '../core/notice';
import { fileIfExists } from '../recap/aggregate';
import { accountingFilePath, readAccountingIfExists } from './data';
import { runLegacyImport, LEGACY_LEDGER_PATH } from './import';
import type { SettingsRow, SettingsRowContext, SettingsSchema } from '../core/settings-schema';

/** 行描述回填（clipbook 同款：面板行 / core ⚙️ 弹窗行两处容器都认） */
function setRowDesc(ctx: SettingsRowContext, text: string): void {
  const el = ctx.rowEl.querySelector<HTMLElement>('.bz-sp-set-desc')
    || ctx.rowEl.querySelector<HTMLElement>('.setting-item-description');
  if (el) el.textContent = text;
}

/** 导入状态行描述（bz 账本计数 + 旧总账在场与否） */
async function importDesc(): Promise<string> {
  const app = getApp();
  const legacyIn = await fileIfExists(app, LEGACY_LEDGER_PATH);
  const cur = await readAccountingIfExists(app);
  const mine = cur && (cur.records.length || Object.keys(cur.accounts).length)
    ? `bz 账本：流水 ${cur.records.length} 笔${cur.importedAt ? `（导入于 ${cur.importedAt.slice(0, 10)}）` : ''}`
    : 'bz 账本：空的';
  const legacy = legacyIn ? '旧总账：在场（冻结，只读）' : `旧总账：不在（${LEGACY_LEDGER_PATH}）`;
  return `${mine}；${legacy}`;
}

/** schema 异步构建（打开设置页时现算 desc；schemaLoader 本就是 async import） */
export async function accountingSettingsSchema(): Promise<SettingsSchema> {
  const desc = await importDesc();
  const rows: SettingsRow[] = [
    {
      type: 'button',
      name: '导入旧总账',
      buttonText: '导入',
      cta: true,
      desc,
      help:
        '把 QuickAdd 宏「消费记录」的总账并进 bz：流水、资金变动、待扣款按 id 去重补缺（重复导入不会重复），' +
        '资金账户与持仓只在第一次导入时搬。旧总账只读冻结，bz 不写它；宏可以在导入后自行删除（桌面和手机两端都要删）。\n' +
        '若导入后旧宏还记过几笔，再点一次导入补流水——余额不会跟着搬，缺多少用记账总览的「调余额」补。',
      onClick: (ctx) => {
        void (async () => {
          const res = await runLegacyImport(getApp());
          if (!res) {
            notice(`没找到旧总账（${LEGACY_LEDGER_PATH}），无可导入`, 'warning');
            return;
          }
          const parts: string[] = [];
          if (res.firstImport) {
            parts.push(`流水 ${res.addedRecords} 笔、变动 ${res.addedTransfers} 条、待扣款 ${res.addedPendings} 条、资金账户与持仓已搬入`);
          } else {
            parts.push(`并入流水 ${res.addedRecords} 笔、变动 ${res.addedTransfers} 条、待扣款 ${res.addedPendings} 条`);
            if (res.legacyHasNewer) parts.push('旧账有上次导入后新记的流水：余额没跟着搬，缺多少用总览「调余额」补');
          }
          notice(`导入完成：${parts.join('；')}`, 'info', 8000);
          setRowDesc(ctx, await importDesc());
        })();
      },
    },
    {
      type: 'info',
      name: '数据位置',
      hideBadge: true,
      desc: '记账数据在 bz 自己的数据目录 accounting.json；旧总账冻结后原地保留作备份。',
    },
  ];
  return { groups: [{ name: '从 QuickAdd 迁入', icon: 'wallet', rows }] };
}
