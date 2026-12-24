import { Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from './ui/button'

type Theme = 'light' | 'dark'

function initialTheme(): Theme {
  const active = document.documentElement.dataset.theme
  if (active === 'light' || active === 'dark') return active
  try {
    const saved = localStorage.getItem('theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(initialTheme)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('theme', theme)
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
  }, [theme])

  const nextTheme = theme === 'dark' ? 'light' : 'dark'
  const Icon = theme === 'dark' ? Sun : Moon

  return (
    <Button
      aria-label={`Switch to ${nextTheme} theme`}
      onClick={() => setTheme(nextTheme)}
      size="icon"
      variant="ghost"
    >
      <Icon className="size-4" />
    </Button>
  )
}
