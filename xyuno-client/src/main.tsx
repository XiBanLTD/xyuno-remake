import { createRoot } from 'react-dom/client'
import './style.css'

createRoot(document.getElementById('root')!).render(
  <main className="mx-auto grid min-h-screen max-w-2xl content-center gap-4 px-6 py-12">
    <h1 className="text-2xl font-semibold">芯宇宙</h1>
    <section className="rounded-xl border bg-card p-6" aria-labelledby="connection-status">
      <h2 id="connection-status" className="text-lg font-medium">用户端服务尚未接入</h2>
      <p className="mt-2 text-sm text-muted-foreground">暂无可展示的业务数据。账号、内容和创作功能将在连接真实服务后开放。</p>
    </section>
  </main>,
)
