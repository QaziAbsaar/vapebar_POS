import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { describeLastBackup, isBackupStale } from '../../../shared/backup-staleness'
import type { BackupStatus } from '../../../shared/types'

export function BackupCard(): JSX.Element {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.backupStatus())
      setStatusError(null)
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Never invisible. A status read that failed is the one state where the office has no signal
  // at all about whether its backups are running, and rendering nothing there is the worst thing
  // this component could do. The bare fragment is only for the first paint, before the effect
  // has resolved and there is genuinely nothing to report yet.
  if (!status) {
    if (!statusError) return <></>
    return (
      <Card>
        <CardHeader>
          <CardTitle>Backup</CardTitle>
          <CardDescription role="alert">
            Backup status could not be read: {statusError}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  // One clock reading for both, so the sentence and the warning cannot land on opposite sides of a
  // threshold inside one render.
  const now = new Date()

  // The predicate the schedule's warning threshold is defined by, not a second copy of it. Both sides
  // asking `isBackupStale` is what makes "run at 20 hours, warn at 24" one rule instead of two that
  // happen to agree today.
  const stale = isBackupStale(status, now)

  const runNow = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await api.backupNow()
      if ('error' in result) toast.error(result.error)
      else toast.success('Backup written and verified.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      // In `finally`, because `call()` rethrows: a rejection anywhere above would otherwise leave this
      // button disabled for the rest of the session, with nothing on screen to say why.
      setBusy(false)
    }
    await refresh()
  }

  const chooseFolder = async (): Promise<void> => {
    const chosen = await api.chooseBackupFolder()
    if (chosen) {
      toast.success('Backup folder saved.')
      await refresh()
    }
  }

  const savePassphrase = async (): Promise<void> => {
    try {
      await api.setBackupPassphrase(passphrase)
      setPassphrase('')
      setConfirmation('')
      toast.success('Backup passphrase saved.')
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const restore = async (): Promise<void> => {
    const result = await api.restoreFromBackup()
    if ('cancelled' in result) return
    if ('error' in result) toast.error(result.error)
    // A successful restore relaunches the app, so there is nothing more to do here.
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Backup</CardTitle>
        <CardDescription>{describeLastBackup(status, now)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* The third state. The first read succeeded, so `status` is set and the card below is
            rendering — but a later `refresh` failed, so everything under this line is the last good
            reading rather than the current one. Without this the failure is invisible in exactly
            the case that matters, because a stale card still looks plausible. */}
        {statusError && (
          <p className="text-sm text-destructive" role="alert">
            Backup status could not be read, so this may be out of date: {statusError}
          </p>
        )}

        {status.firstRun && (
          <p className="text-sm">
            New computer? Restore a backup to bring your items and sales across, or just start
            selling.
          </p>
        )}

        {stale && !status.firstRun && (
          <p className="text-sm text-destructive" role="alert">
            No backup for over a day. Check the USB drive or backup folder is connected.
          </p>
        )}

        {status.lastError && (
          <p className="text-sm text-destructive" role="alert">
            {status.lastError}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={chooseFolder}>
            {status.backupDir ? 'Change backup folder' : 'Choose backup folder'}
          </Button>
          <Button onClick={runNow} disabled={busy || !status.backupDir || !status.hasPassphrase}>
            Back up now
          </Button>
          {status.firstRun && <Button variant="outline" onClick={restore}>Restore from backup</Button>}
        </div>

        {status.backupDir && (
          <p className="text-xs text-muted-foreground">Folder: {status.backupDir}</p>
        )}

        {!status.hasPassphrase && (
          <div className="space-y-2">
            <p className="text-sm">
              Set a backup password and write it down somewhere safe, away from this computer.
              Backups cannot be opened without it, and it cannot be changed or recovered later.
            </p>
            {/* Entered twice, because there is no recovery path by design: the passphrase is the
                only thing between a stolen backup drive and the ledger, and a typo here surfaces
                on the day the office tries to restore — by which time the drive holding the only
                good copy is gone. */}
            <Input
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder="At least 12 characters"
            />
            <Input
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder="Type it again"
            />
            {/* Both sides trimmed, for the same reason the length test is: the handler trims
                before storing (`backup:set-passphrase` takes `rawPassphrase.trim()`), so two
                entries differing only in surrounding whitespace are the same passphrase and
                must not be reported as a mismatch. */}
            {confirmation !== '' && passphrase.trim() !== confirmation.trim() && (
              <p className="text-sm text-destructive" role="alert">
                The two passphrases do not match.
              </p>
            )}
            <Button
              onClick={savePassphrase}
              disabled={passphrase.trim().length < 12 || passphrase.trim() !== confirmation.trim()}
            >
              Save
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
