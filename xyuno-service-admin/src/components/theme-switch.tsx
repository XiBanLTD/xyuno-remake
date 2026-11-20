import { useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { IconThemeDark } from '@/assets/custom/icon-theme-dark'
import { IconThemeLight } from '@/assets/custom/icon-theme-light'
import { IconThemeSystem } from '@/assets/custom/icon-theme-system'
import { useTheme } from '@/context/theme-provider'
import { Button } from '@/components/ui/button'
import { RightDrawer } from '@/components/shared/right-drawer'

const themes = [
  { value: 'light', label: '浅色', Preview: IconThemeLight },
  { value: 'dark', label: '深色', Preview: IconThemeDark },
  { value: 'system', label: '跟随系统', Preview: IconThemeSystem },
] as const

export function ThemeSwitch() {
  const [open, setOpen] = useState(false)
  const { theme, setTheme } = useTheme()

  return (
    <>
      <Button variant="ghost" size="icon" className="scale-95 rounded-full"
        aria-haspopup="dialog" aria-expanded={open} title="切换主题" onClick={() => setOpen(true)}>
        <Sun className="size-[1.2rem] scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90" />
        <Moon className="absolute size-[1.2rem] scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0" />
        <span className="sr-only">切换主题</span>
      </Button>
      <RightDrawer open={open} onClose={() => setOpen(false)} title="外观设置" description="主题选择会立即生效，并保存在当前浏览器。">
        <fieldset>
          <legend className="mb-3 text-sm font-medium">界面主题</legend>
          <div className="grid grid-cols-3 gap-2">
            {themes.map(({ value, label, Preview }) => (
              <label key={value} className="flex cursor-pointer flex-col gap-2 rounded-lg border bg-card p-2 text-center text-sm has-checked:border-primary has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring">
                <input className="sr-only" type="radio" name="service-theme" value={value}
                  checked={theme === value} onChange={() => setTheme(value)} />
                <Preview aria-hidden="true" className="w-full rounded" />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      </RightDrawer>
    </>
  )
}
