import type { ReactNode } from "react";
import { StepCheck } from "./step-check";
import "./onboarding-steps.css";
export const onboardingSteps = {
  configuration: "服务配置",
  certificates: "证书准备",
  installation: "安装联机",
  verification: "测试与启用",
};
export type OnboardingStep = keyof typeof onboardingSteps;
export type StepCompletion = Record<OnboardingStep,boolean>;
export const onboardingOrder = Object.keys(onboardingSteps) as OnboardingStep[];
export type FlowStep = { id: string; title: string; complete?: boolean; failed?: boolean; detail?: ReactNode };
/** Numbered steps joined by lines; a finished step's line turns green and flows towards the current step. */
export function StepFlow({ label, steps, current }: { label: string; steps: FlowStep[]; current?: string }) {
  const currentIndex = steps.findIndex(step => step.id === current);
  return <nav aria-label={label}><ol className="grid gap-1" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
    {steps.map((step,index) => <li key={step.id} aria-current={step.id === current ? "step" : undefined}
      data-complete={!!step.complete} data-failed={!!step.failed} className="relative grid content-start justify-items-center gap-1 text-center text-xs sm:text-sm">
      {index < steps.length-1 && <span aria-hidden="true" className="communication-step-flow absolute top-4 left-[calc(50%+1rem)] w-[calc(100%-2rem)]"
        data-complete={!!step.complete} data-flowing={!!step.complete && index < currentIndex}/>}
      <span className={"relative z-10 flex size-8 items-center justify-center rounded-full border bg-card font-medium " + (step.failed
        ? "border-destructive text-destructive ring-2 ring-destructive/15" : step.id === current ? "border-primary text-primary ring-2 ring-primary/15" : "text-muted-foreground")}>{index + 1}</span>
      <span className="flex h-4 items-center justify-center text-green-600 dark:text-green-400">{step.complete && <><StepCheck/><span className="sr-only">已完成</span></>}</span>
      <span className={step.id === current || step.failed ? "font-medium" : "text-muted-foreground"}>{step.title}</span>
      {step.detail}
    </li>)}
  </ol></nav>;
}
export function OnboardingSteps({ current, completed = {} }: {
  current: OnboardingStep | "category"; completed?: Partial<StepCompletion>;
}) {
  return <StepFlow label="Client 接入步骤" current={current}
    steps={[{id:"category",title:"服务类别",complete:current !== "category"},...onboardingOrder.map(step => ({ id: step, title: onboardingSteps[step], complete: !!completed[step] }))]}/>;
}
