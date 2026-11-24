import { Component, type ReactNode } from "react";

export function ErrorRecovery({ reset }: { reset: () => void }) {
  return <main className="mx-auto grid max-w-lg gap-3 p-6">
    <h1 className="text-lg font-semibold">页面暂时无法显示</h1>
    <p role="alert">请重新加载页面。如刚才提交过操作，请先核实处理结果。</p>
    <button type="button" className="w-fit rounded-md border px-3 py-2" onClick={reset}>重新加载页面</button>
  </main>;
}

export class AdminErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <ErrorRecovery reset={() => window.location.reload()} />
      : this.props.children;
  }
}
