import type { PresentationVariable, PresentationVariables, RolePresentation } from './role-presentation.mjs';

export interface AgentPanels { before: string; after: string }
export interface AgentPanelPlan extends AgentPanels {
  latest: AgentPanels;
  bindings: Record<string, PresentationVariable & {current?: unknown}>;
  limit: number;
  singleSnapshot?: boolean;
}
interface PanelFailure { reason:string; side?:string; slot?:string; path?:string; expected?:string; actual?:string; phase?:string }
interface SectionFailure extends PanelFailure { section:string }
export function prepareAgentPanels(
  content?: {presentation?:RolePresentation; variables?:PresentationVariables; name?:string; characterName?:string},
  state?: {variables?:Record<string, unknown>; agentPanels?:AgentPanels; persona?:{name?:string}},
  enabled?: {before?:boolean; after?:boolean},
): AgentPanelPlan | null;
export function parseAgentPanels(output:string, plan?:AgentPanelPlan | null): {
  text:string; panels:AgentPanels; valid:boolean; variables?:Record<string,unknown>;
  diagnostic?: PanelFailure & {acceptedSections?:string[]; heldSections?:string[]; failures?:SectionFailure[]}
};
export function reconcileUnboundSections(plan:AgentPanelPlan, returned:AgentPanels, latest?:AgentPanels, selected?:Set<string>):
  {panels:AgentPanels; acceptedSections:string[]; failures:SectionFailure[]};
export function visibleAgentPanelText(output:string, plan?:AgentPanelPlan | null):string;
export function panelInterruption(output:string, plan:AgentPanelPlan, finishReason?:string):{reason:'length'|'open_footer'; suffix?:string} | null;
export function createAgentPanelStream(plan?:AgentPanelPlan | null, preview?:{
  part(side:keyof AgentPanels, fragment:string, markup:boolean):void;
  complete(side:keyof AgentPanels, valid:boolean):void;
}):{push(chunk:string):string; finish?():string};
export function renderAgentPanel(source:string, stored:string, definitions?:PresentationVariables,
  values?:Record<string,unknown>, limit?:number):string | null;
