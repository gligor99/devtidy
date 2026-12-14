import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CleanEvent, Plan, Report_Serialize as Report } from '@/bindings'
import * as api from '@/lib/api'
import { CleanDialog } from './clean-dialog'

vi.mock('@/lib/api', () => ({ planClean: vi.fn(), clean: vi.fn() }))

const action = (id: string, safety: Plan['actions'][number]['safety'], blocked: string[] = []) => ({
  rule_id: id,
  name: `${id} name`,
  safety,
  method: { kind: 'delete' as const },
  roots: [],
  targets: [],
  estimated: 2_000_000_000,
  blocked_by: blocked,
})

const done = { rule_id: 'gradle.caches', method: { kind: 'delete' as const }, estimated: 2e9, outcome: { result: 'done' as const } }

const report: Report = {
  results: [done],
  freed: 1_900_000_000,
  trashed: 0,
}

function renderDialog(ids: string[]) {
  const onCleaned = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <CleanDialog ids={ids} open onOpenChange={() => {}} onCleaned={onCleaned} />
    </QueryClientProvider>,
  )
  return { onCleaned }
}

beforeEach(() => vi.resetAllMocks())

it('shows the plan and only cleans after confirmation', async () => {
  vi.mocked(api.planClean).mockResolvedValue({ actions: [action('gradle.caches', 'safe')], skipped: [] })
  vi.mocked(api.clean).mockResolvedValue(report)
  const { onCleaned } = renderDialog(['gradle.caches'])

  expect(await screen.findByText('gradle.caches name')).toBeInTheDocument()
  expect(api.clean).not.toHaveBeenCalled()

  await userEvent.click(screen.getByRole('button', { name: 'Clean 2.0 GB' }))

  expect(await screen.findByText(/Freed/)).toHaveTextContent('Freed 1.9 GB (measured on disk).')
  expect(api.clean).toHaveBeenCalledWith(['gradle.caches'], expect.any(Function))
  expect(screen.getByLabelText('Done')).toBeInTheDocument()
  expect(screen.getByText('Removed')).toBeInTheDocument()
  expect(onCleaned).toHaveBeenCalledWith(report)
})

it('requires typing the id for a dangerous item', async () => {
  vi.mocked(api.planClean).mockResolvedValue({ actions: [action('xcode.archives', 'dangerous')], skipped: [] })
  renderDialog(['xcode.archives'])

  const button = await screen.findByRole('button', { name: 'Clean 2.0 GB' })
  expect(button).toBeDisabled()

  await userEvent.type(screen.getByLabelText('Confirm id'), 'xcode.archive')
  expect(button).toBeDisabled()
  await userEvent.type(screen.getByLabelText('Confirm id'), 's')
  expect(button).toBeEnabled()
})

it('cannot clean when everything is blocked by a running app', async () => {
  vi.mocked(api.planClean).mockResolvedValue({ actions: [action('xcode.derived-data', 'safe', ['Xcode'])], skipped: [] })
  renderDialog(['xcode.derived-data'])

  expect(await screen.findByText('Skipped: quit Xcode first')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Clean/ })).toBeDisabled()
})

it('shows each item as it is cleaned', async () => {
  vi.mocked(api.planClean).mockResolvedValue({
    actions: [action('gradle.caches', 'safe'), action('npm.cache', 'safe'), action('yarn.cache', 'safe')],
    skipped: [],
  })
  let emit: (e: CleanEvent) => void = () => {}
  let finish: (r: Report) => void = () => {}
  vi.mocked(api.clean).mockImplementation((_ids, onEvent) => {
    emit = onEvent ?? emit
    return new Promise((resolve) => (finish = resolve))
  })
  renderDialog(['gradle.caches', 'npm.cache', 'yarn.cache'])

  await userEvent.click(await screen.findByRole('button', { name: 'Clean 6.0 GB' }))
  act(() => {
    emit({ type: 'planned', rule_ids: ['gradle.caches', 'npm.cache'] })
    emit({ type: 'started', rule_id: 'gradle.caches' })
  })
  expect(screen.getByText('Deleting…')).toBeInTheDocument()
  expect(screen.getByText('Cleaning gradle.caches name…')).toBeInTheDocument()
  expect(screen.getByText('Skipped: nothing left to clean')).toBeInTheDocument()
  expect(screen.getByText('0 of 2 · 0 B')).toBeInTheDocument()

  act(() => {
    emit({ type: 'finished', result: done })
    emit({ type: 'started', rule_id: 'npm.cache' })
  })
  expect(screen.getByText('1 of 2 · 2.0 GB')).toBeInTheDocument()

  const failed = { rule_id: 'npm.cache', method: { kind: 'delete' as const }, estimated: 2e9, outcome: { result: 'failed' as const, error: 'permission denied' } }
  act(() => emit({ type: 'finished', result: failed }))
  await act(async () => finish({ results: [done, failed], freed: 2e9, trashed: 0 }))

  expect(await screen.findByText('Cleanup finished')).toBeInTheDocument()
  expect(screen.getByText('permission denied')).toBeInTheDocument()
  expect(screen.getByText('1 item could not be removed. See below.')).toBeInTheDocument()
})
