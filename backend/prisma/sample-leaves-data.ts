// 画面確認用の休暇サンプルデータ(実行した年の 1 年分)。実行の入口は sample-leaves.ts。
// 有効な全ユーザーに年休を付与し、1 人 4〜8 件の休暇を 1〜12 月に散らして登録する。
// 状態は実行日を基準に、開始済みの休暇は承認・却下・取消、これからの休暇は承認・承認待ちにする。
import type { LeaveStatus, LeaveType, PrismaClient } from '../src/generated/prisma/client.js';
import { toDbDate, toTokyoDate } from '../src/common/time/tokyo-date.js';
import {
  countLeaveDays,
  isDeductibleLeaveType,
  validateLeavePeriod,
} from '../src/modules/leaves/leave-rules.js';

export const SAMPLE_LEAVE_GRANTED_DAYS = 20;
// 承認が必要な社員の承認者(デモ用 ADMIN)
export const SAMPLE_LEAVE_APPROVER_EMP_ID = '00001';

const MIN_LEAVES_PER_USER = 4;
const MAX_LEAVES_PER_USER = 8;
const MAX_ATTEMPTS_PER_USER = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const REASONS: Record<LeaveType, readonly string[]> = {
  ANNUAL: ['私用のため', '家族旅行のため', '帰省のため', 'リフレッシュのため', '家族の用事のため'],
  HALF_AM: ['通院のため', '役所での手続きのため', '子どもの学校行事のため'],
  HALF_PM: ['通院のため', '銀行での手続きのため', '家族の用事のため'],
  SPECIAL: ['慶事のため', '忌引のため', '引っ越しのため'],
  OTHER: ['健康診断のため', '資格試験受験のため'],
};
const REJECT_REASONS = [
  '繁忙期のため、別日での申請をお願いします。',
  '同日に部署内の休暇が集中しているため。',
];

export interface SampleLeaveUser {
  id: string;
  empId: string;
  approvalRequired: boolean;
}

export interface SampleLeave {
  userId: string;
  approverId: string | null;
  leaveType: LeaveType;
  startDate: string; // 'YYYY-MM-DD'
  endDate: string; // 'YYYY-MM-DD'
  days: number;
  reason: string;
  status: LeaveStatus;
  processedBy: string | null;
  processedAt: Date | null;
  rejectReason: string | null;
  createdAt: Date;
}

