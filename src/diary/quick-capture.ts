/**
 * 日常行为记录（自 bz fork v2.0.0 的 daily-capture.ts 捕获入口移植，2026-11-04；
 * ADR-0301 起带小节序号）：
 * 单行快录弹窗 → Enter / 「记一条」→ 往**今天**的 `{日记目录}/{YYYY-MM-DD}.md`
 * `# 日常行为记录` 小节末尾插一行 `- N. 活动-HH:mm`（与备忘录投影共用序号；
 * 迁移前的 `- HH:mm-活动` 旧形态在该节对账时自动补号）。
 * 节缺失 → 追加文末并通知；文件缺失 → 按日记模板铺骨架再插。
 * 弹窗穿本域皮（className bz-diary-capture-popup，规则在 ./styles.css）。
 */
import { moment } from 'obsidian';
import { notice } from '../core/notice';
import { getApp } from '../core/app';
import { uiModal } from '../core/ui/modal';
import { uiInput } from '../core/ui/field';
import { uiDialogActions } from '../core/ui/button';
import { ACTIVITY_HEADING, captureActivityToDiarySection, sanitizeCaptureText } from './section-write';
import { diaryTemplateSeed } from './daily';

/** 落盘 + 通知（成功文案区分小节命中 / 文末追加；缺日文件按模板建档） */
async function submitCapture(text: string, time: string): Promise<void> {
  const today = moment().format('YYYY-MM-DD');
  try {
    const res = await captureActivityToDiarySection(getApp(), today, text, time, {
      seedWhenMissing: diaryTemplateSeed(today),
    });
    notice(
      res.placed === 'section'
        ? `已记录到 ${today} 日记${res.created ? '（已新建）' : ''}`
        : `已记录到 ${today} 日记（未找到${ACTIVITY_HEADING}小节，已追加到文末）`,
      'success'
    );
  } catch (e) {
    notice('记录失败：' + (e instanceof Error ? e.message : String(e)), 'error');
  }
}

/** 日常行为记录入口（命令 bz-diary-activity-capture）：单行输入 → Enter/确认即写入 */
export function openActivityCapture(): void {
  const body = document.createElement('div');
  body.className = 'bz-diary-capture';

  const input = uiInput({ placeholder: '输入刚做了什么，记进今天日记' });
  body.appendChild(input);

  const { close } = uiModal({
    content: body,
    maxWidth: 400,
    head: true,
    title: '日常行为记录',
    className: 'bz-diary-capture-popup',
  });

  const submit = (): void => {
    const text = sanitizeCaptureText(input.value);
    if (!text) {
      notice('请输入已做活动', 'warning');
      return;
    }
    close();
    void submitCapture(text, moment().format('HH:mm'));
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  body.appendChild(uiDialogActions({ okText: '记一条', onOk: submit, onCancel: () => close() }).row);
  setTimeout(() => input.focus(), 0);
}
