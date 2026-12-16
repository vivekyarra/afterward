import { useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { IssuePanel } from './IssuePanel';
import { LedgerPanel } from './LedgerPanel';
import { AdminPanel } from './AdminPanel';

interface ForgeCtx {
  moduleKey?: string;
  siteUrl?: string;
  extension?: {
    siteUrl?: string;
    issue?: { key?: string };
    project?: { key?: string };
  };
}

type Surface = 'issue' | 'ledger' | 'admin' | 'unknown';

function surfaceOf(ctx: ForgeCtx): Surface {
  const key = (ctx.moduleKey ?? '').toLowerCase().replace(/-/g, '');
  if (key.includes('issuecontext')) return 'issue';
  if (key.includes('projectpage')) return 'ledger';
  if (key.includes('adminpage')) return 'admin';
  if (ctx.extension?.issue?.key) return 'issue';
  if (ctx.extension?.project?.key) return 'ledger';
  return 'unknown';
}

export function App() {
  const [ctx, setCtx] = useState<ForgeCtx | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    view
      .getContext()
      .then((c) => setCtx(c as unknown as ForgeCtx))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  if (error) {
    return (
      <div className="aw-root">
        <div className="aw-error" role="alert">
          <strong>Afterward could not read the Jira page context.</strong> {error}
        </div>
      </div>
    );
  }
  if (!ctx) {
    return (
      <div className="aw-root aw-loading" role="status">
        <span className="aw-spinner" aria-hidden="true" /> Loading Afterward…
      </div>
    );
  }

  const siteUrl = ctx.siteUrl ?? ctx.extension?.siteUrl ?? null;
  const surface = surfaceOf(ctx);
  if (surface === 'issue') {
    const issueKey = ctx.extension?.issue?.key;
    if (!issueKey) {
      return (
        <div className="aw-root">
          <div className="aw-error" role="alert">
            Afterward could not find the issue key on this Jira page. Reload the issue and try again.
          </div>
        </div>
      );
    }
    return <IssuePanel issueKey={issueKey} siteUrl={siteUrl} />;
  }
  if (surface === 'ledger') {
    const projectKey = ctx.extension?.project?.key;
    if (!projectKey) {
      return (
        <div className="aw-root">
          <div className="aw-error" role="alert">
            Afterward could not find the project key on this Jira page. Open the Outcome Ledger from a project.
          </div>
        </div>
      );
    }
    return <LedgerPanel projectKey={projectKey} siteUrl={siteUrl} />;
  }
  if (surface === 'admin') {
    return <AdminPanel siteUrl={siteUrl} />;
  }
  return (
    <div className="aw-root">
      <div className="aw-error" role="alert">
        Afterward opened on an unknown Jira surface ({ctx.moduleKey ?? 'no module key'}).
      </div>
    </div>
  );
}