// 再実行しても同じデータになるよう、社員番号から決まる疑似乱数を使う
function seededRandom(seed: string): () => number {
  let state = 0;
  for (const char of seed) state = (state * 31 + char.charCodeAt(0)) >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function toYmd(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function isWeekday(time: number): boolean {
  const day = new Date(time).getUTCDay();
  return day !== 0 && day !== 6;
}

function pickLeaveType(roll: number): LeaveType {
  if (roll < 0.5) return 'ANNUAL';
  if (roll < 0.65) return 'HALF_AM';
  if (roll < 0.8) return 'HALF_PM';
  if (roll < 0.9) return 'SPECIAL';
  return 'OTHER';
}

function pickStatus(roll: number, hasApprover: boolean, hasStarted: boolean): LeaveStatus {
  if (!hasApprover) return roll < 0.9 ? 'APPROVED' : 'CANCELLED';
  if (!hasStarted) return roll < 0.55 ? 'APPROVED' : 'PENDING';
  if (roll < 0.8) return 'APPROVED';
  return roll < 0.9 ? 'REJECTED' : 'CANCELLED';
}

// 承認者: 承認不要なら null、デモ ADMIN 本人の休暇は別の社員、それ以外はデモ ADMIN
function resolveApproverId(
  user: SampleLeaveUser,
  approver: SampleLeaveUser,
  fallbackApprover: SampleLeaveUser,
): string | null {
  if (!user.approvalRequired) return null;
  return user.id === approver.id ? fallbackApprover.id : approver.id;
}

// today('YYYY-MM-DD')の年の休暇を作る。now は申請・処理日時の上限
export function buildSampleLeaves(
  users: readonly SampleLeaveUser[],
  { today, now }: { today: string; now: Date },
): SampleLeave[] {
  const approver = users.find((user) => user.empId === SAMPLE_LEAVE_APPROVER_EMP_ID);
  const fallbackApprover = users.find((user) => user.empId !== SAMPLE_LEAVE_APPROVER_EMP_ID);
  if (!approver || !fallbackApprover) {
    throw new Error(
      `承認者(社員番号 ${SAMPLE_LEAVE_APPROVER_EMP_ID})または他の社員が存在しないため、休暇を作成できません。`,
    );
  }
  const year = Number(today.slice(0, 4));
  const latestCreatedAt = now.getTime() - 3 * DAY_MS;
  const leaves: SampleLeave[] = [];

  for (const user of users) {
    const random = seededRandom(user.empId);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
    const approverId = resolveApproverId(user, approver, fallbackApprover);
    const taken: { start: string; end: string }[] = [];
    let deductibleDays = 0;
    const target =
      MIN_LEAVES_PER_USER + Math.floor(random() * (MAX_LEAVES_PER_USER - MIN_LEAVES_PER_USER + 1));

    for (let attempt = 0; attempt < MAX_ATTEMPTS_PER_USER && taken.length < target; attempt += 1) {
      const leaveType = pickLeaveType(random());
      const month = Math.floor(random() * 12);
      let startTime = Date.UTC(year, month, 1 + Math.floor(random() * 28));
      while (!isWeekday(startTime)) startTime += DAY_MS;
      let workdays = 1;
      if (leaveType === 'ANNUAL') workdays = 1 + Math.floor(random() * 3);
      else if (leaveType === 'SPECIAL') workdays = 1 + Math.floor(random() * 2);
      let endTime = startTime;
      for (let counted = 1; counted < workdays;) {
        endTime += DAY_MS;
        if (isWeekday(endTime)) counted += 1;
      }
      const startDate = toYmd(startTime);
      const endDate = toYmd(endTime);
      if (validateLeavePeriod(leaveType, startDate, endDate) !== null) continue;
      if (taken.some((period) => period.start <= endDate && period.end >= startDate)) continue;
      const days = countLeaveDays(leaveType, startDate, endDate);
      if (days === 0) continue;

      const status = pickStatus(random(), approverId !== null, startDate < today);
      // 年休から差し引く休暇(承認済み・承認待ち)は付与日数を超えない
      if (isDeductibleLeaveType(leaveType) && (status === 'APPROVED' || status === 'PENDING')) {
        if (deductibleDays + days > SAMPLE_LEAVE_GRANTED_DAYS) continue;
        deductibleDays += days;
      }

      const createdAt = new Date(
        Math.min(startTime - (5 + Math.floor(random() * 16)) * DAY_MS + HOUR_MS, latestCreatedAt),
      );
      const processedAt =
        status === 'PENDING'
          ? null
          : new Date(
              Math.min(
                createdAt.getTime() + (1 + Math.floor(random() * 2)) * DAY_MS,
                now.getTime(),
              ),
            );
      let processedBy: string | null = null;
      if (status === 'CANCELLED' || (status === 'APPROVED' && approverId === null)) {
        processedBy = user.id;
      } else if (status !== 'PENDING') {
        processedBy = approverId;
      }

      taken.push({ start: startDate, end: endDate });
      leaves.push({
        userId: user.id,
        approverId,
        leaveType,
        startDate,
        endDate,
        days,
        reason: pick(REASONS[leaveType]),
        status,
        processedBy,
        processedAt,
        rejectReason: status === 'REJECTED' ? pick(REJECT_REASONS) : null,
        createdAt,
      });
    }
  }
  return leaves;
}

// 有効な全ユーザーに今年の年休を付与し、今年の休暇サンプルを登録する。
// 今年の休暇がすでにあれば何も登録せず例外にする(再実行しても重複しない)。年休付与は登録済みなら変更しない
export async function insertSampleLeaves(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<{ year: number; grantCount: number; leaveCount: number }> {
  const today = toTokyoDate(now);
  const year = Number(today.slice(0, 4));
  const existing = await prisma.leave.count({
    where: { startDate: { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) } },
  });
  if (existing > 0) {
    throw new Error(`${year} 年の休暇がすでに登録されているため、サンプル休暇を登録できません。`);
  }
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true, empId: true, approvalRequired: true },
    orderBy: { empId: 'asc' },
  });
  const leaves = buildSampleLeaves(users, { today, now });

  const [grants, created] = await prisma.$transaction([
    prisma.leaveGrant.createMany({
      data: users.map((user) => ({
        userId: user.id,
        year,
        grantedDays: SAMPLE_LEAVE_GRANTED_DAYS,
      })),
      skipDuplicates: true,
    }),
    prisma.leave.createMany({
      data: leaves.map((leave) => ({
        ...leave,
        startDate: toDbDate(leave.startDate),
        endDate: toDbDate(leave.endDate),
        updatedAt: leave.processedAt ?? leave.createdAt,
      })),
    }),
  ]);
  return { year, grantCount: grants.count, leaveCount: created.count };
}
