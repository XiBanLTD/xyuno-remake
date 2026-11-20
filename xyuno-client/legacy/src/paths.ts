// Keep application files and storage under the mount; gateway endpoints remain shared.
export function appPath(path: string): string {
  const base = import.meta.env?.BASE_URL || '/webapp2/';
  return base.replace(/\/$/, '') + '/' + path.replace(/^\//, '');
}
