// Keep application files and storage under the mount; gateway endpoints remain shared.
const configured = import.meta.env?.BASE_URL || '/webapp2/';
// The release bundle lives in <mount>/assets/. Dev and the APK use an absolute base.
const base = configured === './' ? new URL(/* @vite-ignore */ '../', import.meta.url).pathname : configured;
export function appPath(path: string): string {
  return base.replace(/\/$/, '') + '/' + path.replace(/^\//, '');
}
