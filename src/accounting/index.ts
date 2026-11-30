/**
 * 记账域入口（ADR-0305）：命令回调 + 卸载收口。main.ts 只 import 本文件。
 * 命令清单（bz-<域>-<动作>）：
 *  - bz-accounting-open      总览面板（门面：资金/待扣/本月消费一目了然）
 *  - bz-accounting-record    直达录入弹窗
 *  - bz-accounting-transfer  账户转账
 *  - bz-accounting-pending   延迟扣款管理
 * 导入走设置面板（accountingSettingsSchema 的按钮行）与总览空态，不设命令。
 */
import type { App } from 'obsidian';
import {
  openAccountingPanel,
  closeAccountingPanel,
  isAccountingOpen,
  openRecordModal,
  openTransferDialog,
  openPendingManager,
} from './ui';

export { openAccountingPanel, closeAccountingPanel, isAccountingOpen, openRecordModal, openTransferDialog, openPendingManager };
export { accountingSettingsSchema } from './settings';
export { readAccountingIfExists } from './data';
export { LEGACY_LEDGER_PATH, readLegacyLedger } from './import';

/** 直达记一笔：面板开着就复用面板刷新；没开也独立可用（命令面板/首页右键同路） */
export function addAccountingRecord(app: App): void {
  openRecordModal(app, { panel: isAccountingOpen(), onDone: () => undefined });
}

/** 卸载收口（main.ts onunload；幂等可无条件调用）：关面板；弹窗由 core closeAllModals 统一收 */
export function unloadAccounting(): void {
  closeAccountingPanel();
}
