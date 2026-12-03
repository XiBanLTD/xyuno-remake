/** Shared status visuals. Entity categories and user-defined tag colors stay independent. */
export const badgeToneClasses = {
  neutral: 'border-border bg-muted text-muted-foreground',
  success: 'border-success/30 bg-success/10 text-success',
  info: 'border-info/30 bg-info/10 text-info',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
} as const;
export type BadgeTone = keyof typeof badgeToneClasses;
