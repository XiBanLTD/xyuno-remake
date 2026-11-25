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
export function OnboardingSteps({ current, completed = {} }: {
  current: OnboardingStep; completed?: Partial<StepCompletion>;
}) {
  const currentIndex = onboardingOrder.indexOf(current);
  return <nav aria-label="Client 接入步骤"><ol className="grid grid-cols-4 gap-1">
    {onboardingOrder.map((step,index) => <li key={step} aria-current={step === current ? "step" : undefined}
      data-complete={!!completed[step]} className="relative grid justify-items-center gap-1 text-center text-xs sm:text-sm">
      {index < onboardingOrder.length-1 && <span aria-hidden="true" className="communication-step-flow absolute top-4 left-[calc(50%+1rem)] w-[calc(100%-2rem)]"
        data-complete={!!completed[step]} data-flowing={!!completed[step] && index < currentIndex}/>}
      <span className={"relative z-10 flex size-8 items-center justify-center rounded-full border bg-card font-medium " + (step === current ? "border-primary text-primary ring-2 ring-primary/15" : "text-muted-foreground")}>{index + 1}</span>
      <span className="flex h-4 items-center justify-center text-green-600 dark:text-green-400">{completed[step] && <><StepCheck/><span className="sr-only">已完成</span></>}</span>
      <span className={step === current ? "font-medium" : "text-muted-foreground"}>{onboardingSteps[step]}</span>
    </li>)}
  </ol></nav>;
}
