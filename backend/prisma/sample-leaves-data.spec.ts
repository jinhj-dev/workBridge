// 休暇サンプルデータの生成(buildSampleLeaves)と登録(insertSampleLeaves)の単体テスト。DB は使わない。
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { countLeaveDays, isDeductibleLeaveType } from '../src/modules/leaves/leave-rules.js';
import type { SampleLeaveUser } from './sample-leaves-data.js';
import {
  buildSampleLeaves,
  insertSampleLeaves,
  SAMPLE_LEAVE_APPROVER_EMP_ID,
  SAMPLE_LEAVE_GRANTED_DAYS,
} from './sample-leaves-data.js';

const TODAY = '2026-12-02';
const NOW = new Date('2026-12-02T09:00:00+09:00');

const USERS: SampleLeaveUser[] = [
  { id: 'admin', empId: SAMPLE_LEAVE_APPROVER_EMP_ID, approvalRequired: true },
  ...Array.from({ length: 30 }, (_, index) => ({
    id: `user-${index}`,
    empId: String(10001 + index),
    approvalRequired: index % 5 !== 0,
  })),
];

describe('buildSampleLeaves', () => {
  const leaves = buildSampleLeaves(USERS, { today: TODAY, now: NOW });

  it('shouldCreateLeavesForEveryUserWithinTheYear', () => {
    for (const user of USERS) {
      const own = leaves.filter((leave) => leave.userId === user.id);
      expect(own.length).toBeGreaterThanOrEqual(1);
      expect(own.length).toBeLessThanOrEqual(8);
    }
    for (const leave of leaves) {
      expect(leave.startDate.slice(0, 4)).toBe('2026');
      expect(leave.endDate.slice(0, 4)).toBe('2026');
      const weekday = new Date(`${leave.startDate}T00:00:00Z`).getUTCDay();
      expect(weekday).toBeGreaterThanOrEqual(1);
      expect(weekday).toBeLessThanOrEqual(5);
    }
  });

  it('shouldMatchLeaveRulesAndDbConstraints', () => {
    for (const leave of leaves) {
      expect(leave.startDate <= leave.endDate).toBe(true);
      expect(leave.days).toBe(countLeaveDays(leave.leaveType, leave.startDate, leave.endDate));
      expect(leave.days).toBeGreaterThan(0);
      if (leave.leaveType === 'HALF_AM' || leave.leaveType === 'HALF_PM') {
        expect(leave.startDate).toBe(leave.endDate);
      }
      expect(leave.approverId).not.toBe(leave.userId);
      if (leave.status === 'PENDING') {
        expect(leave.approverId).not.toBeNull();
        expect(leave.processedBy).toBeNull();
        expect(leave.processedAt).toBeNull();
      } else {
        expect(leave.processedBy).not.toBeNull();
        expect(leave.processedAt).not.toBeNull();
      }
      if (leave.status === 'REJECTED') {
        expect(leave.approverId).not.toBeNull();
        expect(leave.rejectReason).toBeTruthy();
      } else {
        expect(leave.rejectReason).toBeNull();
      }
      expect(leave.createdAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
    }
  });

  it('shouldUseAdminAsApproverExceptForAdminOwnLeaves', () => {
    for (const leave of leaves) {
      const user = USERS.find((candidate) => candidate.id === leave.userId);
      if (!user?.approvalRequired) {
        expect(leave.approverId).toBeNull();
      } else if (user.id === 'admin') {
        expect(leave.approverId).toBe('user-0');
      } else {
        expect(leave.approverId).toBe('admin');
      }
    }
  });

  it('shouldNotOverlapLeavesOfTheSameUser', () => {
    for (const user of USERS) {
      const own = leaves
        .filter((leave) => leave.userId === user.id)
        .sort((a, b) => a.startDate.localeCompare(b.startDate));
      for (let index = 1; index < own.length; index += 1) {
        expect(own[index].startDate > own[index - 1].endDate).toBe(true);
      }
    }
  });

  it('shouldKeepDeductibleDaysWithinGrantedDays', () => {
    for (const user of USERS) {
      const used = leaves
        .filter(
          (leave) =>
            leave.userId === user.id &&
            isDeductibleLeaveType(leave.leaveType) &&
            (leave.status === 'APPROVED' || leave.status === 'PENDING'),
        )
        .reduce((sum, leave) => sum + leave.days, 0);
      expect(used).toBeLessThanOrEqual(SAMPLE_LEAVE_GRANTED_DAYS);
    }
  });

  it('shouldChooseStatusesByWhetherTheLeaveHasStarted', () => {
    const past = leaves.filter((leave) => leave.startDate < TODAY);
    const future = leaves.filter((leave) => leave.startDate >= TODAY);
    expect(past.some((leave) => leave.status === 'PENDING')).toBe(false);
    expect(future.some((leave) => leave.status === 'REJECTED')).toBe(false);
    expect(new Set(leaves.map((leave) => leave.status))).toEqual(
      new Set(['APPROVED', 'PENDING', 'REJECTED', 'CANCELLED']),
    );
  });

  it('shouldReturnTheSameLeavesForTheSameInput', () => {
    expect(buildSampleLeaves(USERS, { today: TODAY, now: NOW })).toEqual(leaves);
  });
});

describe('insertSampleLeaves', () => {
  function createPrismaStub(options: { existingLeaves?: number; users?: SampleLeaveUser[] } = {}) {
    const leaveCount = vi.fn().mockResolvedValue(options.existingLeaves ?? 0);
    const findMany = vi.fn().mockResolvedValue(options.users ?? USERS);
    const grantCreateMany = vi.fn().mockResolvedValue({ count: 31 });
    const leaveCreateMany = vi.fn().mockResolvedValue({ count: 100 });
    const $transaction = vi.fn(async (operations: Promise<unknown>[]) => Promise.all(operations));
    const prisma = {
      user: { findMany },
      leave: { count: leaveCount, createMany: leaveCreateMany },
      leaveGrant: { createMany: grantCreateMany },
      $transaction,
    } as unknown as PrismaClient;
    return { prisma, leaveCount, grantCreateMany, leaveCreateMany };
  }

  it('shouldInsertGrantsAndLeavesOfTheCurrentYear', async () => {
    const { prisma, grantCreateMany, leaveCreateMany } = createPrismaStub();

    await expect(insertSampleLeaves(prisma, NOW)).resolves.toEqual({
      year: 2026,
      grantCount: 31,
      leaveCount: 100,
    });

    const grants = grantCreateMany.mock.calls[0]?.[0] as {
      data: { year: number; grantedDays: number }[];
      skipDuplicates: boolean;
    };
    expect(grants.skipDuplicates).toBe(true);
    expect(grants.data).toHaveLength(USERS.length);
    expect(
      grants.data.every((g) => g.year === 2026 && g.grantedDays === SAMPLE_LEAVE_GRANTED_DAYS),
    ).toBe(true);
    const created = leaveCreateMany.mock.calls[0]?.[0] as { data: unknown[] };
    expect(created.data.length).toBeGreaterThan(0);
  });

  it('shouldThrowWithoutInsertingWhenLeavesOfTheYearExist', async () => {
    const { prisma, grantCreateMany, leaveCreateMany } = createPrismaStub({ existingLeaves: 1 });

    await expect(insertSampleLeaves(prisma, NOW)).rejects.toThrow('2026');
    expect(grantCreateMany).not.toHaveBeenCalled();
    expect(leaveCreateMany).not.toHaveBeenCalled();
  });

  it('shouldThrowWithoutInsertingWhenApproverDoesNotExist', async () => {
    const { prisma, leaveCreateMany } = createPrismaStub({ users: USERS.slice(1) });

    await expect(insertSampleLeaves(prisma, NOW)).rejects.toThrow(SAMPLE_LEAVE_APPROVER_EMP_ID);
    expect(leaveCreateMany).not.toHaveBeenCalled();
  });
});
