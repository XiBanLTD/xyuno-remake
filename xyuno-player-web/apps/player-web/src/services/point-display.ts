/** Display the original quantity of standard pack names stored before the currency rename. */
export function pointPackDisplayName(name: string): string {
  return name.replace(/^(\s*[\d,，]+\s*)星尘(\s*)$/, '$1电量$2');
}
