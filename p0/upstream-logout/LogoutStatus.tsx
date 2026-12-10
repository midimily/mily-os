import { Banner, Button, Loader } from '@cloudflare/kumo'

export const LogoutStatus = ({pending, onRetry}: {pending: boolean; onRetry: () => void}) => (
  <main className="flex min-h-full items-center justify-center bg-kumo-base p-6">
    <section className="w-full max-w-md space-y-4" aria-live="polite" aria-busy={pending}>
      <h1 className="text-xl font-semibold text-kumo-default">Sign out of this Workshop session</h1>
      {pending ? <div className="flex items-center gap-3 text-kumo-subtle"><Loader />Signing out…</div> : <>
        <Banner variant="error" title="Server sign out not confirmed" description="Your server session may still be active. Retry to finish signing out of this session." />
        <Button variant="primary" onClick={onRetry}>Retry sign out</Button>
      </>}
    </section>
  </main>
)
