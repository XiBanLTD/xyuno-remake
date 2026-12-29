export interface XmlDisplayRule {findRegex:string; replaceString:string}
export function splitLeadingXmlPanel(source:string):{before:string; opening:string} | null;
export function authoredXmlPanel(source:string):{xml:string; rules:string} | null;
export function xmlPanelRoots(source:string):string[] | null;
export function reconcileXmlPanel(example:string, returned:string, limit?:number):string | null;
export function xmlDisplayRules(rules:unknown, onProblem?:(message:string)=>void):XmlDisplayRule[];
export function renderXmlPanel(example:string, stored:string, rules?:XmlDisplayRule[], side?:string):string | null;
