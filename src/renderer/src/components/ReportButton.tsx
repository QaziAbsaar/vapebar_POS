import * as React from 'react'
import { FileText } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useDelayedFlag } from '@/lib/useDelayedFlag'
import { ButtonIcon } from '@/components/ButtonIcon'
import { Button } from '@/components/ui/button'

interface ReportButtonProps {
  disabled: boolean
}

/**
 * Opens the report window.
 *
 * The report lives in its own window rather than a card on this screen: it is a
 * different job from recording items, and the home page is busy enough without
 * it. The main process owns the window, so this only asks for it.
 */
export function ReportButton({ disabled }: ReportButtonProps): JSX.Element {
  const [opening, setOpening] = React.useState(false)
  // Opening a window is quick; only a slow start deserves an indicator.
  const showOrb = useDelayedFlag(opening)

  async function handleOpen(): Promise<void> {
    setOpening(true)
    try {
      await api.openReportWindow()
    } catch (cause) {
      toast.error('Could not open the report window', {
        description: cause instanceof Error ? cause.message : 'Please try again.'
      })
    } finally {
      setOpening(false)
    }
  }

  return (
    <Button
      variant="outline"
      size="lg"
      onClick={() => void handleOpen()}
      disabled={disabled || opening}
    >
      <ButtonIcon busy={showOrb}>
        <FileText className="h-4 w-4" />
      </ButtonIcon>
      Report
    </Button>
  )
}
