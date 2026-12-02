// 有効な全ユーザーの今年の年休付与と休暇サンプル(1 年分)を登録する入口。開発 DB 専用(本番では実行できない)。
// 休暇一覧・承認・カレンダー・残日数などを画面で確認するために使う。今年の休暇がすでにあれば何もしない。
// 先に npm run db:seed(承認者になる 00001)と npm run db:sample-users を実行しておく。
// 実行: npm run db:sample-leaves(DATABASE_URL が必要)
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { assertLocalDatabaseUrl } from './e2e-account-data.js';
import { insertSampleLeaves } from './sample-leaves-data.js';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      '環境変数 DATABASE_URL が設定されていません。backend/.env に設定してください。',
    );
  }
  assertLocalDatabaseUrl(databaseUrl);
  if (process.env.NODE_ENV === 'production') {
    throw new Error('本番環境ではサンプル休暇を登録できません。');
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const { year, grantCount, leaveCount } = await insertSampleLeaves(prisma);
    console.log(
      `${year} 年の年休を ${grantCount} 名に付与し、休暇を ${leaveCount} 件登録しました(付与済みの年休は変更していません)。`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    'サンプル休暇の登録に失敗しました:',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
