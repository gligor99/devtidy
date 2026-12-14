import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckIcon, CircleIcon, Loader2Icon, MinusIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ActionResult, CleanEvent, Method, Plan, Report_Serialize as Report } from '@/bindings'
import { SafetyBadge } from '@/components/safety-badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import * as api from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'

type Props = {
  ids: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called after a cleanup ran, whatever its outcome. */
  onCleaned: (report: Report) => void
}

function methodLabel(method: Method): string {
  switch (method.kind) {
    case 'delete':
      return 'Delete'
    case 'trash':
      return 'Move to Trash'
    case 'command':
      return `Run ${method.argv.join(' ')}`
  }
}

/** Where one action is while a cleanup runs. */
type Status = { state: 'queued' } | { state: 'running' } | { state: 'skipped' } | { state: 'ended'; result: ActionResult }

function runningLabel(method: Method): string {
  switch (method.kind) {
    case 'delete':
      return 'Deleting…'
    case 'trash':
      return 'Moving to Trash…'
    case 'command':
      return `Running ${method.argv.join(' ')}…`
  }
}

function StatusIcon({ status }: { status: Status | undefined }) {
  const box = 'size-4 shrink-0'
  if (!status) return null
  switch (status.state) {
    case 'queued':
      return <CircleIcon className={cn(box, 'text-muted-foreground/50')} aria-label="Queued" />
    case 'running':
      return <Loader2Icon className={cn(box, 'text-primary animate-spin')} aria-label="Running" />
    case 'skipped':
      return <MinusIcon className={cn(box, 'text-muted-foreground')} aria-label="Skipped" />
    case 'ended':
      switch (status.result.outcome.result) {
        case 'done':
          return <CheckIcon className={cn(box, 'text-emerald-600')} aria-label="Done" />
        case 'blocked':
          return <MinusIcon className={cn(box, 'text-muted-foreground')} aria-label="Skipped" />
        case 'failed':
          return <XIcon className={cn(box, 'text-destructive')} aria-label="Failed" />
      }
  }
}

function statusText(action: Plan['actions'][number], status: Status | undefined): { text: string; error?: boolean } {
  if (status?.state === 'running') return { text: runningLabel(action.method) }
  if (status?.state === 'skipped') return { text: 'Skipped: nothing left to clean' }
  if (status?.state === 'ended') {
    const { outcome } = status.result
    if (outcome.result === 'done') return { text: action.method.kind === 'trash' ? 'Moved to Trash' : 'Removed' }
    if (outcome.result === 'blocked') return { text: `Skipped: quit ${outcome.processes.join(', ')} first` }
    return { text: outcome.error, error: true }
  }
  if (action.blocked_by.length > 0) return { text: `Skipped: quit ${action.blocked_by.join(', ')} first` }
  return { text: methodLabel(action.method) }
}

