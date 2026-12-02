import { redirect } from 'next/navigation';

// トップページはログイン画面へ移す(ログイン済みならログイン画面がダッシュボードへ移す)
export default function Home() {
  redirect('/login');
}