function PlanView({ plan, progress }: { plan: Plan; progress: Record<string, Status> | null }) {
  const running = useRef<HTMLLIElement>(null)
  const runningId = progress && Object.entries(progress).find(([, s]) => s.state === 'running')?.[0]
  useEffect(() => {
    running.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [runningId])

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <ul className="max-h-[min(50vh,26rem)] divide-y overflow-y-auto overscroll-contain rounded-md border">
        {plan.actions.map((action) => {
          const status = progress?.[action.rule_id]
          const sub = statusText(action, status)
          const isRunning = status?.state === 'running'
          return (
            <li
              key={action.rule_id}
              ref={isRunning ? running : undefined}
              className={cn(
                'flex items-center gap-3 px-3 py-2 text-[13px] transition-colors',
                isRunning && 'bg-primary/5',
                status?.state === 'queued' && 'opacity-60',
              )}
            >
              <StatusIcon status={status} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{action.name}</p>
                <p className={cn('truncate text-xs', sub.error ? 'text-destructive' : 'text-muted-foreground')} title={sub.text}>
                  {sub.text}
                </p>
              </div>
              <SafetyBadge safety={action.safety} />
              <span className="w-20 text-right tabular-nums">{formatBytes(action.estimated)}</span>
            </li>
          )
        })}
      </ul>
      {plan.skipped.length > 0 && !progress && (
        <ul className="text-muted-foreground max-h-16 overflow-y-auto text-xs">
          {plan.skipped.map((s) => (
            <li key={s.rule_id}>
              Skipping {s.rule_id}: {s.reason}.
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ProgressBar({ plan, progress }: { plan: Plan; progress: Record<string, Status> }) {
  const statuses = plan.actions.map((a) => progress[a.rule_id])
  const total = statuses.filter((s) => s && s.state !== 'skipped').length
  const finished = statuses.filter((s) => s?.state === 'ended').length
  const current = plan.actions.find((a) => progress[a.rule_id]?.state === 'running')
  const freed = plan.actions.reduce((sum, a) => {
    const s = progress[a.rule_id]
    return s?.state === 'ended' && s.result.outcome.result === 'done' ? sum + a.estimated : sum
  }, 0)
  const pct = total === 0 ? 0 : Math.round((finished / total) * 100)
  return (
    <div className="flex flex-col gap-1.5" role="status" aria-live="polite">
      <div className="flex justify-between gap-3 text-xs">
        <span className="text-muted-foreground truncate">
          {current ? `Cleaning ${current.name}…` : finished < total ? 'Starting…' : 'Finishing…'}
        </span>
        <span className="shrink-0 tabular-nums">
          {finished} of {total} · {formatBytes(freed)}
        </span>
      </div>
      <div className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div className="bg-primary h-full rounded-full transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function ReportView({ report }: { report: Report }) {
  const failed = report.results.filter((r) => r.outcome.result === 'failed')
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      {report.freed !== null && (
        <p>
          Freed <strong>{formatBytes(report.freed)}</strong> (measured on disk).
        </p>
      )}
      {report.trashed > 0 && (
        <p>Moved {formatBytes(report.trashed)} to the Trash. Empty it to free that space.</p>
      )}
      {failed.length > 0 && (
        <p className="text-destructive">
          {failed.length === 1 ? '1 item' : `${failed.length} items`} could not be removed. See below.
        </p>
      )}
    </div>
  )
}

export function CleanDialog({ ids, open, onOpenChange, onCleaned }: Props) {
  const [typed, setTyped] = useState('')
  const plan = useQuery({
    queryKey: ['plan', ids],
    queryFn: () => api.planClean(ids),
    enabled: open && ids.length > 0,
    gcTime: 0,
  })
  const [progress, setProgress] = useState<Record<string, Status> | null>(null)
  const onEvent = (event: CleanEvent) => {
    setProgress((prev) => {
      const next = { ...prev }
      switch (event.type) {
        case 'planned': {
          // The cleanup re-plans from a fresh scan: anything gone since the review is skipped.
          for (const a of plan.data?.actions ?? []) {
            next[a.rule_id] = event.rule_ids.includes(a.rule_id) ? { state: 'queued' } : { state: 'skipped' }
          }
          break
        }
        case 'started':
          next[event.rule_id] = { state: 'running' }
          break
        case 'finished':
          next[event.result.rule_id] = { state: 'ended', result: event.result }
          break
      }
      return next
    })
  }
  const clean = useMutation({
    mutationFn: () => {
      setProgress({})
      return api.clean(ids, onEvent)
    },
    onSuccess: (report) => {
      // Fill in anything whose events were missed, so the list matches the report.
      setProgress((prev) => {
        const next = { ...prev }
        for (const r of report.results) next[r.rule_id] = { state: 'ended', result: r }
        return next
      })
      onCleaned(report)
    },
  })

  const runnable = plan.data?.actions.filter((a) => a.blocked_by.length === 0) ?? []
  const dangerous = runnable.find((a) => a.safety === 'dangerous')
  const confirmed = !dangerous || typed === dangerous.rule_id
  const estimated = runnable.reduce((sum, a) => sum + a.estimated, 0)

  const close = (next: boolean) => {
    if (clean.isPending) return
    if (!next) {
      setTyped('')
      setProgress(null)
      clean.reset()
    }
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" showCloseButton={!clean.isPending}>
        <DialogHeader>
          <DialogTitle>{clean.data ? 'Cleanup finished' : clean.isPending ? 'Cleaning…' : 'Review cleanup'}</DialogTitle>
          <DialogDescription>
            {clean.data
              ? 'Here is what changed on disk.'
              : clean.isPending
                ? 'Removing the items below, one at a time. Keep DevTidy open until it finishes.'
                : 'Nothing is changed until you confirm. Items are re-checked right before removal.'}
          </DialogDescription>
        </DialogHeader>

        {clean.data && <ReportView report={clean.data} />}
        {clean.isPending && plan.data && progress && <ProgressBar plan={plan.data} progress={progress} />}
        {plan.isPending ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2Icon className="size-4 animate-spin" />
            Checking what can be removed…
          </p>
        ) : plan.error ? (
          <p className="text-destructive text-sm">{plan.error.message}</p>
        ) : plan.data ? (
          <PlanView plan={plan.data} progress={progress} />
        ) : null}

        {dangerous && !clean.data && !clean.isPending && (
          <label className="flex flex-col gap-1.5 text-[13px]">
            <span>
              <strong>{dangerous.name}</strong> cannot be fully regenerated. Type{' '}
              <code className="font-mono">{dangerous.rule_id}</code> to confirm.
            </span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus aria-label="Confirm id" />
          </label>
        )}
        {clean.error && <p className="text-destructive text-sm">{clean.error.message}</p>}

        <DialogFooter>
          {clean.data ? (
            <Button onClick={() => close(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)} disabled={clean.isPending}>
                Cancel
              </Button>
              <Button
                variant={dangerous ? 'destructive' : 'default'}
                disabled={estimated === 0 || !confirmed || clean.isPending || plan.isFetching}
                onClick={() => clean.mutate()}
              >
                {clean.isPending ? (
                  <>
                    <Loader2Icon className="animate-spin" />
                    Cleaning…
                  </>
                ) : plan.isPending ? (
                  'Clean'
                ) : (
                  `Clean ${formatBytes(estimated)}`
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
